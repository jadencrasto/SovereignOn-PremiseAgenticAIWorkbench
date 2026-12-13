"""Versioned saved suggestion analyses, investigator review, and atomic adoption."""

import json
import sqlite3
from typing import Literal
from uuid import uuid4

from pydantic import Field, model_validator

from backend.agent.sqlite_transaction import immediate_transaction, read_only_connection
from backend.local_investigation_evidence import SnapshotSelection
from backend.local_investigation_plan import ActionContent, ActionMutation, ConclusionMutation, InvestigationPlanStore
from backend.local_investigations import (
    MAX_VERSION, InvestigationConflict, InvestigationId, InvestigationMissing, LongField, VersionGuard,
    append_investigation_event, retire_suggestion_analysis, unpack, utc_now,
)
from backend.rag.local_conclusions import MAX_SELECTED


CATEGORY = {
    'observation': 'Confirmed observations', 'finding': 'Supported findings',
    'hypothesis': 'Unresolved hypotheses', 'contradiction': 'Contradictions and inconsistencies',
    'missing_information': 'Missing information and limitations',
}


class SavedSuggestionAnalysis(VersionGuard):
    request_id: InvestigationId
    model: str = Field(min_length=1, max_length=180)
    current: list[SnapshotSelection] = Field(min_length=1, max_length=MAX_SELECTED)

    @model_validator(mode='after')
    def distinct(self):
        if not self.model.startswith('ollama/') or not self.model.removeprefix('ollama/').strip():
            raise ValueError('Explicit Ollama model required.')
        if len({item.id for item in self.current}) != len(self.current):
            raise ValueError('Duplicate selected associations.')
        return self


class SuggestionGuard(VersionGuard):
    expected_suggestion_version: int = Field(ge=1, le=MAX_VERSION)
    model: str = Field(min_length=1, max_length=180)


class SuggestionReview(SuggestionGuard):
    review: Literal['unreviewed', 'accepted', 'rejected', 'needs_clarification']
    note: str = Field(default='', max_length=1000)
    acknowledge_limitations: bool = False

    @model_validator(mode='after')
    def acknowledge(self):
        if (self.acknowledge_limitations != (self.review == 'accepted')
                or (self.review == 'needs_clarification' and not self.note.strip())
                or (self.review == 'unreviewed' and self.note)):
            raise ValueError('Invalid review acknowledgement.')
        return self


class Adoption(SuggestionGuard):
    confirmed: bool

    @model_validator(mode='after')
    def require_confirmation(self):
        if not self.confirmed:
            raise ValueError('Confirm creation of a new investigator record.')
        return self


class AdoptConclusion(Adoption):
    description: LongField
    context: LongField = ''
    resolution: LongField = ''

    @model_validator(mode='after')
    def wording(self):
        if not self.description.strip():
            raise ValueError('Investigator wording is required.')
        return self


class AdoptAction(Adoption):
    content: ActionContent
    conclusion_id: InvestigationId | None = None

    @model_validator(mode='after')
    def rationale(self):
        if not self.content.rationale.strip() and self.conclusion_id is None:
            raise ValueError('Action rationale or conclusion required.')
        return self


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def selected_rows(record, picks, rows, *, proofs=False):
    by_id = {item['id']: item for item in rows}
    selected = []
    for pick in picks:
        item = by_id.get(pick.id)
        if (not item or item['role'] != 'current' or item['version'] != pick.version
                or item['verification'] != 'verified' or (proofs and not item.get('proof'))):
            raise InvestigationConflict('SUGGESTION_EVIDENCE_INELIGIBLE', record.version, record.lifecycle)
        selected.append(item)
    return selected


