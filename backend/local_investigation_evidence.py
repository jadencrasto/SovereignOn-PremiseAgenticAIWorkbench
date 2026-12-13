"""Authoritative role-specific evidence and versioned snapshots in durable local history."""

import json
import sqlite3
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import Field, model_validator

from backend.agent.sqlite_transaction import immediate_transaction, read_only_connection
from backend.local_investigation_schema import invalidate_conclusion_evidence
from backend.local_investigations import (
    MAX_VERSION, InvestigationConflict, InvestigationId, InvestigationMissing, InvestigationStore, StrictModel,
    VersionGuard, append_investigation_event, retire_suggestion_analysis, unpack, utc_now,
)
from backend.rag.local_conclusions import SelectedLocation, selected_location
from backend.rag.local_knowledge import Citation

MAX_ROLE_LINKS = 12
EvidenceRole = Literal['current', 'historical']
Review = Literal['unreviewed', 'reviewed', 'needs_clarification', 'rejected', 'accepted_for_investigation']
Rationale = Annotated[str, Field(max_length=1000)]


class EvidenceAdd(VersionGuard):
    reference: Citation
    location: SelectedLocation
    role: EvidenceRole
    rationale: Rationale | None = None

    @model_validator(mode='after')
    def role_rationale(self):
        if self.role == 'historical' and not (self.rationale and self.rationale.strip()):
            raise ValueError('Historical references require a rationale.')
        if self.role == 'current' and self.rationale is not None:
            raise ValueError('Current evidence has no historical rationale.')
        return self


class EvidenceChange(VersionGuard):
    expected_association_version: int = Field(ge=1, le=MAX_VERSION)
    operation: Literal['remove', 'revalidate', 'rationale', 'review']
    rationale: Rationale | None = None
    review: Review | None = None
    acknowledge_limitations: bool = False

    @model_validator(mode='after')
    def operation_fields(self):
        if self.operation == 'rationale':
            valid = self.rationale and self.rationale.strip() and self.review is None and not self.acknowledge_limitations
        elif self.operation == 'review':
            valid = self.rationale is None and self.review is not None and (
                self.acknowledge_limitations if self.review != 'unreviewed' else not self.acknowledge_limitations)
        else:
            valid = self.rationale is None and self.review is None and not self.acknowledge_limitations
        if not valid:
            raise ValueError('Invalid evidence operation fields.')
        return self


class SnapshotSelection(StrictModel):
    id: InvestigationId
    version: int = Field(ge=1, le=MAX_VERSION)


class AnalysisSelection(VersionGuard):
    request_id: InvestigationId
    model: str = Field(min_length=1, max_length=180)
    current: list[SnapshotSelection] = Field(min_length=1, max_length=6)
    historical: list[SnapshotSelection] = Field(min_length=1, max_length=6)

    @model_validator(mode='after')
    def distinct(self):
        keys = [entry.id for entry in self.current + self.historical]
        if len(set(keys)) != len(keys):
            raise ValueError('Select distinct associations.')
        return self




def _json(item):
    return json.dumps(item, sort_keys=True, ensure_ascii=False, separators=(',', ':'))


def _reference(reference):
    return reference.model_dump(exclude={'match_reasons'}, exclude_none=True)


def report_input_manifest(record, associations):
    return {'schema_version': 1, 'content': record.content.model_dump(), 'lifecycle': record.lifecycle,
            'evidence': [{key: value for key, value in item.items() if key != 'proof'} for item in associations]}


def _association(row):
    return {**dict(row), 'active': bool(row['active']),
            'reference': Citation.model_validate_json(row['reference']).model_dump(exclude_none=True),
            'location': SelectedLocation.model_validate_json(row['location']).model_dump(exclude_none=True)}


