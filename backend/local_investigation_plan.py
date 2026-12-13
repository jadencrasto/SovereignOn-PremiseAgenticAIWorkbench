"""Durable investigator-authored conclusions and follow-up actions."""

import sqlite3
from datetime import date
from typing import Literal
from uuid import uuid4

from pydantic import Field, model_validator

from backend.agent.sqlite_transaction import immediate_transaction, read_only_connection
from backend.local_investigation_evidence import EvidenceStore, SnapshotSelection
from backend.local_investigations import (
    MAX_VERSION, InvestigationConflict, InvestigationId, InvestigationMissing, LongField,
    ShortField, StrictModel, VersionGuard, append_investigation_event, unpack, utc_now,
)
from backend.rag.local_conclusions import SelectedLocation
from backend.rag.local_knowledge import Citation

MAX_PLAN_RECORDS = 30
ConclusionReview = Literal['unreviewed', 'accepted', 'rejected', 'needs_clarification']
ActionReview = Literal['unreviewed', 'reviewed', 'needs_clarification']
ActionStatus = Literal['Proposed', 'Accepted for investigation', 'In progress', 'Completed', 'Deferred', 'Cancelled']


class ConclusionContent(StrictModel):
    category: Literal['Confirmed observations', 'Supported findings', 'Unresolved hypotheses',
                      'Contradictions and inconsistencies', 'Missing information and limitations']
    description: LongField
    context: LongField = ''
    origin: Literal['User-reported', 'Registered-source-supported'] = 'User-reported'
    resolution: LongField = ''

    @model_validator(mode='after')
    def validate_content(self):
        if (not self.description.strip()
                or (self.category != 'Confirmed observations' and self.origin != 'User-reported')
                or (self.category != 'Contradictions and inconsistencies' and self.resolution)):
            raise ValueError('Invalid conclusion content.')
        return self

    def needs_current_evidence(self):
        return self.category == 'Supported findings' or self.origin == 'Registered-source-supported'


class ActionContent(StrictModel):
    description: LongField
    rationale: LongField = ''
    priority: Literal['Low', 'Normal', 'High'] = 'Normal'
    role: ShortField
    due: str = Field(default='', pattern=r'^(?:\d{4}-\d{2}-\d{2})?$', max_length=10)
    notes: LongField = ''

    @model_validator(mode='after')
    def validate_content(self):
        if not self.description.strip() or not self.role.strip():
            raise ValueError('Description and responsible role are required.')
        if self.due:
            date.fromisoformat(self.due)
        return self


class PlanMutation(VersionGuard):
    operation: Literal['create', 'edit', 'review', 'remove', 'status']
    id: InvestigationId | None = None
    expected_record_version: int | None = Field(default=None, ge=1, le=MAX_VERSION)
    note: str = Field(default='', max_length=1000)
    acknowledge_limitations: bool = False

    @model_validator(mode='after')
    def validate_operation(self):
        if self.operation == 'create':
            valid_identity = self.id is None and self.expected_record_version is None
        else:
            valid_identity = self.id is not None and self.expected_record_version is not None
        if not valid_identity or (self.operation != 'review' and (self.note or self.acknowledge_limitations)):
            raise ValueError('Invalid record operation.')
        return self

    def validate_review(self, review):
        if (review is None or (review == 'needs_clarification' and not self.note.strip())
                or self.acknowledge_limitations != (review in ('accepted', 'reviewed'))
                or (review == 'unreviewed' and self.note)):
            raise ValueError('Invalid review acknowledgement.')


class ConclusionMutation(PlanMutation):
    content: ConclusionContent | None = None
    evidence: list[SnapshotSelection] = Field(default_factory=list, max_length=4)
    review: ConclusionReview | None = None

    @model_validator(mode='after')
    def validate_fields(self):
        editing = self.operation in ('create', 'edit')
        if (self.operation == 'status' or editing != (self.content is not None)
                or (not editing and self.evidence) or len({link.id for link in self.evidence}) != len(self.evidence)
                or (self.operation != 'review' and self.review is not None)):
            raise ValueError('Invalid conclusion operation fields.')
        if self.operation == 'review':
            self.validate_review(self.review)
        return self


class ActionMutation(PlanMutation):
    content: ActionContent | None = None
    conclusion_id: InvestigationId | None = None
    reassess_link: bool = False
    review: ActionReview | None = None
    status: ActionStatus | None = None

    @model_validator(mode='after')
    def validate_fields(self):
        editing = self.operation in ('create', 'edit')
        if (editing != (self.content is not None) or (not editing and self.conclusion_id is not None)
                or (self.reassess_link and (self.operation != 'edit' or self.conclusion_id is None))
                or (self.operation == 'status') != (self.status is not None)
                or (self.operation != 'review' and self.review is not None)):
            raise ValueError('Invalid action operation fields.')
        if self.content and not (self.content.rationale.strip() or self.conclusion_id):
            raise ValueError('An action requires a rationale or linked conclusion.')
        if self.operation == 'review':
            self.validate_review(self.review)
        return self


