"""
backend/auth/models.py
-----------------------
Phase 7: Local Authentication & Role-Based Access Control (RBAC) data models.

Storage: SQLite tables `users` and `sessions` inside `data/tasks/tasks.db`.
All operations use parameterized SQL and thread locking.
"""

from __future__ import annotations

import sqlite3
import threading
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from pydantic import BaseModel, Field


# ---------------------------------------------------------------------------
# Enums & RBAC Permission Table
# ---------------------------------------------------------------------------


class UserRole(str, Enum):
    ADMIN = "admin"
    OPERATOR = "operator"
    VIEWER = "viewer"


class ClearanceLevel(str, Enum):
    L1 = "L1"
    L2 = "L2"
    L3 = "L3"


CLEARANCE_HIERARCHY: Dict[ClearanceLevel, int] = {
    ClearanceLevel.L1: 1,
    ClearanceLevel.L2: 2,
    ClearanceLevel.L3: 3,
}

DEFAULT_CLEARANCE_MAP: Dict[UserRole, ClearanceLevel] = {
    UserRole.VIEWER: ClearanceLevel.L1,
    UserRole.OPERATOR: ClearanceLevel.L2,
    UserRole.ADMIN: ClearanceLevel.L3,
}


def parse_clearance(val: Any) -> Optional[ClearanceLevel]:
    """Parse and normalize clearance input (e.g. 'L1', 'Level 1: Read-Only', 'viewer', 1)."""
    if val is None:
        return None
    if isinstance(val, ClearanceLevel):
        return val
    s = str(val).strip().upper()
    if s in ("L1", "LEVEL 1", "LEVEL 1: READ-ONLY", "VIEWER", "1"):
        return ClearanceLevel.L1
    if s in ("L2", "LEVEL 2", "LEVEL 2: OPERATIONS", "OPERATOR", "2"):
        return ClearanceLevel.L2
    if s in ("L3", "LEVEL 3", "LEVEL 3: FULL AIRGAP", "ADMIN", "3"):
        return ClearanceLevel.L3
    return None


def is_clearance_sufficient(user_clearance: Any, min_clearance: Any) -> bool:
    """Check if user's clearance meets or exceeds min_clearance."""
    parsed_user = parse_clearance(user_clearance)
    parsed_min = parse_clearance(min_clearance)
    if not parsed_user or not parsed_min:
        return False
    return CLEARANCE_HIERARCHY.get(parsed_user, 0) >= CLEARANCE_HIERARCHY.get(parsed_min, 999)


def resolve_user_clearance(user: Any) -> str:
    """
    Derive normalized clearance string ('viewer', 'operator', 'admin')
    from an authenticated server-side user or string role.
    Client-provided parameters can never elevate this value.
    """
    if not user:
        return "viewer"

    if isinstance(user, str):
        val = user.strip().lower()
        if val in ("admin", "l3"):
            return "admin"
        if val in ("operator", "l2"):
            return "operator"
        return "viewer"

    raw_role = getattr(user, "role", "viewer")
    role_val = raw_role.value if hasattr(raw_role, "value") else str(raw_role)
    role_str = role_val.strip().lower()

    raw_clearance = getattr(user, "clearance", None)
    if hasattr(raw_clearance, "value"):
        raw_clearance = raw_clearance.value

    clr_enum = parse_clearance(raw_clearance) if raw_clearance else None
    if clr_enum == ClearanceLevel.L3:
        clr_str = "admin"
    elif clr_enum == ClearanceLevel.L2:
        clr_str = "operator"
    elif clr_enum == ClearanceLevel.L1:
        clr_str = "viewer"
    else:
        clr_str = role_str

    hierarchy = {"viewer": 1, "operator": 2, "admin": 3}
    user_level = min(hierarchy.get(clr_str, 1), hierarchy.get(role_str, 1))
    return {1: "viewer", 2: "operator", 3: "admin"}.get(user_level, "viewer")