class EvidenceStore(InvestigationStore):
    def _rows(self, conn, owner, investigation_id):
        conn.row_factory = sqlite3.Row
        return [_association(row) for row in conn.execute("""SELECT * FROM investigation_evidence
            WHERE investigation_id=? AND owner_id=? AND active=1 ORDER BY created_at,id""", (investigation_id, owner))]

    def view(self, owner, investigation_id):
        with read_only_connection(self.path) as conn:
            conn.execute('BEGIN')
            record = unpack(self._row(conn, owner, investigation_id))
            return record, self._rows(conn, owner, investigation_id)

    @staticmethod
    def _guard(record, expected, *, editable=True):
        if record.version != expected or record.version >= MAX_VERSION:
            raise InvestigationConflict('INVESTIGATION_VERSION_CONFLICT', record.version, record.lifecycle)
        if editable and record.lifecycle not in ('draft', 'active'):
            raise InvestigationConflict('INVESTIGATION_READ_ONLY', record.version, record.lifecycle)

    def guard_evidence_change(self, record, body):
        self._guard(record, body.expected_version, editable=body.operation != 'revalidate')

    @staticmethod
    def _advance(conn, record, now, *, suggestion_analysis=None):
        conn.execute('UPDATE local_investigations SET version=version+1, updated_at=? WHERE id=? AND owner_id=? AND version=?',
                     (now, record.id, record.owner_id, record.version))
        version = record.version + 1
        if suggestion_analysis is None:
            retire_suggestion_analysis(conn, record, version, now)
        else:
            conn.execute("""UPDATE investigation_suggestion_analyses SET current_version=?,updated_at=?
                            WHERE investigation_id=? AND owner_id=? AND id=?""",
                         (version, now, record.id, record.owner_id, suggestion_analysis))
        return version

    def add(self, owner, investigation_id, body, projection):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, body.expected_version)
            rows = self._rows(conn, owner, investigation_id)
            reference = _reference(body.reference)
            same_role = [item for item in rows if item['role'] == body.role]
            if len(same_role) >= MAX_ROLE_LINKS or any(_reference(Citation.model_validate(item['reference'])) == reference for item in same_role):
                raise InvestigationConflict('EVIDENCE_DUPLICATE_OR_LIMIT', record.version, record.lifecycle)
            now, association_id = utc_now(), uuid4().hex
            conn.execute("""INSERT INTO investigation_evidence
                (id, investigation_id, owner_id, role, reference, location, label, rationale, active, verification,
                 version, created_at, updated_at, actor, review) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'verified', 1, ?, ?, ?, 'unreviewed')""",
                         (association_id, investigation_id, owner, body.role, _json(reference),
                          _json(selected_location(projection['citation'])), projection['citation']['label'], body.rationale, now, now, owner))
            version = self._advance(conn, record, now)
            append_investigation_event(conn, owner, investigation_id, version, body.role + '_evidence_attached',
                                       {'association_id': association_id, 'association_version': 1, 'reference': reference,
                                        'location': selected_location(projection['citation']), 'rationale': body.rationale})
            return version

    def change(self, owner, investigation_id, association_id, body, verification=None):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, body.expected_version, editable=body.operation != 'revalidate')
            rows = self._rows(conn, owner, investigation_id)
            item = next((row for row in rows if row['id'] == association_id), None)
            if item is None:
                raise InvestigationMissing()
            if item['version'] != body.expected_association_version or item['version'] >= MAX_VERSION:
                raise InvestigationConflict('EVIDENCE_VERSION_CONFLICT', record.version, record.lifecycle)
            operation = body.operation
            if ((operation == 'rationale' and item['role'] != 'historical')
                    or (operation == 'review' and body.review != 'unreviewed'
                        and (verification != 'verified' or item['verification'] != 'verified'))):
                raise InvestigationConflict('EVIDENCE_OPERATION_INVALID', record.version, record.lifecycle)
            now = utc_now()
            active = operation != 'remove'
            rationale = body.rationale if operation == 'rationale' else item['rationale']
            review = body.review if operation == 'review' else 'unreviewed'
            status = verification if operation == 'revalidate' else item['verification']
            reviewed_at = now if review != 'unreviewed' else None
            conn.execute("""UPDATE investigation_evidence SET active=?, rationale=?, verification=?,
                         review=?, reviewed_at=?, reviewed_by=?, version=version+1, updated_at=?, actor=?
                         WHERE investigation_id=? AND owner_id=? AND id=? AND version=?""",
                         (active, rationale, status, review, reviewed_at, owner if reviewed_at else None, now, owner,
                          investigation_id, owner, association_id, item['version']))
            version = self._advance(conn, record, now)
            kind = {'remove': 'removed', 'revalidate': 'revalidated', 'rationale': 'rationale_changed', 'review': 'review_changed'}[operation]
            append_investigation_event(conn, owner, investigation_id, version, f"{item['role']}_evidence_{kind}",
                                       {'association_id': association_id, 'association_version': item['version'] + 1,
                                        'previous_association_version': item['version'],
                                        'verification': status, 'review': review, 'rationale': rationale,
                                        'acknowledged_limitations': body.acknowledge_limitations})
            invalidate_conclusion_evidence(conn, owner, investigation_id, version, [item], now)
            return version

    def withdraw(self, owner, investigation_id, expected, failures):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, expected, editable=False)
            rows = [item for item in self._rows(conn, owner, investigation_id) if item['id'] in failures and
                    (item['verification'] != failures[item['id']] or item['review'] != 'unreviewed')]
            if not rows:
                return record.version
            now = utc_now()
            version = self._advance(conn, record, now)
            for item in rows:
                status = failures[item['id']]
                conn.execute("""UPDATE investigation_evidence SET verification=?, review='unreviewed', reviewed_at=NULL,
                             reviewed_by=NULL, version=version+1, updated_at=?, actor=?
                             WHERE id=? AND investigation_id=? AND owner_id=?""",
                             (status, now, owner, item['id'], investigation_id, owner))
                append_investigation_event(conn, owner, investigation_id, version, f"{item['role']}_evidence_invalidated",
                                           {'association_id': item['id'], 'association_version': item['version'] + 1, 'verification': status})
            invalidate_conclusion_evidence(conn, owner, investigation_id, version, rows, now)
            return version

    def events(self, owner, investigation_id, after, limit):
        with read_only_connection(self.path) as conn:
            self._row(conn, owner, investigation_id)
            conn.row_factory = sqlite3.Row
            rows = conn.execute("""SELECT * FROM investigation_events WHERE investigation_id=? AND owner_id=?
                                 AND sequence>? ORDER BY sequence LIMIT ?""", (investigation_id, owner, after, limit)).fetchall()
            return [{**dict(row), 'payload': json.loads(row['payload'])} for row in rows]

    def snapshot(self, owner, investigation_id, expected, kind, manifest, request_id=None):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, expected, editable=kind == 'analysis')
            if request_id and conn.execute("""SELECT 1 FROM investigation_snapshots
                        WHERE investigation_id=? AND owner_id=? AND request_id=?""",
                                           (investigation_id, owner, request_id)).fetchone():
                raise InvestigationConflict('ANALYSIS_REQUEST_REPLAY', record.version, record.lifecycle)
            return self._insert_snapshot(conn, record, kind, manifest, request_id)

    @staticmethod
    def _insert_snapshot(conn, record, kind, manifest, request_id=None):
        snapshot_id, now = uuid4().hex, utc_now()
        event_id = append_investigation_event(conn, record.owner_id, record.id, record.version, kind + '_snapshot_created',
                                              {'snapshot_id': snapshot_id})
        conn.execute('INSERT INTO investigation_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                     (snapshot_id, record.id, record.owner_id, record.version, kind, request_id, event_id, now, _json(manifest)))
        return snapshot_id

    def get_snapshot(self, owner, investigation_id, snapshot_id):
        with read_only_connection(self.path) as conn:
            conn.execute('BEGIN')
            record = unpack(self._row(conn, owner, investigation_id))
            row = conn.execute("""SELECT investigation_version, kind, created_at, manifest
                                  FROM investigation_snapshots WHERE id=? AND investigation_id=? AND owner_id=?""",
                               (snapshot_id, investigation_id, owner)).fetchone()
            if row is None:
                raise InvestigationMissing()
            result = conn.execute("""SELECT kind, payload FROM investigation_events
                WHERE investigation_id=? AND owner_id=? AND kind IN ('analysis_completed','analysis_failed')
                AND json_extract(payload, '$.snapshot_id')=? ORDER BY sequence DESC LIMIT 1""",
                                  (investigation_id, owner, snapshot_id)).fetchone() if row[1] == 'analysis' else None
            return {'id': snapshot_id, 'investigation_id': investigation_id, 'version': row[0], 'kind': row[1],
                    'created_at': row[2], 'current': row[0] == record.version and
                    (row[1] == 'report' or bool(result and result[0] == 'analysis_completed')),
                    'manifest': json.loads(row[3]), 'result': json.loads(result[1]) if result else None}

    def analysis_event(self, owner, investigation_id, expected, snapshot_id, kind, payload):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            if kind == 'analysis_completed':
                self._guard(record, expected)
            return append_investigation_event(conn, owner, investigation_id, record.version, kind,
                                              {'snapshot_id': snapshot_id, **payload})
