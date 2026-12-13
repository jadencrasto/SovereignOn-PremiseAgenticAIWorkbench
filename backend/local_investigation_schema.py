"""Additive investigation layouts for the durable local history database."""

from backend.local_investigations import append_investigation_event

V3_OBJECTS = {
    ('index', 'idx_investigation_identity_owner'), ('table', 'investigation_evidence'),
    ('index', 'idx_investigation_evidence_active'), ('table', 'investigation_events'),
    ('table', 'investigation_snapshots'), ('index', 'idx_investigation_snapshots_scope'),
}

V4_OBJECTS = {
    ('index', 'idx_investigation_evidence_owner_id'), ('table', 'investigation_conclusions'),
    ('table', 'investigation_actions'), ('table', 'investigation_conclusion_evidence'),
    ('index', 'idx_investigation_conclusions_active'), ('index', 'idx_investigation_actions_active'),
    ('index', 'idx_investigation_conclusion_evidence_association'),
}



def initialize_evidence(conn):
    conn.execute('CREATE UNIQUE INDEX idx_investigation_identity_owner ON local_investigations(id, owner_id)')
    conn.execute("""CREATE TABLE investigation_evidence (
        id TEXT PRIMARY KEY, investigation_id TEXT NOT NULL, owner_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('current','historical')),
        reference TEXT NOT NULL CHECK(length(reference)<=1024),
        location TEXT NOT NULL CHECK(length(location)<=2048),
        label TEXT NOT NULL CHECK(length(label)<=180),
        rationale TEXT CHECK(length(rationale)<=1000),
        active INTEGER NOT NULL CHECK(active IN (0,1)),
        verification TEXT NOT NULL CHECK(verification IN ('verified','stale','unconfirmed')),
        version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483647),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, actor TEXT NOT NULL REFERENCES users(id),
        review TEXT NOT NULL, reviewed_at TEXT, reviewed_by TEXT REFERENCES users(id),
        FOREIGN KEY(investigation_id,owner_id) REFERENCES local_investigations(id,owner_id)
    ) WITHOUT ROWID""")
    conn.execute("""CREATE UNIQUE INDEX idx_investigation_evidence_active
                    ON investigation_evidence(investigation_id, owner_id, role, reference) WHERE active=1""")
    conn.execute("""CREATE TABLE investigation_events (
        id TEXT PRIMARY KEY, investigation_id TEXT NOT NULL, owner_id TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK(sequence>0), kind TEXT NOT NULL, actor TEXT NOT NULL REFERENCES users(id),
        occurred_at TEXT NOT NULL, investigation_version INTEGER NOT NULL, payload TEXT NOT NULL
            CHECK(length(CAST(payload AS BLOB))<=8192),
        previous_id TEXT REFERENCES investigation_events(id), schema_version INTEGER NOT NULL CHECK(schema_version=1),
        UNIQUE(investigation_id,owner_id,sequence),
        FOREIGN KEY(investigation_id,owner_id) REFERENCES local_investigations(id,owner_id)
    ) WITHOUT ROWID""")
    conn.execute("""CREATE TABLE investigation_snapshots (
        id TEXT PRIMARY KEY, investigation_id TEXT NOT NULL, owner_id TEXT NOT NULL,
        investigation_version INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('report','analysis')),
        request_id TEXT, event_id TEXT NOT NULL REFERENCES investigation_events(id),
        created_at TEXT NOT NULL, manifest TEXT NOT NULL CHECK(length(CAST(manifest AS BLOB))<=131072),
        FOREIGN KEY(investigation_id,owner_id) REFERENCES local_investigations(id,owner_id),
        UNIQUE(investigation_id,owner_id,request_id)
    ) WITHOUT ROWID""")
    conn.execute("""CREATE INDEX idx_investigation_snapshots_scope
                    ON investigation_snapshots(investigation_id, owner_id, kind, created_at DESC)""")


