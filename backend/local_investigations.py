"""Versioned investigator-authored records in the existing durable local history database."""

import json

from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from backend.agent.sqlite_transaction import immediate_transaction, read_only_connection


MAX_BODY = 65_536
MAX_VERSION = 2**31 - 1
InvestigationId = Annotated[str, StringConstraints(pattern=r'^[0-9a-f]{32}$')]
Lifecycle = Literal['draft', 'active', 'completed', 'archived']
Operation = Literal['activate', 'complete', 'reopen', 'archive', 'restore']
ShortField = Annotated[str, Field(max_length=120)]
Description = Annotated[str, Field(max_length=240)]
LongField = Annotated[str, Field(max_length=2000)]
_TRANSITIONS = {
    'draft': {'activate': 'active', 'archive': 'archived'},
    'active': {'complete': 'completed', 'archive': 'archived'},
    'completed': {'reopen': 'active', 'archive': 'archived'},
    'archived': {'restore': 'active'},
}
COLUMNS = 'id, owner_id, created_at, updated_at, schema_version, version, lifecycle, content, transitioned_by, transitioned_at'


class StrictModel(BaseModel):
    model_config = ConfigDict(strict=True, extra='forbid')


class TemplateIdentity(StrictModel):
    id: Literal['general-equipment', 'centrifugal-pump', 'electric-motor', 'heat-exchanger', 'pressure-vessel']
    version: int = Field(ge=1, le=1)


class InvestigationContent(StrictModel):
    title: ShortField
    problem: LongField
    equipment: ShortField | None = None
    description: Description | None = None
    area: Description | None = None
    symptoms: LongField | None = None
    measurements: LongField | None = None
    context: LongField | None = None
    notes: LongField | None = None
    hypotheses: LongField | None = None
    unknowns: LongField | None = None
    template: TemplateIdentity | None = None

    @field_validator('title', 'problem')
    @classmethod
    def not_blank(cls, value):
        if not value.strip():
            raise ValueError('A title and reported problem are required.')
        return value


class VersionGuard(StrictModel):
    expected_version: int = Field(ge=1, le=MAX_VERSION)


class InvestigationUpdate(VersionGuard):
    content: InvestigationContent


class InvestigationTransition(VersionGuard):
    operation: Operation


class InvestigationProgress(StrictModel):
    missing_information: bool
    evidence: int
    evidence_attention: int
    conclusions: int
    conclusion_attention: int
    actions: int
    action_attention: int
    actions_completed: int
    suggestions: int
    suggestion_attention: int
    report: Literal['none', 'stale', 'generated', 'acknowledged', 'rejected']


class InvestigationSummary(StrictModel):
    id: InvestigationId
    title: ShortField
    updated_at: str
    version: int = Field(ge=1, le=MAX_VERSION)
    lifecycle: Lifecycle
    equipment: ShortField | None
    area: Description | None
    problem: Description
    progress: InvestigationProgress


class InvestigationPage(StrictModel):
    items: list[InvestigationSummary] = Field(max_length=50)
    next_offset: int | None
    lifecycle_counts: dict[Lifecycle, int]


class InvestigationRecord(StrictModel):
    id: InvestigationId
    owner_id: str
    created_at: str
    updated_at: str
    schema_version: int = Field(ge=1, le=1)
    version: int = Field(ge=1, le=MAX_VERSION)
    lifecycle: Lifecycle
    content: InvestigationContent
    transitioned_by: str | None
    transitioned_at: str | None


class InvestigationMissing(LookupError):
    pass


class InvestigationConflict(Exception):
    def __init__(self, code, version, lifecycle):
        self.code, self.version, self.lifecycle = code, version, lifecycle


def initialize_investigations(conn):
    conn.execute("""CREATE TABLE local_investigations (
        id TEXT PRIMARY KEY CHECK(length(id) = 32),
        owner_id TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        schema_version INTEGER NOT NULL CHECK(schema_version = 1),
        version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483647),
        lifecycle TEXT NOT NULL CHECK(lifecycle IN ('draft','active','completed','archived')),
        content TEXT NOT NULL CHECK(length(CAST(content AS BLOB)) <= 65536),
        transitioned_by TEXT REFERENCES users(id), transitioned_at TEXT,
        CHECK((transitioned_by IS NULL) = (transitioned_at IS NULL))
    ) WITHOUT ROWID""")
    conn.execute("""CREATE INDEX idx_local_investigations_owner_updated
                    ON local_investigations(owner_id, updated_at DESC, id DESC)""")
    conn.execute("""CREATE INDEX idx_local_investigations_owner_state_updated
                    ON local_investigations(owner_id, lifecycle, updated_at DESC, id DESC)""")


