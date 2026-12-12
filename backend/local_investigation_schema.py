"""Additive v3 layout for the durable local history database."""

V3_OBJECTS = {
    ('index', 'idx_investigation_identity_owner'), ('table', 'investigation_evidence'),
    ('index', 'idx_investigation_evidence_active'), ('table', 'investigation_events'),
    ('table', 'investigation_snapshots'), ('index', 'idx_investigation_snapshots_scope'),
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