def _plan_statements():
    yield """CREATE UNIQUE INDEX idx_investigation_evidence_owner_id
                    ON investigation_evidence(investigation_id,owner_id,id,role)"""
    common = """
        investigation_id TEXT NOT NULL, owner_id TEXT NOT NULL, id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483647),
        content_revision INTEGER NOT NULL CHECK(content_revision BETWEEN 1 AND version),
        active INTEGER NOT NULL CHECK(active IN (0,1)),
        content TEXT NOT NULL CHECK(length(CAST(content AS BLOB))<=32768),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        actor TEXT NOT NULL REFERENCES users(id), review TEXT NOT NULL,
        review_note TEXT NOT NULL CHECK(length(review_note)<=1000),
        reviewed_at TEXT, reviewed_by TEXT REFERENCES users(id),
        reviewed_record_version INTEGER CHECK(reviewed_record_version BETWEEN 1 AND version)"""
    identity = """
        PRIMARY KEY(investigation_id,owner_id,id),
        FOREIGN KEY(investigation_id,owner_id) REFERENCES local_investigations(id,owner_id)"""
    yield f"""CREATE TABLE investigation_conclusions ({common}, {identity},
        CHECK(review IN ('unreviewed','accepted','rejected','needs_clarification'))
    ) WITHOUT ROWID"""
    yield f"""CREATE TABLE investigation_actions ({common},
        conclusion_id TEXT, conclusion_revision INTEGER,
        status TEXT NOT NULL DEFAULT 'Proposed' CHECK(status IN
            ('Proposed','Accepted for investigation','In progress','Completed','Deferred','Cancelled')),
        {identity},
        CHECK(review IN ('unreviewed','reviewed','needs_clarification')),
        CHECK((conclusion_id IS NULL AND conclusion_revision IS NULL)
            OR (conclusion_id IS NOT NULL AND conclusion_revision BETWEEN 1 AND 2147483647)),
        FOREIGN KEY(investigation_id,owner_id,conclusion_id)
            REFERENCES investigation_conclusions(investigation_id,owner_id,id)
    ) WITHOUT ROWID"""
    yield """CREATE TABLE investigation_conclusion_evidence (
        investigation_id TEXT NOT NULL, owner_id TEXT NOT NULL, conclusion_id TEXT NOT NULL,
        association_id TEXT NOT NULL, role TEXT NOT NULL,
        association_version INTEGER NOT NULL CHECK(association_version BETWEEN 1 AND 2147483647),
        PRIMARY KEY(investigation_id,owner_id,conclusion_id,association_id),
        FOREIGN KEY(investigation_id,owner_id,conclusion_id)
            REFERENCES investigation_conclusions(investigation_id,owner_id,id),
        FOREIGN KEY(investigation_id,owner_id,association_id,role)
            REFERENCES investigation_evidence(investigation_id,owner_id,id,role)
    ) WITHOUT ROWID"""
    yield """CREATE INDEX idx_investigation_conclusion_evidence_association
                    ON investigation_conclusion_evidence(investigation_id,owner_id,association_id)"""
    yield """CREATE INDEX idx_investigation_conclusions_active
                    ON investigation_conclusions(investigation_id,owner_id,created_at,id) WHERE active=1"""
    yield """CREATE INDEX idx_investigation_actions_active
                    ON investigation_actions(investigation_id,owner_id,created_at,id) WHERE active=1"""


def initialize_plan(conn):
    for statement in _plan_statements():
        conn.execute(statement)


def validate_plan_layout(conn):
    definitions = conn.execute("SELECT type,name,sql FROM sqlite_schema")
    actual = {' '.join(sql.split()) for kind, name, sql in definitions if (kind, name) in V4_OBJECTS}
    if actual != {' '.join(sql.split()) for sql in _plan_statements()}:
        raise RuntimeError("Local history has an unexpected investigation plan layout.")


