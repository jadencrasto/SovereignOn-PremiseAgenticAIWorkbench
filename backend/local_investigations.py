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


class InvestigationSummary(StrictModel):
    id: InvestigationId
    title: ShortField
    updated_at: str
    version: int = Field(ge=1, le=MAX_VERSION)
    lifecycle: Lifecycle


class InvestigationPage(StrictModel):
    items: list[InvestigationSummary] = Field(max_length=50)
    next_offset: int | None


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

    def list(self, owner, limit, offset, lifecycle=None):
        with read_only_connection(self.path) as conn:
            if lifecycle is None:
                rows = conn.execute(f'''SELECT {COLUMNS} FROM local_investigations WHERE owner_id=?
                                        ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?''',
                                    (owner, limit + 1, offset)).fetchall()
            else:
                rows = conn.execute(f'''SELECT {COLUMNS} FROM local_investigations WHERE owner_id=? AND lifecycle=?
                                        ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?''',
                                    (owner, lifecycle, limit + 1, offset)).fetchall()
        items = []
        for row in rows[:limit]:
            item = unpack(row)
            items.append(InvestigationSummary(id=item.id, title=item.content.title, updated_at=item.updated_at,
                                              version=item.version, lifecycle=item.lifecycle))
        return InvestigationPage(items=items, next_offset=offset + limit if len(rows) > limit else None)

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
            return unpack(self._row(conn, owner, investigation_id))
