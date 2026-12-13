"""Deterministic final reports and explicit review for saved investigations."""

import json
import sqlite3
from typing import Literal
from uuid import uuid4

from pydantic import Field, model_validator

from backend.agent.sqlite_transaction import immediate_transaction, read_only_connection
from backend.local_investigation_evidence import report_input_manifest
from backend.local_investigation_plan import InvestigationPlanStore
from backend.local_investigations import (
    MAX_VERSION, InvestigationConflict, InvestigationMissing, StrictModel, VersionGuard,
    append_investigation_event, unpack, utc_now,
)

MAX_REPORT_BYTES = 2_097_152
MAX_SNAPSHOT_BYTES = 131_072

LIMITATIONS = (
    'Reported observations and hypotheses retain their investigator-entered status.',
    'Evidence verification is a point-in-time identity check. Use the Evidence area to inspect eligible excerpts.',
    'Timeline events and equipment-template field values are unavailable in the saved investigation.',
    'Internal acknowledgement records review of this report revision and carries no operational authorization.',
)


class Checklist(StrictModel):
    investigation: bool = False
    current_evidence: bool = False
    historical_evidence: bool = False
    conclusions: bool = False
    actions: bool = False
    limitations: bool = False
    adoption_provenance: bool = False
    stale_evidence: bool = False


class ReportDecision(VersionGuard):
    expected_report_version: int = Field(ge=1, le=MAX_VERSION)
    decision: Literal['acknowledged', 'rejected']
    checklist: Checklist
    note: str = Field(default='', max_length=2000)

    @model_validator(mode='after')
    def review_requirements(self):
        if self.decision == 'acknowledged' and not all(self.checklist.model_dump().values()):
            raise ValueError('Complete every report review check.')
        if self.decision == 'rejected' and not self.note.strip():
            raise ValueError('Explain why the report requires regeneration.')
        return self


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