def invalidate_conclusion_evidence(conn, owner, investigation_id, version, associations, now):
    """Invalidate each affected conclusion once for the evidence transaction."""
    if not associations:
        return
    changed = {item['id']: item['version'] for item in associations}
    affected = {}
    for conclusion_id, association_id, association_version in conn.execute("""
        SELECT c.id,l.association_id,l.association_version FROM investigation_conclusion_evidence l
        JOIN investigation_conclusions c ON (c.investigation_id,c.owner_id,c.id)=(l.investigation_id,l.owner_id,l.conclusion_id)
        WHERE l.investigation_id=? AND l.owner_id=? AND c.active=1
        ORDER BY c.id,l.association_id
    """, (investigation_id, owner)):
        if changed.get(association_id) == association_version:
            affected.setdefault(conclusion_id, []).append(association_id)
    for conclusion_id, association_ids in affected.items():
        resulting_version, = conn.execute("""UPDATE investigation_conclusions
            SET version=version+1, review='unreviewed', review_note='', reviewed_at=NULL,
                reviewed_by=NULL, reviewed_record_version=NULL, updated_at=?, actor=?
            WHERE investigation_id=? AND owner_id=? AND id=? RETURNING version""",
            (now, owner, investigation_id, owner, conclusion_id)).fetchone()
        append_investigation_event(conn, owner, investigation_id, version, 'conclusion_evidence_invalidated',
                                   {'id': conclusion_id, 'version': resulting_version, 'association_ids': association_ids})

V5_OBJECTS = {
    ('table', 'investigation_suggestion_analyses'), ('table', 'investigation_suggestions'),
    ('index', 'idx_investigation_suggestion_current'), ('index', 'idx_investigation_suggestion_history'),
}


def _suggestion_statements():
    yield """CREATE TABLE investigation_suggestion_analyses (
        investigation_id TEXT NOT NULL, owner_id TEXT NOT NULL, id TEXT NOT NULL,
        request_id TEXT NOT NULL, input_version INTEGER NOT NULL CHECK(input_version>=1),
        current_version INTEGER NOT NULL CHECK(current_version>=input_version),
        provider TEXT NOT NULL CHECK(provider='ollama'), model TEXT NOT NULL CHECK(length(model)<=180),
        selection TEXT NOT NULL CHECK(length(selection)<=180), created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN
            ('requested','completed','failed','cancelled','invalidated','superseded')),
        manifest TEXT NOT NULL CHECK(length(CAST(manifest AS BLOB))<=32768),
        PRIMARY KEY(investigation_id,owner_id,id), UNIQUE(investigation_id,owner_id,request_id),
        FOREIGN KEY(investigation_id,owner_id) REFERENCES local_investigations(id,owner_id)
    ) WITHOUT ROWID"""
    yield """CREATE UNIQUE INDEX idx_investigation_suggestion_current
        ON investigation_suggestion_analyses(investigation_id,owner_id) WHERE state IN ('requested','completed')"""
    yield """CREATE INDEX idx_investigation_suggestion_history
        ON investigation_suggestion_analyses(investigation_id,owner_id,created_at DESC,id DESC)"""
    yield """CREATE TABLE investigation_suggestions (
        investigation_id TEXT NOT NULL, owner_id TEXT NOT NULL, id TEXT NOT NULL, analysis_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 1 AND 6),
        version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483647),
        content TEXT NOT NULL CHECK(length(CAST(content AS BLOB))<=4096),
        review TEXT NOT NULL CHECK(review IN ('unreviewed','accepted','rejected','needs_clarification')),
        review_note TEXT NOT NULL CHECK(length(review_note)<=1000),
        reviewed_version INTEGER CHECK(reviewed_version BETWEEN 1 AND version),
        reviewed_at TEXT, reviewed_by TEXT REFERENCES users(id),
        actor TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        conclusion_id TEXT, action_id TEXT,
        CHECK(conclusion_id IS NULL OR action_id IS NULL),
        PRIMARY KEY(investigation_id,owner_id,id), UNIQUE(investigation_id,owner_id,analysis_id,ordinal),
        FOREIGN KEY(investigation_id,owner_id,analysis_id)
            REFERENCES investigation_suggestion_analyses(investigation_id,owner_id,id),
        FOREIGN KEY(investigation_id,owner_id,conclusion_id) REFERENCES investigation_conclusions(investigation_id,owner_id,id),
        FOREIGN KEY(investigation_id,owner_id,action_id) REFERENCES investigation_actions(investigation_id,owner_id,id)
    ) WITHOUT ROWID"""