class Permission(str, Enum):
    VIEW_DATA = "view_data"                     # View documents, tasks, health, audit
    EXECUTE_READ_TOOLS = "execute_read_tools"   # document_search, file_list, file_read, calculator
    EXECUTE_WRITE_TOOLS = "execute_write_tools" # file_write
    APPROVE_TASKS = "approve_tasks"             # Approve high-risk tasks
    MANAGE_TASKS = "manage_tasks"               # Cancel, resume tasks
    MANAGE_USERS = "manage_users"               # Create, modify users
    MANAGE_CONFIG = "manage_config"             # Configuration changes, tool enable/disable
    VIEW_SECURITY = "view_security"             # Security diagnostics & audit logs


# Explicit Role-to-Permissions Mapping (Single Source of Truth)
ROLE_PERMISSIONS: Dict[UserRole, Set[Permission]] = {
    UserRole.VIEWER: {
        Permission.VIEW_DATA,
    },
    UserRole.OPERATOR: {
        Permission.VIEW_DATA,
        Permission.EXECUTE_READ_TOOLS,
        Permission.EXECUTE_WRITE_TOOLS,
        Permission.APPROVE_TASKS,
        Permission.MANAGE_TASKS,
        Permission.VIEW_SECURITY,
    },
    UserRole.ADMIN: {
        Permission.VIEW_DATA,
        Permission.EXECUTE_READ_TOOLS,
        Permission.EXECUTE_WRITE_TOOLS,
        Permission.APPROVE_TASKS,
        Permission.MANAGE_TASKS,
        Permission.MANAGE_USERS,
        Permission.MANAGE_CONFIG,
        Permission.VIEW_SECURITY,
    },
}

# Role hierarchy for min_role checks
ROLE_HIERARCHY: Dict[UserRole, int] = {
    UserRole.VIEWER: 1,
    UserRole.OPERATOR: 2,
    UserRole.ADMIN: 3,
}


def has_permission(role: str, permission: Permission) -> bool:
    """Check if a role has an explicit permission."""
    try:
        user_role = UserRole(role)
        return permission in ROLE_PERMISSIONS.get(user_role, set())
    except (ValueError, KeyError):
        return False


def is_role_sufficient(user_role: str, min_role: UserRole) -> bool:
    """Check if a user role meets or exceeds a minimum role."""
    try:
        current_level = ROLE_HIERARCHY.get(UserRole(user_role), 0)
        required_level = ROLE_HIERARCHY.get(min_role, 999)
        return current_level >= required_level
    except (ValueError, KeyError):
        return False


def check_authorization(
    user_role: Optional[str],
    user_clearance: Optional[str] = None,
    required_permission: Optional[Permission] = None,
    min_role: Optional[UserRole] = None,
    min_clearance: Optional[ClearanceLevel] = None,
) -> tuple[bool, str]:
    """
    Centralized server-side authorization check.
    Returns (authorized: bool, reason: str).
    Fails closed if role is missing or invalid.
    """
    if not user_role:
        return False, "Access denied: missing user role identity"

    try:
        role_enum = UserRole(user_role)
    except (ValueError, KeyError):
        return False, f"Access denied: unknown role '{user_role}'"

    effective_clearance = parse_clearance(user_clearance) or DEFAULT_CLEARANCE_MAP.get(role_enum, ClearanceLevel.L1)

    if min_role and not is_role_sufficient(user_role, min_role):
        return False, f"Forbidden: '{min_role.value}' role or higher required"

    if min_clearance and not is_clearance_sufficient(effective_clearance, min_clearance):
        return False, f"Forbidden: '{min_clearance.value}' clearance or higher required"

    if required_permission and not has_permission(user_role, required_permission):
        return False, f"Forbidden: permission '{required_permission.value}' required"

    return True, ""


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------

class User(BaseModel):
    id: str
    username: str
    password_hash: str
    role: str = UserRole.VIEWER.value
    clearance: Optional[str] = None
    is_active: bool = True
    must_change_password: bool = False
    created_at: str
    last_login_at: Optional[str] = None

    def model_post_init(self, __context: Any) -> None:
        if self.clearance is None:
            try:
                role_enum = UserRole(self.role)
                self.clearance = DEFAULT_CLEARANCE_MAP.get(role_enum, ClearanceLevel.L1).value
            except Exception:
                self.clearance = ClearanceLevel.L1.value