class FinalInvestigationReports(InvestigationPlanStore):
    @staticmethod
    def _require_report_mutation(record):
        if record.lifecycle == 'archived':
            raise InvestigationConflict('REPORT_ARCHIVED', record.version, record.lifecycle)

    @staticmethod
    def _scope(record):
        return record.id, record.owner_id

    def _latest(self, conn, record):
        conn.row_factory = sqlite3.Row
        return conn.execute("""SELECT r.id,r.revision,r.version,r.state,s.investigation_version,r.snapshot_id
            FROM investigation_final_reports r JOIN investigation_snapshots s ON
                (s.investigation_id,s.owner_id,s.id)=(r.investigation_id,r.owner_id,r.snapshot_id)
            WHERE r.investigation_id=? AND r.owner_id=? ORDER BY r.revision DESC LIMIT 1""", self._scope(record)).fetchone()

    @staticmethod
    def _summary(row, record, latest_revision):
        result = {key: row[key] for key in ('id', 'revision', 'version', 'snapshot_id', 'investigation_version',
                                           'state', 'generated_at', 'updated_at', 'reviewed_at')}
        result['currentness'] = ('stale' if row['investigation_version'] != record.version else
                                 'superseded' if row['revision'] != latest_revision else 'current')
        result['current'] = result['currentness'] == 'current'
        return result

    def _detail(self, conn, record, report_id, latest_revision):
        conn.row_factory = sqlite3.Row
        row = conn.execute("""SELECT r.*,s.investigation_version,s.manifest
            FROM investigation_final_reports r JOIN investigation_snapshots s ON
                (s.investigation_id,s.owner_id,s.id)=(r.investigation_id,r.owner_id,r.snapshot_id)
            WHERE r.investigation_id=? AND r.owner_id=? AND r.id=? AND s.kind='report'""",
            (*self._scope(record), report_id)).fetchone()
        if row is None:
            raise InvestigationMissing()
        return {
            **self._summary(row, record, latest_revision),
            'investigation_id': record.id, 'current_investigation_version': record.version,
            'input': json.loads(row['manifest']), 'content': json.loads(row['content']),
            'generated_by': row['generated_by'], 'reviewed_by': row['reviewed_by'],
            'reviewed_version': row['reviewed_version'], 'review_note': row['review_note'],
            'checklist': json.loads(row['checklist']) if row['checklist'] is not None else None,
        }

    def page(self, owner, investigation_id, expected, before, limit):
        with read_only_connection(self.path) as conn:
            conn.execute('BEGIN')
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, expected, editable=False)
            latest = self._latest(conn, record)
            rows = conn.execute("""SELECT r.id,r.revision,r.version,r.state,r.snapshot_id,r.generated_at,
                       r.updated_at,r.reviewed_at,s.investigation_version
                FROM investigation_final_reports r JOIN investigation_snapshots s ON
                    (s.investigation_id,s.owner_id,s.id)=(r.investigation_id,r.owner_id,r.snapshot_id)
                WHERE r.investigation_id=? AND r.owner_id=? AND s.kind='report' AND r.revision<?
                ORDER BY r.revision DESC LIMIT ?""", (*self._scope(record), before, limit + 1)).fetchall()
            return {'investigation_id': record.id, 'version': record.version,
                    'current_id': latest['id'] if latest and latest['investigation_version'] == record.version else None,
                    'items': [self._summary(row, record, latest['revision']) for row in rows[:limit]],
                    'next_before': rows[limit - 1]['revision'] if len(rows) > limit else None}

    def detail(self, owner, investigation_id, expected, report_id):
        with read_only_connection(self.path) as conn:
            conn.execute('BEGIN')
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, expected, editable=False)
            latest = self._latest(conn, record)
            return self._detail(conn, record, report_id, latest['revision'] if latest else None)

    def _adoption(self, conn, record):
        rows = conn.execute("""SELECT s.id,s.analysis_id,s.conclusion_id,s.action_id,a.provider,a.model,
                json_extract(a.manifest, '$.model_digest') AS model_digest,s.updated_at AS adopted_at,s.actor
            FROM investigation_suggestions s JOIN investigation_suggestion_analyses a
                ON (a.investigation_id,a.owner_id,a.id)=(s.investigation_id,s.owner_id,s.analysis_id)
            LEFT JOIN investigation_conclusions c
                ON (c.investigation_id,c.owner_id,c.id)=(s.investigation_id,s.owner_id,s.conclusion_id)
            LEFT JOIN investigation_actions p
                ON (p.investigation_id,p.owner_id,p.id)=(s.investigation_id,s.owner_id,s.action_id)
            WHERE s.investigation_id=? AND s.owner_id=? AND (c.active=1 OR p.active=1)
            ORDER BY s.id""", self._scope(record))
        return [dict(row) for row in rows]

    def generate(self, owner, investigation_id, expected, associations):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, expected, editable=False)
            self._require_report_mutation(record)
            latest = self._latest(conn, record)
            if latest and latest['investigation_version'] == record.version and latest['state'] != 'rejected':
                return self._detail(conn, record, latest['id'], latest['revision'])
            revision = latest['revision'] + 1 if latest else 1
            if revision > MAX_VERSION:
                raise InvestigationConflict('REPORT_REVISION_LIMIT', record.version, record.lifecycle)
            manifest = report_input_manifest(record, associations)
            verified_ids = {item['id'] for item in associations if item.get('proof')}
            for item in manifest['evidence']:
                if item['verification'] == 'verified' and item['id'] not in verified_ids:
                    item['verification'] = 'unconfirmed'
            plan = self._plan_projection(conn, record, associations)
            content = {'schema_version': 1, 'conclusions': plan['conclusions'], 'actions': plan['actions'],
                       'adoption': self._adoption(conn, record), 'limitations': LIMITATIONS}
            serialized = _json(content)
            if (len(serialized.encode('utf-8')) > MAX_REPORT_BYTES
                    or len(_json(manifest).encode('utf-8')) > MAX_SNAPSHOT_BYTES):
                raise InvestigationConflict('REPORT_SIZE_LIMIT', record.version, record.lifecycle)
            snapshot_id = self._insert_snapshot(conn, record, 'report', manifest)
            report_id, now = uuid4().hex, utc_now()
            conn.execute("""INSERT INTO investigation_final_reports
                (investigation_id,owner_id,id,revision,version,snapshot_id,schema_version,content,state,
                 generated_at,updated_at,generated_by) VALUES (?,?,?,?,1,?,1,?,'generated',?,?,?)""",
                (investigation_id, owner, report_id, revision, snapshot_id, serialized, now, now, owner))
            append_investigation_event(conn, owner, investigation_id, record.version, 'final_report_generated',
                                       {'report_id': report_id, 'revision': revision, 'snapshot_id': snapshot_id})
            return self._detail(conn, record, report_id, revision)

    def decide(self, owner, investigation_id, report_id, body):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, body.expected_version, editable=False)
            self._require_report_mutation(record)
            latest = self._latest(conn, record)
            if latest is None or latest['id'] != report_id:
                row = conn.execute("""SELECT 1 FROM investigation_final_reports
                    WHERE investigation_id=? AND owner_id=? AND id=?""", (*self._scope(record), report_id)).fetchone()
                if row is None:
                    raise InvestigationMissing()
                raise InvestigationConflict('REPORT_NOT_CURRENT', record.version, record.lifecycle)
            if latest['investigation_version'] != record.version:
                raise InvestigationConflict('REPORT_NOT_CURRENT', record.version, record.lifecycle)
            if latest['version'] != body.expected_report_version:
                raise InvestigationConflict('REPORT_VERSION_CONFLICT', record.version, record.lifecycle)
            if latest['state'] != 'generated':
                raise InvestigationConflict('REPORT_ALREADY_REVIEWED', record.version, record.lifecycle)
            now, checks = utc_now(), body.checklist.model_dump()
            conn.execute("""UPDATE investigation_final_reports
                SET state=?,version=2,reviewed_version=1,reviewed_at=?,reviewed_by=?,updated_at=?,checklist=?,review_note=?
                WHERE investigation_id=? AND owner_id=? AND id=? AND version=1""",
                (body.decision, now, owner, now, _json(checks), body.note, investigation_id, owner, report_id))
            append_investigation_event(conn, owner, investigation_id, record.version, 'final_report_' + body.decision,
                                       {'report_id': report_id, 'revision': latest['revision'], 'snapshot_id': latest['snapshot_id'],
                                        'reviewed_version': 1, 'version': 2, 'checklist': checks})
            return self._detail(conn, record, report_id, latest['revision'])