def initialize_suggestions(conn):
    for statement in _suggestion_statements():
        conn.execute(statement)


def validate_suggestion_layout(conn):
    definitions = conn.execute("SELECT type,name,sql FROM sqlite_schema")
    actual = {' '.join(sql.split()) for kind, name, sql in definitions if (kind, name) in V5_OBJECTS}
    if actual != {' '.join(sql.split()) for sql in _suggestion_statements()}:
        raise RuntimeError("Local history has an unexpected investigation suggestion layout.")

V6_OBJECTS = {
    ('index', 'idx_investigation_snapshots_owner_id'), ('table', 'investigation_final_reports'),
    ('index', 'idx_investigation_final_reports_snapshot'),
}


def _report_statements():
    yield """CREATE UNIQUE INDEX idx_investigation_snapshots_owner_id
        ON investigation_snapshots(investigation_id,owner_id,id)"""
    yield """CREATE TABLE investigation_final_reports (
        investigation_id TEXT NOT NULL, owner_id TEXT NOT NULL, id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
        version INTEGER NOT NULL CHECK(version IN (1,2)), snapshot_id TEXT NOT NULL,
        schema_version INTEGER NOT NULL CHECK(schema_version=1),
        content TEXT NOT NULL CHECK(length(CAST(content AS BLOB))<=2097152),
        state TEXT NOT NULL CHECK(state IN ('generated','acknowledged','rejected')),
        generated_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        generated_by TEXT NOT NULL REFERENCES users(id), reviewed_by TEXT REFERENCES users(id),
        reviewed_at TEXT, reviewed_version INTEGER, checklist TEXT CHECK(length(checklist)<=2048),
        review_note TEXT CHECK(length(review_note)<=2000),
        CHECK((state='generated' AND version=1 AND reviewed_by IS NULL AND reviewed_at IS NULL AND
               reviewed_version IS NULL AND checklist IS NULL AND review_note IS NULL)
          OR (state IN ('acknowledged','rejected') AND version=2 AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND
               reviewed_version IS NOT NULL AND reviewed_version=1 AND checklist IS NOT NULL AND review_note IS NOT NULL)),
        PRIMARY KEY(investigation_id,owner_id,id), UNIQUE(investigation_id,owner_id,revision),
        FOREIGN KEY(investigation_id,owner_id) REFERENCES local_investigations(id,owner_id),
        FOREIGN KEY(investigation_id,owner_id,snapshot_id)
            REFERENCES investigation_snapshots(investigation_id,owner_id,id)
    ) WITHOUT ROWID"""
    yield """CREATE UNIQUE INDEX idx_investigation_final_reports_snapshot
        ON investigation_final_reports(investigation_id,owner_id,snapshot_id)"""


def initialize_final_reports(conn):
    for statement in _report_statements():
        conn.execute(statement)


def validate_final_report_layout(conn):
    definitions = conn.execute("SELECT type,name,sql FROM sqlite_schema")
    actual = {' '.join(sql.split()) for kind, name, sql in definitions if (kind, name) in V6_OBJECTS}
    if actual != {' '.join(sql.split()) for sql in _report_statements()}:
        raise RuntimeError("Local history has an unexpected final investigation report layout.")