def append_investigation_event(conn, owner, investigation_id, version, kind, payload):
    previous = conn.execute("""SELECT sequence, id FROM investigation_events
                               WHERE investigation_id=? AND owner_id=? ORDER BY sequence DESC LIMIT 1""",
                            (investigation_id, owner)).fetchone()
    sequence, previous_id = previous if previous else (0, None)
    event_id = uuid4().hex
    conn.execute("""INSERT INTO investigation_events
                    (id, investigation_id, owner_id, sequence, kind, actor, occurred_at, investigation_version,
                     payload, previous_id, schema_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)""",
                 (event_id, investigation_id, owner, sequence + 1, kind, owner, utc_now(), version,
                  json.dumps(payload, ensure_ascii=False, separators=(',', ':')), previous_id))
    return event_id



def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec='microseconds')


def retire_suggestion_analysis(conn, record, version, now, state='invalidated'):
    retired = conn.execute("""UPDATE investigation_suggestion_analyses SET state=?, updated_at=?
        WHERE owner_id=? AND investigation_id=? AND state IN ('requested','completed') RETURNING id""",
        (state, now, record.owner_id, record.id)).fetchone()
    if retired:
        append_investigation_event(conn, record.owner_id, record.id, version,
                                   'suggestion_analysis_' + state, {'analysis_id': retired[0]})


def unpack(row):
    if row[4] != 1:
        raise ValueError('Unsupported investigation content schema.')
    content = InvestigationContent.model_validate_json(row[7])
    return InvestigationRecord(id=row[0], owner_id=row[1], created_at=row[2], updated_at=row[3],
                               schema_version=row[4], version=row[5], lifecycle=row[6], content=content,
                               transitioned_by=row[8], transitioned_at=row[9])