class UserPublic(BaseModel):
    id: str
    username: str
    role: str
    clearance: Optional[str] = None
    is_active: bool
    must_change_password: bool
    created_at: str
    last_login_at: Optional[str] = None

    def model_post_init(self, __context: Any) -> None:
        if self.clearance is None:
            try:
                role_enum = UserRole(self.role)
                self.clearance = DEFAULT_CLEARANCE_MAP.get(role_enum, ClearanceLevel.L1).value
            except Exception:
                self.clearance = ClearanceLevel.L1.value


class SessionData(BaseModel):
    token_hash: str
    user_id: str
    created_at: str
    last_seen_at: str
    expires_at: str
    revoked_at: Optional[str] = None


# ---------------------------------------------------------------------------
# SQLite Table Definitions & Store
# ---------------------------------------------------------------------------

_CREATE_USERS_TABLE = """
CREATE TABLE IF NOT EXISTS users (
    id                   TEXT PRIMARY KEY,
    username             TEXT UNIQUE NOT NULL,
    password_hash        TEXT NOT NULL,
    role                 TEXT NOT NULL DEFAULT 'viewer',
    clearance            TEXT NOT NULL DEFAULT 'L1',
    is_active            INTEGER NOT NULL DEFAULT 1,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    created_at           TEXT NOT NULL,
    last_login_at        TEXT
);
"""

_CREATE_SESSIONS_TABLE = """
CREATE TABLE IF NOT EXISTS sessions (
    token_hash           TEXT PRIMARY KEY,
    user_id              TEXT NOT NULL,
    created_at           TEXT NOT NULL,
    last_seen_at         TEXT NOT NULL,
    expires_at           TEXT NOT NULL,
    revoked_at           TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
"""

_CREATE_FAILED_LOGINS_TABLE = """
CREATE TABLE IF NOT EXISTS failed_logins (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    username             TEXT NOT NULL,
    ip_address           TEXT,
    timestamp            TEXT NOT NULL
);
"""