class SuggestionStore(InvestigationPlanStore):
    def recover_interrupted_at_startup(self, owner):
        """Call only after acquiring the durable history lifetime lock, before serving requests."""
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            rows = conn.execute("""SELECT a.id,a.request_id,a.investigation_id,i.version
                FROM investigation_suggestion_analyses a JOIN local_investigations i
                ON (i.id,i.owner_id)=(a.investigation_id,a.owner_id)
                WHERE a.owner_id=? AND a.state='requested' ORDER BY a.investigation_id""", (owner,)).fetchall()
            now = utc_now()
            for analysis_id, request_id, investigation_id, version in rows:
                conn.execute("""UPDATE investigation_suggestion_analyses SET state='failed',updated_at=?
                    WHERE owner_id=? AND investigation_id=? AND id=? AND state='requested'""",
                             (now, owner, investigation_id, analysis_id))
                append_investigation_event(conn, owner, investigation_id, version, 'suggestion_analysis_interrupted',
                                           {'analysis_id': analysis_id, 'request_id': request_id,
                                            'reason': 'previous_history_process_ended'})

    @staticmethod
    def _analysis(conn, record, analysis_id):
        conn.row_factory = sqlite3.Row
        row = conn.execute("""SELECT * FROM investigation_suggestion_analyses
            WHERE investigation_id=? AND owner_id=? AND id=?""", (record.id, record.owner_id, analysis_id)).fetchone()
        if row is None:
            raise InvestigationMissing()
        return row

    def begin(self, owner, investigation_id, body, model, manifest):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, body.expected_version)
            selected_rows(record, body.current, self._rows(conn, owner, investigation_id))
            if conn.execute("""SELECT 1 FROM investigation_suggestion_analyses
                WHERE investigation_id=? AND owner_id=? AND request_id=?""", (investigation_id, owner, body.request_id)).fetchone():
                raise InvestigationConflict('SUGGESTION_REQUEST_REPLAY', record.version, record.lifecycle)
            analysis_id, now = uuid4().hex, utc_now()
            retire_suggestion_analysis(conn, record, record.version, now, 'superseded')
            conn.execute("""INSERT INTO investigation_suggestion_analyses
                (investigation_id,owner_id,id,request_id,input_version,current_version,provider,model,selection,
                 created_at,updated_at,state,manifest) VALUES (?,?,?,?,?,?,'ollama',?,?,?,?,'requested',?)""",
                (investigation_id, owner, analysis_id, body.request_id, record.version, record.version, model, body.model,
                 now, now, _json(manifest)))
            append_investigation_event(conn, owner, investigation_id, record.version, 'suggestion_analysis_requested',
                                       {'analysis_id': analysis_id, 'request_id': body.request_id, 'provider': 'ollama',
                                        'model': model, 'model_digest': manifest['model_digest'], 'evidence': [
                                            {key: item[key] for key in ('id', 'version', 'role')} for item in manifest['evidence']]})
            return analysis_id

    def complete(self, owner, investigation_id, expected, analysis_id, suggestions):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, expected)
            analysis = self._analysis(conn, record, analysis_id)
            if analysis['state'] != 'requested' or analysis['input_version'] != expected:
                raise InvestigationConflict('SUGGESTION_STATE_INVALID', record.version, record.lifecycle)
            now = utc_now()
            identifiers = []
            for ordinal, content in enumerate(suggestions, 1):
                suggestion_id = uuid4().hex
                conn.execute("""INSERT INTO investigation_suggestions
                    (investigation_id,owner_id,id,analysis_id,ordinal,version,content,review,review_note,actor,created_at,updated_at)
                    VALUES (?,?,?,?,?,1,?,'unreviewed','',?,?,?)""",
                    (investigation_id, owner, suggestion_id, analysis_id, ordinal, _json(content), owner, now, now))
                identifiers.append({'id': suggestion_id, 'category': content['category']})
            conn.execute("""UPDATE investigation_suggestion_analyses SET state='completed'
                WHERE investigation_id=? AND owner_id=? AND id=?""", (investigation_id, owner, analysis_id))
            version = self._advance(conn, record, now, suggestion_analysis=analysis_id)
            append_investigation_event(conn, owner, investigation_id, version, 'suggestion_analysis_completed',
                                       {'analysis_id': analysis_id, 'suggestions': identifiers})
            return {'investigation_id': investigation_id, 'analysis_id': analysis_id, 'version': version}

    def fail(self, owner, investigation_id, analysis_id, status):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            analysis = self._analysis(conn, record, analysis_id)
            state = 'cancelled' if status == 499 else 'failed'
            if analysis['state'] not in ('requested', 'invalidated'):
                return
            if analysis['state'] == 'requested':
                conn.execute("""UPDATE investigation_suggestion_analyses SET state=?, updated_at=?
                    WHERE investigation_id=? AND owner_id=? AND id=?""", (state, utc_now(), investigation_id, owner, analysis_id))
            append_investigation_event(conn, owner, investigation_id, record.version, 'suggestion_analysis_' + state,
                                       {'analysis_id': analysis_id, 'status': status})

    @staticmethod
    def _project(row, analysis):
        result = {**dict(row), **json.loads(row['content'])}
        del result['content']
        result['state'] = 'adopted' if row['conclusion_id'] or row['action_id'] else analysis['state']
        return result

    def history(self, owner, investigation_id, expected, offset, limit, suggestion_id=None):
        with read_only_connection(self.path) as conn:
            conn.execute('BEGIN')
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, expected, editable=False)
            conn.row_factory = sqlite3.Row
            if suggestion_id is not None:
                row = conn.execute("""SELECT * FROM investigation_suggestions
                    WHERE investigation_id=? AND owner_id=? AND id=?""", (investigation_id, owner, suggestion_id)).fetchone()
                if row is None:
                    raise InvestigationMissing()
                analysis = self._analysis(conn, record, row['analysis_id'])
                return {'investigation_id': investigation_id, 'version': record.version,
                        'analysis': self._public_analysis(analysis), 'suggestion': self._project(row, analysis)}
            rows = conn.execute("""SELECT * FROM investigation_suggestion_analyses
                WHERE investigation_id=? AND owner_id=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?""",
                (investigation_id, owner, limit + 1, offset)).fetchall()
            analyses = []
            for row in rows[:limit]:
                analysis = self._public_analysis(row)
                records = conn.execute("""SELECT * FROM investigation_suggestions
                    WHERE investigation_id=? AND owner_id=? AND analysis_id=? ORDER BY ordinal""",
                    (investigation_id, owner, row['id']))
                analysis['suggestions'] = [self._project(item, row) for item in records]
                analyses.append(analysis)
            return {'investigation_id': investigation_id, 'version': record.version, 'analyses': analyses,
                    'next_offset': offset + limit if len(rows) > limit else None}

    def model_binding(self, owner, investigation_id, expected, suggestion_id=None):
        with read_only_connection(self.path) as conn:
            conn.execute('BEGIN')
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, expected, editable=False)
            row = conn.execute("""SELECT a.id,a.selection,a.manifest FROM investigation_suggestion_analyses a
                WHERE a.investigation_id=? AND a.owner_id=? AND a.state='completed' AND a.current_version=?
                AND (? IS NULL OR EXISTS (SELECT 1 FROM investigation_suggestions s WHERE
                    (s.investigation_id,s.owner_id,s.analysis_id,s.id)=(a.investigation_id,a.owner_id,a.id,?)))""",
                (investigation_id, owner, expected, suggestion_id, suggestion_id)).fetchone()
            return (row[0], row[1], json.loads(row[2])['model_digest']) if row else None

    def withdraw_model(self, owner, investigation_id, expected, analysis_id):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, expected, editable=False)
            analysis = self._analysis(conn, record, analysis_id)
            if analysis['state'] != 'completed' or analysis['current_version'] != expected:
                raise InvestigationConflict('SUGGESTION_STATE_INVALID', record.version, record.lifecycle)
            version = self._advance(conn, record, utc_now())
            return version

    @staticmethod
    def _public_analysis(row):
        result = dict(row)
        manifest = json.loads(result.pop('manifest'))
        result['evidence'] = manifest['evidence']
        result['model_digest'] = manifest['model_digest']
        return result

    def change_suggestion(self, owner, investigation_id, suggestion_id, body, associations):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            record = unpack(self._row(conn, owner, investigation_id))
            self._guard(record, body.expected_version)
            conn.row_factory = sqlite3.Row
            row = conn.execute("""SELECT * FROM investigation_suggestions WHERE investigation_id=? AND owner_id=? AND id=?""",
                               (investigation_id, owner, suggestion_id)).fetchone()
            if row is None:
                raise InvestigationMissing()
            if row['conclusion_id'] or row['action_id']:
                raise InvestigationConflict('SUGGESTION_ALREADY_ADOPTED', record.version, record.lifecycle)
            if row['version'] != body.expected_suggestion_version or row['version'] >= MAX_VERSION:
                raise InvestigationConflict('SUGGESTION_VERSION_CONFLICT', record.version, record.lifecycle)
            analysis = self._analysis(conn, record, row['analysis_id'])
            if (analysis['state'] != 'completed' or analysis['current_version'] != record.version
                    or analysis['selection'] != body.model):
                raise InvestigationConflict('SUGGESTION_STATE_INVALID', record.version, record.lifecycle)
            manifest = json.loads(analysis['manifest'])
            selected_rows(record, [SnapshotSelection(id=item['id'], version=item['version']) for item in manifest['evidence']],
                          associations, proofs=True)
            content = json.loads(row['content'])
            now, next_version = utc_now(), row['version'] + 1
            payload = {'suggestion_id': suggestion_id, 'suggestion_version': next_version, 'analysis_id': analysis['id']}
            if isinstance(body, SuggestionReview):
                version = self._advance(conn, record, now, suggestion_analysis=analysis['id'])
                reviewed = body.review != 'unreviewed'
                conn.execute("""UPDATE investigation_suggestions SET version=?,review=?,review_note=?,reviewed_version=?,
                        reviewed_at=?,reviewed_by=?,updated_at=?,actor=? WHERE investigation_id=? AND owner_id=? AND id=?""",
                    (next_version, body.review, body.note, row['version'] if reviewed else None,
                     now if reviewed else None, owner if reviewed else None, now, owner, investigation_id, owner, suggestion_id))
                event, plan_record = 'suggestion_reviewed', None
                payload.update(review=body.review, reviewed_version=row['version'],
                               acknowledged_limitations=body.acknowledge_limitations)
            else:
                if row['review'] != 'accepted':
                    raise InvestigationConflict('SUGGESTION_NOT_ACCEPTED', record.version, record.lifecycle)
                action = isinstance(body, AdoptAction)
                if action != (content['category'] == 'action'):
                    raise InvestigationConflict('SUGGESTION_ADOPTION_TYPE', record.version, record.lifecycle)
                description = body.content.description if action else body.description
                if description.strip().casefold() == content['text'].strip().casefold():
                    raise InvestigationConflict('SUGGESTION_WORDING_REQUIRED', record.version, record.lifecycle)
                if action:
                    if body.conclusion_id:
                        target = self._records(conn, owner, investigation_id, actions=False).get(body.conclusion_id)
                        if target is None:
                            raise InvestigationMissing()
                        links = self._links(conn, owner, investigation_id, associations)
                        relationship = self._relationship(
                            {'conclusion_id': target['id'], 'conclusion_revision': target['content_revision']},
                            {target['id']: target}, links)
                        if relationship != 'linked':
                            raise InvestigationConflict('SUGGESTION_CONCLUSION_INELIGIBLE', record.version, record.lifecycle)
                    change = ActionMutation(operation='create', expected_version=record.version, content=body.content,
                                            conclusion_id=body.conclusion_id)
                else:
                    if body.resolution and content['category'] != 'contradiction':
                        raise InvestigationConflict('SUGGESTION_ADOPTION_TYPE', record.version, record.lifecycle)
                    change = ConclusionMutation.model_validate({
                        'operation': 'create', 'expected_version': record.version, 'content': {
                            'category': CATEGORY[content['category']], 'description': body.description,
                            'context': body.context, 'resolution': body.resolution,
                            'origin': content.get('origin') or 'User-reported'},
                        'evidence': [{key: item[key] for key in ('id', 'version')} for item in content['evidence']],
                    })
                plan_record = self._mutate(conn, owner, investigation_id, change, associations,
                                           suggestion_analysis=analysis['id'])
                version = plan_record['version']
                conn.execute("""UPDATE investigation_suggestions SET version=?,conclusion_id=?,action_id=?,updated_at=?,actor=?
                    WHERE investigation_id=? AND owner_id=? AND id=?""",
                    (next_version, None if action else plan_record['id'], plan_record['id'] if action else None,
                     now, owner, investigation_id, owner, suggestion_id))
                event = 'suggestion_adopted_action' if action else 'suggestion_adopted_conclusion'
                payload.update(record_id=plan_record['id'], record_version=plan_record['record_version'])
            append_investigation_event(conn, owner, investigation_id, version, event, payload)
            return {'investigation_id': investigation_id, 'version': version, 'suggestion_id': suggestion_id,
                    'suggestion_version': next_version, 'plan_record': plan_record}