class InvestigationStore:
    def __init__(self, path: Path):
        self.path = path.resolve()

    @staticmethod
    def _row(conn, owner, investigation_id):
        row = conn.execute(f'SELECT {COLUMNS} FROM local_investigations WHERE owner_id=? AND id=?',
                           (owner, investigation_id)).fetchone()
        if row is None:
            raise InvestigationMissing()
        return row

    def get(self, owner, investigation_id):
        with read_only_connection(self.path) as conn:
            return unpack(self._row(conn, owner, investigation_id))

    def list(self, owner, limit, offset, lifecycle=None, query=''):
        with read_only_connection(self.path) as conn:
            conn.execute('BEGIN')
            counts = dict.fromkeys(_TRANSITIONS, 0)
            counts.update(conn.execute("""SELECT lifecycle,count(*) FROM local_investigations
                                          WHERE owner_id=? GROUP BY lifecycle""", (owner,)))
            params = {'owner': owner, 'lifecycle': lifecycle, 'query': query.strip().lower(),
                      'limit': limit + 1, 'offset': offset}
            rows = conn.execute("""
                WITH page AS MATERIALIZED (
                    SELECT * FROM local_investigations
                    WHERE owner_id=:owner AND (:lifecycle IS NULL OR lifecycle=:lifecycle)
                    AND (:query='' OR instr(lower(json_extract(content,'$.title')),:query)>0
                        OR instr(lower(json_extract(content,'$.equipment')),:query)>0
                        OR instr(lower(json_extract(content,'$.area')),:query)>0
                        OR instr(lower(json_extract(content,'$.problem')),:query)>0)
                    ORDER BY updated_at DESC,id DESC LIMIT :limit OFFSET :offset
                ),
                evidence AS (
                    SELECT e.investigation_id,count(*) AS total,sum(e.verification<>'verified') AS attention
                    FROM page p JOIN investigation_evidence e ON e.owner_id=p.owner_id AND e.investigation_id=p.id
                    WHERE e.active=1 GROUP BY e.investigation_id
                ),
                conclusions AS (
                    SELECT c.investigation_id,count(*) AS total,sum(c.review IN ('unreviewed','needs_clarification')) AS attention,
                           max(json_extract(c.content,'$.category')='Missing information and limitations'
                               AND c.review<>'rejected') AS missing
                    FROM page p JOIN investigation_conclusions c ON c.owner_id=p.owner_id AND c.investigation_id=p.id
                    WHERE c.active=1 GROUP BY c.investigation_id
                ),
                actions AS (
                    SELECT a.investigation_id,count(*) AS total,
                           sum(a.status='Proposed' OR a.review IN ('unreviewed','needs_clarification')) AS attention,
                           sum(a.status='Completed') AS completed
                    FROM page p JOIN investigation_actions a ON a.owner_id=p.owner_id AND a.investigation_id=p.id
                    WHERE a.active=1 GROUP BY a.investigation_id
                ),
                suggestions AS (
                    SELECT a.investigation_id,count(*) AS total,
                           sum(s.review IN ('unreviewed','needs_clarification')) AS attention
                    FROM page p JOIN investigation_suggestion_analyses a ON a.owner_id=p.owner_id AND a.investigation_id=p.id
                    JOIN investigation_suggestions s ON s.owner_id=a.owner_id AND s.investigation_id=a.investigation_id AND s.analysis_id=a.id
                    WHERE a.state='completed' AND a.current_version=p.version
                          AND s.action_id IS NULL AND s.conclusion_id IS NULL
                    GROUP BY a.investigation_id
                )
                SELECT p.id,p.owner_id,p.created_at,p.updated_at,p.schema_version,p.version,p.lifecycle,p.content,
                       p.transitioned_by,p.transitioned_at,
                       coalesce(c.missing,0), coalesce(e.total,0),coalesce(e.attention,0),
                       coalesce(c.total,0),coalesce(c.attention,0),coalesce(a.total,0),coalesce(a.attention,0),coalesce(a.completed,0),
                       coalesce(s.total,0),coalesce(s.attention,0),
                       CASE WHEN r.id IS NULL THEN 'none' WHEN snap.investigation_version<>p.version THEN 'stale'
                            ELSE r.state END
                FROM page p
                LEFT JOIN evidence e ON e.investigation_id=p.id
                LEFT JOIN conclusions c ON c.investigation_id=p.id
                LEFT JOIN actions a ON a.investigation_id=p.id
                LEFT JOIN suggestions s ON s.investigation_id=p.id
                LEFT JOIN investigation_final_reports r ON r.owner_id=p.owner_id AND r.investigation_id=p.id AND r.revision=(
                    SELECT max(revision) FROM investigation_final_reports WHERE owner_id=p.owner_id AND investigation_id=p.id)
                LEFT JOIN investigation_snapshots snap ON snap.owner_id=p.owner_id AND snap.investigation_id=p.id AND snap.id=r.snapshot_id
                ORDER BY p.updated_at DESC,p.id DESC
            """, params).fetchall()
        items = []
        for row in rows[:limit]:
            item = unpack(row)
            missing, *metrics = row[10:]
            progress = InvestigationProgress(
                missing_information=bool(missing or (item.content.unknowns or '').strip()),
                **dict(zip(('evidence', 'evidence_attention', 'conclusions', 'conclusion_attention',
                            'actions', 'action_attention', 'actions_completed', 'suggestions', 'suggestion_attention', 'report'),
                           metrics, strict=True)),
            )
            items.append(InvestigationSummary(
                id=item.id, title=item.content.title, updated_at=item.updated_at, version=item.version,
                lifecycle=item.lifecycle, equipment=item.content.equipment, area=item.content.area,
                problem=item.content.problem[:239] + '…' if len(item.content.problem) > 240 else item.content.problem,
                progress=progress,
            ))
        next_offset = offset + limit if len(rows) > limit and offset + limit <= 10_000 else None
        return InvestigationPage(items=items, next_offset=next_offset, lifecycle_counts=counts)

    def create(self, owner, content):
        investigation_id = uuid4().hex
        now = utc_now()
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            conn.execute('''INSERT INTO local_investigations
                            (id, owner_id, created_at, updated_at, schema_version, version, lifecycle, content)
                            VALUES (?, ?, ?, ?, 1, 1, 'draft', ?)''',
                         (investigation_id, owner, now, now, content.model_dump_json(exclude_none=True)))
            append_investigation_event(conn, owner, investigation_id, 1, 'investigation_created', {})
            return unpack(self._row(conn, owner, investigation_id))

    def update(self, owner, investigation_id, change):
        with immediate_transaction(self.path, require_existing=True, full_sync=True) as conn:
            current = unpack(self._row(conn, owner, investigation_id))
            if current.version != change.expected_version or current.version == MAX_VERSION:
                raise InvestigationConflict('INVESTIGATION_VERSION_CONFLICT', current.version, current.lifecycle)
            now = utc_now()
            if isinstance(change, InvestigationUpdate):
                if current.lifecycle not in ('draft', 'active'):
                    raise InvestigationConflict('INVESTIGATION_READ_ONLY', current.version, current.lifecycle)
                cursor = conn.execute('''UPDATE local_investigations SET content=?, version=version+1, updated_at=?
                                         WHERE owner_id=? AND id=? AND version=?''',
                                      (change.content.model_dump_json(exclude_none=True), now, owner, investigation_id, current.version))
            else:
                target = _TRANSITIONS[current.lifecycle].get(change.operation)
                if target is None:
                    raise InvestigationConflict('INVESTIGATION_TRANSITION_INVALID', current.version, current.lifecycle)
                cursor = conn.execute('''UPDATE local_investigations SET lifecycle=?, version=version+1, updated_at=?,
                                         transitioned_by=?, transitioned_at=? WHERE owner_id=? AND id=? AND version=?''',
                                      (target, now, owner, now, owner, investigation_id, current.version))
            if cursor.rowcount != 1:
                raise InvestigationConflict('INVESTIGATION_VERSION_CONFLICT', current.version, current.lifecycle)
            kind = 'content_updated' if isinstance(change, InvestigationUpdate) else 'lifecycle_transition'
            payload = {} if isinstance(change, InvestigationUpdate) else {'from': current.lifecycle, 'to': target}
            append_investigation_event(conn, owner, investigation_id, current.version + 1, kind, payload)
            retire_suggestion_analysis(conn, current, current.version + 1, now)
            return unpack(self._row(conn, owner, investigation_id))