class AuthStore:
    """SQLite data access for users and sessions."""

    def __init__(self, db_path: Path, lock: Optional[threading.Lock] = None, *, initialize=True) -> None:
        self._db_path = db_path
        self._lock = lock or threading.Lock()
        self._require_existing = not initialize
        if initialize:
            self._init_db()

    @staticmethod
    def initialize_schema(conn: sqlite3.Connection) -> None:
        conn.execute(_CREATE_USERS_TABLE)
        conn.execute(_CREATE_SESSIONS_TABLE)
        conn.execute(_CREATE_FAILED_LOGINS_TABLE)

    def _init_db(self) -> None:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            conn = sqlite3.connect(str(self._db_path))
            try:
                conn.execute("PRAGMA journal_mode=WAL")
                conn.execute("PRAGMA foreign_keys=ON")
                self.initialize_schema(conn)
                cursor = conn.execute("PRAGMA table_info(users)")
                columns = {row[1] for row in cursor.fetchall()}
                if "clearance" not in columns:
                    try:
                        conn.execute("ALTER TABLE users ADD COLUMN clearance TEXT NOT NULL DEFAULT 'L1'")
                    except sqlite3.OperationalError as exc:
                        if "duplicate column" not in str(exc).lower():
                            raise
                conn.commit()
            finally:
                conn.close()

    def _connect(self) -> sqlite3.Connection:
        target = self._db_path.resolve().as_uri() + "?mode=rw" if self._require_existing else str(self._db_path)
        conn = sqlite3.connect(target, uri=self._require_existing)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    # ------------------------------------------------------------------
    # Users
    # ------------------------------------------------------------------

    def create_user(self, user: User) -> None:
        with self._lock:
            conn = self._connect()
            try:
                self.insert_user(conn, user)
                conn.commit()
            finally:
                conn.close()

    @staticmethod
    def insert_user(conn: sqlite3.Connection, user: User) -> None:
        clearance = user.clearance or DEFAULT_CLEARANCE_MAP.get(UserRole(user.role), ClearanceLevel.L1).value
        conn.execute(
            """INSERT INTO users
               (id, username, password_hash, role, clearance, is_active, must_change_password, created_at, last_login_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (user.id, user.username, user.password_hash, user.role, clearance, int(user.is_active),
             int(user.must_change_password), user.created_at, user.last_login_at),
        )

    def get_user_by_username(self, username: str) -> Optional[User]:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT * FROM users WHERE username = ?", (username,)
                ).fetchone()
                if not row:
                    return None
                role_val = row["role"]
                row_keys = row.keys() if hasattr(row, "keys") else []
                clearance = row["clearance"] if "clearance" in row_keys else DEFAULT_CLEARANCE_MAP.get(UserRole(role_val), ClearanceLevel.L1).value
                return User(
                    id=row["id"],
                    username=row["username"],
                    password_hash=row["password_hash"],
                    role=role_val,
                    clearance=clearance,
                    is_active=bool(row["is_active"]),
                    must_change_password=bool(row["must_change_password"]),
                    created_at=row["created_at"],
                    last_login_at=row["last_login_at"],
                )
            finally:
                conn.close()

    def get_user_by_id(self, user_id: str) -> Optional[User]:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT * FROM users WHERE id = ?", (user_id,)
                ).fetchone()
                if not row:
                    return None
                role_val = row["role"]
                row_keys = row.keys() if hasattr(row, "keys") else []
                clearance = row["clearance"] if "clearance" in row_keys else DEFAULT_CLEARANCE_MAP.get(UserRole(role_val), ClearanceLevel.L1).value
                return User(
                    id=row["id"],
                    username=row["username"],
                    password_hash=row["password_hash"],
                    role=role_val,
                    clearance=clearance,
                    is_active=bool(row["is_active"]),
                    must_change_password=bool(row["must_change_password"]),
                    created_at=row["created_at"],
                    last_login_at=row["last_login_at"],
                )
            finally:
                conn.close()

    def list_users(self) -> List[UserPublic]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute("SELECT * FROM users ORDER BY created_at ASC").fetchall()
                result = []
                for r in rows:
                    role_val = r["role"]
                    r_keys = r.keys() if hasattr(r, "keys") else []
                    clearance = r["clearance"] if "clearance" in r_keys else DEFAULT_CLEARANCE_MAP.get(UserRole(role_val), ClearanceLevel.L1).value
                    result.append(
                        UserPublic(
                            id=r["id"],
                            username=r["username"],
                            role=role_val,
                            clearance=clearance,
                            is_active=bool(r["is_active"]),
                            must_change_password=bool(r["must_change_password"]),
                            created_at=r["created_at"],
                            last_login_at=r["last_login_at"],
                        )
                    )
                return result
            finally:
                conn.close()

    def count_users(self) -> int:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute("SELECT COUNT(*) as cnt FROM users").fetchone()
                return int(row["cnt"]) if row else 0
            finally:
                conn.close()

    def update_user(
        self,
        user_id: str,
        role: Optional[str] = None,
        clearance: Optional[str] = None,
        is_active: Optional[bool] = None,
        password_hash: Optional[str] = None,
        must_change_password: Optional[bool] = None,
        last_login_at: Optional[str] = None,
        *,
        expected_password_hash: Optional[str] = None,
    ) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                fields = []
                values = []
                if role is not None:
                    fields.append("role = ?")
                    values.append(role)
                    if clearance is None:
                        try:
                            fields.append("clearance = ?")
                            values.append(DEFAULT_CLEARANCE_MAP.get(UserRole(role), ClearanceLevel.L1).value)
                        except Exception:
                            pass
                if clearance is not None:
                    fields.append("clearance = ?")
                    values.append(clearance)
                if is_active is not None:
                    fields.append("is_active = ?")
                    values.append(1 if is_active else 0)
                if password_hash is not None:
                    fields.append("password_hash = ?")
                    values.append(password_hash)
                if must_change_password is not None:
                    fields.append("must_change_password = ?")
                    values.append(1 if must_change_password else 0)
                if last_login_at is not None:
                    fields.append("last_login_at = ?")
                    values.append(last_login_at)

                if not fields:
                    return False

                values.append(user_id)
                condition = "id = ?"
                if expected_password_hash is not None:
                    condition += " AND password_hash = ? AND is_active = 1"
                    values.append(expected_password_hash)
                cur = conn.execute(
                    f"UPDATE users SET {', '.join(fields)} WHERE {condition}", values
                )
                if cur.rowcount and password_hash is not None:
                    # Reuse the revocation operation without opening a second transaction.
                    self._delete_user_sessions(conn, user_id)
                conn.commit()
                return cur.rowcount > 0
            finally:
                conn.close()

    # ------------------------------------------------------------------
    # Sessions
    # ------------------------------------------------------------------

    def save_session(self, session: SessionData, *, expected_password_hash: Optional[str] = None) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                if expected_password_hash is not None:
                    # Take the SQLite write lock and check the exact credentials
                    # verified by login before inserting the session in this transaction.
                    cur = conn.execute(
                        """UPDATE users SET last_login_at = ?
                           WHERE id = ? AND password_hash = ? AND is_active = 1""",
                        (session.created_at, session.user_id, expected_password_hash),
                    )
                    if not cur.rowcount:
                        return False
                conn.execute(
                    """INSERT OR REPLACE INTO sessions
                       (token_hash, user_id, created_at, last_seen_at, expires_at, revoked_at)
                       VALUES (?, ?, ?, ?, ?, ?)""",
                    (
                        session.token_hash,
                        session.user_id,
                        session.created_at,
                        session.last_seen_at,
                        session.expires_at,
                        session.revoked_at,
                    ),
                )
                conn.commit()
                return True
            finally:
                conn.close()

    def get_session(self, token_hash: str) -> Optional[SessionData]:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT * FROM sessions WHERE token_hash = ? AND revoked_at IS NULL",
                    (token_hash,),
                ).fetchone()
                if not row:
                    return None
                return SessionData(
                    token_hash=row["token_hash"],
                    user_id=row["user_id"],
                    created_at=row["created_at"],
                    last_seen_at=row["last_seen_at"],
                    expires_at=row["expires_at"],
                    revoked_at=row["revoked_at"],
                )
            finally:
                conn.close()

    def touch_session(self, token_hash: str, last_seen_at: str, expires_at: str) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    """UPDATE sessions SET last_seen_at = ?, expires_at = ?
                       WHERE token_hash = ? AND revoked_at IS NULL""",
                    (last_seen_at, expires_at, token_hash),
                )
                conn.commit()
                return cur.rowcount > 0
            finally:
                conn.close()

    def delete_session(self, token_hash: str) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    "DELETE FROM sessions WHERE token_hash = ?", (token_hash,)
                )
                conn.commit()
                return cur.rowcount > 0
            finally:
                conn.close()

    def revoke_all_user_sessions(self, user_id: str) -> int:
        with self._lock:
            conn = self._connect()
            try:
                count = self._delete_user_sessions(conn, user_id)
                conn.commit()
                return count
            finally:
                conn.close()

    @staticmethod
    def _delete_user_sessions(conn: sqlite3.Connection, user_id: str) -> int:
        return conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,)).rowcount

    def delete_expired_sessions(self, now_iso: str) -> int:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    "DELETE FROM sessions WHERE expires_at < ?", (now_iso,)
                )
                conn.commit()
                return cur.rowcount
            finally:
                conn.close()

    # ------------------------------------------------------------------
    # Failed Logins & Lockout
    # ------------------------------------------------------------------

    def record_failed_login(self, username: str, ip_address: Optional[str] = None) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    "INSERT INTO failed_logins (username, ip_address, timestamp) VALUES (?, ?, ?)",
                    (username, ip_address, now_iso),
                )
                conn.commit()
            finally:
                conn.close()

    def get_failed_login_count(self, username: str, window_start_iso: str) -> int:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT COUNT(*) as cnt FROM failed_logins WHERE username = ? AND timestamp >= ?",
                    (username, window_start_iso),
                ).fetchone()
                return int(row["cnt"]) if row else 0
            finally:
                conn.close()

    def clear_failed_logins(self, username: str) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    "DELETE FROM failed_logins WHERE username = ?", (username,)
                )
                conn.commit()
            finally:
                conn.close()