class InvestigationPlanStore(EvidenceStore):
    @staticmethod
    def _records(conn, owner, investigation_id, *, actions):
        conn.row_factory = sqlite3.Row
        table = 'investigation_actions' if actions else 'investigation_conclusions'
        model = ActionContent if actions else ConclusionContent
        rows = conn.execute(f"""SELECT * FROM {table} WHERE investigation_id=? AND owner_id=? AND active=1
                                ORDER BY created_at,id LIMIT 31""", (investigation_id, owner))
        records = {}
        for row in rows:
            item = dict(row)
            item['content'] = model.model_validate_json(item['content']).model_dump()
            records[item['id']] = item
        if len(records) > MAX_PLAN_RECORDS:
            raise ValueError('Unexpected investigation plan size.')
        return records

    @staticmethod
    def _links(conn, owner, investigation_id, association_rows):
        proofs = {item['id']: item for item in association_rows}
        links = {}
        for conclusion_id, association_id, role, version, reference, location, label in conn.execute("""
            SELECT l.conclusion_id,l.association_id,l.role,l.association_version,e.reference,e.location,e.label
            FROM investigation_conclusion_evidence l
            JOIN investigation_conclusions c ON (c.investigation_id,c.owner_id,c.id)=(l.investigation_id,l.owner_id,l.conclusion_id)
            JOIN investigation_evidence e ON (e.investigation_id,e.owner_id,e.id,e.role)=(l.investigation_id,l.owner_id,l.association_id,l.role)
            WHERE l.investigation_id=? AND l.owner_id=? AND l.conclusion_id=c.id AND c.active=1
            ORDER BY l.conclusion_id,l.association_id
        """, (investigation_id, owner)):
            item = proofs.get(association_id)
            state = 'stale'
            if item:
                if item['verification'] != 'verified':
                    state = item['verification']
                elif item['version'] != version or not item.get('proof') or item['role'] != role:
                    state = 'unconfirmed'
                else:
                    state = 'verified'
            links.setdefault(conclusion_id, []).append({
                'id': association_id, 'role': role, 'version': version, 'verification': state,
                'reference': Citation.model_validate_json(reference).model_dump(exclude_none=True),
                'location': SelectedLocation.model_validate_json(location).model_dump(exclude_none=True),
                'label': label,
            })
        return links

    @staticmethod
    def _relationship(action, conclusions, links):
        if action['conclusion_id'] is None:
            return 'unlinked'
        target = conclusions.get(action['conclusion_id'])
        if not target:
            return 'unavailable'
        if target['review'] == 'rejected':
            return 'rejected'
        if target['content_revision'] != action['conclusion_revision']:
            return 'changed'
        if (target['review'] == 'needs_clarification'
                or any(link['verification'] != 'verified' for link in links.get(target['id'], ()))
                or (target['content']['category'] == 'Contradictions and inconsistencies'
                    and not target['content']['resolution'].strip())):
            return 'unresolved'
        return 'linked'

    def plan(self, owner, investigation_id, expected, associations):
        with read_only_connection(self.path) as conn:
            conn.execute('BEGIN')
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, expected, editable=False)
            return self._plan_projection(conn, record, associations)

    def _plan_projection(self, conn, record, associations):
        conclusions = self._records(conn, record.owner_id, record.id, actions=False)
        actions = self._records(conn, record.owner_id, record.id, actions=True)
        links = self._links(conn, record.owner_id, record.id, associations)
        for item in conclusions.values():
            item['evidence'] = links.get(item['id'], [])
            if any(link['verification'] != 'verified' for link in item['evidence']) and item['review'] == 'accepted':
                item.update(review='unreviewed', review_note='', reviewed_at=None, reviewed_by=None,
                            reviewed_record_version=None)
        for item in actions.values():
            item['relationship'] = self._relationship(item, conclusions, links)
        return {'investigation_id': record.id, 'version': record.version,
                'conclusions': list(conclusions.values()), 'actions': list(actions.values())}

    @staticmethod
    def _selected_evidence(record, body, associations):
        eligible = {item['id']: item for item in associations if item['verification'] == 'verified' and item.get('proof')}
        result = []
        for link in body.evidence:
            item = eligible.get(link.id)
            if item is None or item['version'] != link.version:
                raise InvestigationConflict('PLAN_EVIDENCE_INELIGIBLE', record.version, record.lifecycle)
            result.append({'id': item['id'], 'role': item['role'], 'version': item['version']})
        if body.content.needs_current_evidence() and not any(item['role'] == 'current' for item in result):
            raise InvestigationConflict('PLAN_CURRENT_EVIDENCE_REQUIRED', record.version, record.lifecycle)
        return result

    def mutate(self, owner, investigation_id, body, associations):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            return self._mutate(conn, owner, investigation_id, body, associations)

    def _mutate(self, conn, owner, investigation_id, body, associations, *, suggestion_analysis=None):
        actions = isinstance(body, ActionMutation)
        table = 'investigation_actions' if actions else 'investigation_conclusions'
        noun = 'action' if actions else 'conclusion'
        operation = body.operation
        record = unpack(self._row(conn, owner, investigation_id))
        self._guard(record, body.expected_version)
        conclusions = self._records(conn, owner, investigation_id, actions=False)
        records = self._records(conn, owner, investigation_id, actions=True) if actions else conclusions
        old = records.get(body.id)
        if operation == 'create':
            if len(records) >= MAX_PLAN_RECORDS:
                raise InvestigationConflict('PLAN_RECORD_LIMIT', record.version, record.lifecycle)
        elif old is None:
            raise InvestigationMissing()
        elif old['version'] != body.expected_record_version or old['version'] >= MAX_VERSION:
            raise InvestigationConflict('PLAN_RECORD_VERSION_CONFLICT', record.version, record.lifecycle)
        links = self._links(conn, owner, investigation_id, associations)
        evidence = links.get(body.id, [])
        link_id = old.get('conclusion_id') if old else None
        link_revision = old.get('conclusion_revision') if old else None
        if operation in ('create', 'edit'):
            if actions:
                if body.conclusion_id != link_id or body.reassess_link:
                    link_id = body.conclusion_id
                    target = conclusions.get(link_id)
                    if link_id is not None and target is None:
                        raise InvestigationMissing()
                    link_revision = target['content_revision'] if target else None
            else:
                evidence = self._selected_evidence(record, body, associations)
        elif operation == 'review' and body.review == 'accepted':
            content = ConclusionContent.model_validate(old['content'])
            if (any(item['verification'] != 'verified' for item in evidence)
                    or (content.needs_current_evidence() and not any(item['role'] == 'current' for item in evidence))
                    or (content.category == 'Contradictions and inconsistencies'
                        and (not content.resolution.strip() or not evidence))):
                raise InvestigationConflict('PLAN_REVIEW_INELIGIBLE', record.version, record.lifecycle)

        now = utc_now()
        record_id = old['id'] if old else uuid4().hex
        next_version = old['version'] + 1 if old else 1
        revision = old['content_revision'] + int(operation == 'edit') if old else 1
        content = body.content if body.content else (
            ActionContent.model_validate(old['content']) if actions else ConclusionContent.model_validate(old['content']))
        review = body.review if operation == 'review' else 'unreviewed'
        reviewed = review != 'unreviewed'
        if operation == 'create':
            conn.execute(f"""INSERT INTO {table} (investigation_id,owner_id,id,version,content_revision,active,
                content,created_at,updated_at,actor,review,review_note) VALUES (?,?,?,1,1,1,?,?,?,?,'unreviewed','')""",
                (investigation_id, owner, record_id, content.model_dump_json(), now, now, owner))
        else:
            conn.execute(f"""UPDATE {table} SET version=?, content_revision=?, active=?, content=?, updated_at=?,
                actor=?, review=?, review_note=?, reviewed_at=?, reviewed_by=?, reviewed_record_version=?
                WHERE investigation_id=? AND owner_id=? AND id=?""",
                (next_version, revision, operation != 'remove', content.model_dump_json(), now, owner, review,
                 body.note if reviewed else '', now if reviewed else None, owner if reviewed else None,
                 old['version'] if reviewed else None, investigation_id, owner, record_id))
        version = self._advance(conn, record, now, suggestion_analysis=suggestion_analysis)
        payload = {'id': record_id, 'version': next_version}
        if actions:
            status = body.status if operation == 'status' else (old['status'] if old else 'Proposed')
            conn.execute("""UPDATE investigation_actions SET conclusion_id=?, conclusion_revision=?, status=?
                            WHERE investigation_id=? AND owner_id=? AND id=?""",
                         (link_id, link_revision, status, investigation_id, owner, record_id))
            payload['status'] = status
        if operation == 'review':
            payload.update(review=review, reviewed_record_version=old['version'],
                           acknowledged_limitations=body.acknowledge_limitations)
        if not actions and operation in ('create', 'edit'):
            conn.execute("""DELETE FROM investigation_conclusion_evidence
                            WHERE investigation_id=? AND owner_id=? AND conclusion_id=?""",
                         (investigation_id, owner, record_id))
            conn.executemany("""INSERT INTO investigation_conclusion_evidence VALUES (?,?,?,?,?,?)""",
                             [(investigation_id, owner, record_id, item['id'], item['role'], item['version'])
                              for item in evidence])
        if not actions and operation in ('create', 'edit', 'review'):
            payload['evidence'] = [{key: item[key] for key in ('id', 'role', 'version')} for item in evidence]
        suffix = {'create': 'created', 'edit': 'edited', 'review': 'reviewed', 'remove': 'deactivated',
                  'status': 'status_changed'}[operation]
        append_investigation_event(conn, owner, investigation_id, version, f'{noun}_{suffix}', payload)
        if actions and ((old.get('conclusion_id') if old else None) != link_id
                        or (old.get('conclusion_revision') if old else None) != link_revision):
            append_investigation_event(conn, owner, investigation_id, version,
                                       'action_linked' if link_id else 'action_unlinked',
                                       {'id': record_id, 'version': next_version, 'conclusion_id': link_id,
                                        'conclusion_revision': link_revision})
        return {'investigation_id': record.id, 'version': version, 'id': record_id, 'record_version': next_version}
