"""
backend/main.py
---------------
FastAPI application factory and entry point — Phase 5.

Startup:
  - Runtime directories created (including data/uploads/images/ for Phase 5)
  - Logging configured
  - ModelRouter instantiated
  - ConversationMemory initialised
  - EmbeddingService created (Ollama nomic-embed-text)
  - VectorStore initialised (ChromaDB persistent local)
  - Retriever initialised
  - DocumentService wired together
  - ToolRegistry instantiated with 10 local tools
  - AgentEngine initialised and wired to DocumentService + ToolRegistry
  - All resources stored on app.state

Shutdown:
  - HTTP clients cleanly closed
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager, AsyncExitStack
from pathlib import Path

import yaml
from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.middleware.cors import CORSMiddleware

from backend.config import settings
from backend.utils.config_validation import ConfigValidator
from backend.utils.logging import request_id_ctx, setup_logging
from backend.models.router import ModelRouter
from backend.agent.memory import ConversationMemory, LOCAL_PLAN_LIMIT
from backend.agent.engine import AgentEngine
from backend.security.provenance_keystore import KeyStoreError, startup_provenance_keys
from backend.rag.embeddings import EmbeddingService
from backend.rag.store import VectorStore
from backend.rag.retriever import Retriever
from backend.rag.service import DocumentService
from backend.schemas.chat import HealthResponse

# Routers
from backend.api.chat import router as chat_router
from backend.api.models import router as models_router
from backend.api.documents import router as documents_router
from backend.api.tools import router as tools_router
from backend.api.tasks import router as tasks_router
from backend.api.hardware import router as hardware_router
from backend.api.artifacts import router as artifacts_router
from backend.api.demo import router as demo_router
from backend.auth.routes import router as auth_router
from backend.audit.routes import router as audit_router
from backend.health.routes import router as health_router
from backend.security.routes import router as security_router
from backend.api.knowledge_graph import router as knowledge_graph_router


# Tool imports
from backend.tools.registry import ToolRegistry, ToolDefinition
from backend.tools.calculator import CalculatorInput, execute_calculator
from backend.tools.unit_conversion import register_unit_conversion
from backend.tools.document_search import DocumentSearchInput, create_document_search
from backend.tools.file_list import FileListInput, create_file_list
from backend.tools.file_read import FileReadInput, create_file_read
from backend.tools.file_write import FileWriteInput, create_file_write
from backend.tools.xlsx_report import XlsxReportInput, create_xlsx_report
from backend.tools.artifact_verifier import ArtifactVerifierInput, create_artifact_verifier
from backend.tools.code_execution import CodeExecutionInput, create_code_execution
from backend.tools.docx_create import DocxCreateInput, create_docx_create
from backend.tools.knowledge_graph import KnowledgeGraphQueryInput, create_knowledge_graph_query
from backend.tools.hardware_status import HardwareStatusInput, create_hardware_status
from backend.tools.model_scan import ModelScanInput, create_model_scan
from backend.tools.security_diagnostics import SecurityDiagnosticsInput, create_security_diagnostics
from backend.graph.store import KnowledgeGraphStore
from backend.graph.service import KnowledgeGraphService


# Phase 6 & 7 imports
from backend.agent.task_store import TaskStore
from backend.agent.task import TaskManager
from backend.agent.planner import AgentPlanner
from backend.agent.plan_validator import PlanValidator
from backend.agent.approval import ApprovalManager
from backend.auth.models import AuthStore
from backend.auth.security import BruteForceProtector, SessionManager, initialize_admin_user_if_empty
from backend.audit.logger import AuditLogger

# ---------------------------------------------------------------------------
# Logging — configure before anything else logs
# ---------------------------------------------------------------------------
setup_logging(
    log_level=settings.get_log_level(),
    log_dir=None if settings.is_local_dev else settings.log_dir,
    app_env=settings.app_env,
)

logger = logging.getLogger(__name__)


class _UnavailableVectorStore:
    """Fail closed for every index operation in the explicit local chat profile."""
    backend_status = 'unavailable'

    def count(self):
        # No document index is mounted; retrieval and ingestion remain denied.
        return 0

    def __getattr__(self, name):
        raise RuntimeError('Document index unavailable in local chat-only profile')


class _UnavailableEmbeddingService:
    async def aclose(self):
        pass

    def __getattr__(self, name):
        raise RuntimeError('Document embeddings unavailable in local chat-only profile')


def _initialize_vector_store(cfg):
    if getattr(cfg, 'local_chat_only', False):
        return _UnavailableVectorStore()
    return VectorStore(persist_dir=cfg.chroma_persist_dir)


# ---------------------------------------------------------------------------
# Tool configuration loader
# ---------------------------------------------------------------------------

def _load_tools_config(cfg: Optional[Settings] = None) -> dict:
    """Load config/tools.yaml, returning {} on error."""
    active_cfg = cfg or settings
    path = active_cfg.config_dir / "tools.yaml"
    try:
        with open(path, encoding="utf-8") as f:
            data = yaml.safe_load(f) or {}
            return data.get("tools", {})
    except FileNotFoundError:
        logger.warning("tools.yaml not found at %s — all tools enabled by default", path)
        return {}
    except Exception as exc:
        logger.error("Failed to load tools.yaml: %s", exc)
        return {}


# ---------------------------------------------------------------------------
# Tool registration
# ---------------------------------------------------------------------------

def _register_tools(
    registry: ToolRegistry,
    retriever: Retriever,
    tools_config: dict = None,
    graph_service: Optional[KnowledgeGraphService] = None,
    cfg: Optional[Settings] = None,
    model_router: Optional[Any] = None,
    auth_store: Optional[Any] = None,
) -> None:
    """Register all Phase 4 & Knowledge Graph tools with the registry."""
    tools_cfg = tools_config or {}
    active_cfg = cfg or settings
    sandbox_dir = active_cfg.sandbox_dir

    _VALID_RISK_LEVELS = {"low", "medium", "high"}

    def _get_tool_cfg(name: str) -> dict:
        if not isinstance(tools_cfg, dict):
            return {}
        entry = tools_cfg.get(name)
        return entry if isinstance(entry, dict) else {}

    def _is_enabled(name: str) -> bool:
        entry = _get_tool_cfg(name)
        val = entry.get("enabled")
        return val if isinstance(val, bool) else True

    def _get_risk_level(name: str, default: str) -> str:
        entry = _get_tool_cfg(name)
        cfg_val = entry.get("risk_level")
        if isinstance(cfg_val, str) and cfg_val.strip().lower() in _VALID_RISK_LEVELS:
            return cfg_val.strip().lower()
        return default

    def _get_requires_approval(name: str, default: bool, read_only: bool = True) -> bool:
        entry = _get_tool_cfg(name)
        cfg_val = entry.get("requires_approval")
        if isinstance(cfg_val, bool):
            # Mandatory security control: mutating tools with default=True (e.g. file_write, docx_create, xlsx_report)
            # cannot have approval disabled via configuration. Enforce requires_approval=True and log a warning.
            if not read_only and default and not cfg_val:
                logger.warning(
                    "Security policy violation: configuration attempted to disable mandatory approval for mutating tool '%s'. Enforcing requires_approval=True.",
                    name,
                )
                return True
            return cfg_val
        # Fail-closed safe default: never let missing or invalid config disable approval on mutating tools
        return default

    # 1. document_search
    registry.register(ToolDefinition(
        name="document_search",
        description=(
            "Search the local document knowledge base for relevant passages. "
            "Use this when the user asks about information in uploaded documents. "
            "Returns semantically similar text chunks with filenames, scores, and page numbers."
        ),
        input_schema=DocumentSearchInput,
        execute_fn=create_document_search(retriever),
        category="Information Retrieval",
        read_only=True,
        risk_level=_get_risk_level("document_search", "low"),
        requires_approval=_get_requires_approval("document_search", False, read_only=True),
        enabled=_is_enabled("document_search"),
    ))

    # 2. file_list
    registry.register(ToolDefinition(
        name="file_list",
        description=(
            "List files available in the local workspace (data/uploads/ directory). "
            "Use this when the user asks what files are available, or you need to discover filenames. "
            "Returns filenames, sizes, and extensions."
        ),
        input_schema=FileListInput,
        execute_fn=create_file_list(active_cfg.upload_dir),
        category="File Operations",
        read_only=True,
        risk_level=_get_risk_level("file_list", "low"),
        requires_approval=_get_requires_approval("file_list", False, read_only=True),
        enabled=_is_enabled("file_list"),
    ))

    # 3. file_read
    registry.register(ToolDefinition(
        name="file_read",
        description=(
            "Read the text content of a file from the local workspace (data/uploads/ directory). "
            "Use this when the user asks to read, view, or inspect a specific file. "
            "Only supports text-based files (.txt, .md, .csv, .json, .yaml, etc.). "
            "For PDF/DOCX analysis, use document_search instead."
        ),
        input_schema=FileReadInput,
        execute_fn=create_file_read(active_cfg.upload_dir),
        category="File Operations",
        read_only=True,
        risk_level=_get_risk_level("file_read", "medium"),
        requires_approval=_get_requires_approval("file_read", False, read_only=True),
        enabled=_is_enabled("file_read"),
    ))

    # 4. calculator
    registry.register(ToolDefinition(
        name="calculator",
        description=(
            "Evaluate arithmetic expressions safely. "
            "Use this for any mathematical calculations the user requests. "
            "Supports: +, -, *, /, //, %, ** (exponentiation), and parentheses. "
            "Input is a string expression like '125 * 840 * 1.18'."
        ),
        input_schema=CalculatorInput,
        execute_fn=execute_calculator,
        category="Computation",
        read_only=True,
        risk_level=_get_risk_level("calculator", "low"),
        requires_approval=_get_requires_approval("calculator", False, read_only=True),
        enabled=_is_enabled("calculator"),
    ))

    # Deterministic offline engineering unit conversion.
    register_unit_conversion(
        registry, enabled=_is_enabled('unit_conversion'),
        risk_level=_get_risk_level('unit_conversion', 'low'),
        requires_approval=_get_requires_approval('unit_conversion', False, read_only=True),
    )

    # 5. file_write
    registry.register(ToolDefinition(
        name="file_write",
        description=(
            "Create a new text file in the sandbox directory (data/sandbox/). "
            "Use this when the user asks to save, export, or write results to a file. "
            "Cannot overwrite existing files. Cannot write outside data/sandbox/."
        ),
        input_schema=FileWriteInput,
        execute_fn=create_file_write(sandbox_dir),
        category="File Operations",
        read_only=False,
        requires_confirmation=True,
        risk_level=_get_risk_level("file_write", "high"),
        requires_approval=_get_requires_approval("file_write", True, read_only=False),
        enabled=_is_enabled("file_write"),
    ))

    # 6. xlsx_report
    registry.register(ToolDefinition(
        name="xlsx_report",
        description=(
            "Generate a formatted, styled Excel compliance or diligence report (.xlsx) in data/sandbox/. "
            "Use this when generating industrial diligence, compliance tables, or multi-column data reports. "
            "Includes title block, styled headers, and automated compliance status highlighting."
        ),
        input_schema=XlsxReportInput,
        execute_fn=create_xlsx_report(sandbox_dir),
        category="File Operations",
        read_only=False,
        requires_confirmation=True,
        risk_level=_get_risk_level("xlsx_report", "high"),
        requires_approval=_get_requires_approval("xlsx_report", True, read_only=False),
        enabled=_is_enabled("xlsx_report"),
    ))

    # 7. docx_create
    registry.register(ToolDefinition(
        name="docx_create",
        description=(
            "Generate a real Microsoft Word document (.docx) in data/sandbox/. "
            "Supports document title, structured paragraphs, sections, and tables. "
            "Creates genuine OOXML format and computes cryptographic SHA-256 hash."
        ),
        input_schema=DocxCreateInput,
        execute_fn=create_docx_create(sandbox_dir),
        category="File Operations",
        read_only=False,
        requires_confirmation=True,
        risk_level=_get_risk_level("docx_create", "high"),
        requires_approval=_get_requires_approval("docx_create", True, read_only=False),
        enabled=_is_enabled("docx_create"),
    ))

    # 8. code_execution
    registry.register(ToolDefinition(
        name="code_execution",
        description=(
            "Code execution is disabled until isolation is independently verified."
        ),
        input_schema=CodeExecutionInput,
        execute_fn=create_code_execution(sandbox_dir, cfg=active_cfg),
        category="Computation",
        read_only=False,
        risk_level=_get_risk_level("code_execution", "medium"),
        requires_approval=_get_requires_approval("code_execution", False, read_only=False),
        enabled=_is_enabled("code_execution"),
    ))

    # 9. artifact_verifier
    registry.register(ToolDefinition(
        name="artifact_verifier",
        description=(
            "Inspect and verify a generated artifact (.docx, .xlsx, .csv, .md) on disk. "
            "Re-reads row/paragraph counts, verifies column presence, and computes cryptographic SHA-256 hash. "
            "Use this as a mandatory verification step after generating reports or files."
        ),
        input_schema=ArtifactVerifierInput,
        execute_fn=create_artifact_verifier(sandbox_dir),
        category="Verification",
        read_only=True,
        risk_level=_get_risk_level("artifact_verifier", "low"),
        requires_approval=_get_requires_approval("artifact_verifier", False, read_only=True),
        enabled=_is_enabled("artifact_verifier"),
    ))

    # 10. knowledge_graph_query
    if graph_service:
        kg_execute_fn = create_knowledge_graph_query(graph_service)
        kg_enabled = _is_enabled("knowledge_graph_query")
    else:
        async def _unavailable_kg_query(args: Any = None, **kwargs: Any) -> Dict[str, Any]:
            return {
                "success": False,
                "found": False,
                "error": "Knowledge Graph service is unavailable.",
                "message": "Knowledge Graph service is not initialized or unavailable.",
                "relationships": [],
            }
        kg_execute_fn = _unavailable_kg_query
        kg_enabled = False

    registry.register(ToolDefinition(
        name="knowledge_graph_query",
        description=(
            "Query the sovereign Knowledge Graph for connected entities, equipment topology, "
            "unit locations, subsystems, or maintenance findings. "
            "Use this ONLY when the user asks about equipment relationships, asset topology, "
            "connected components, or failure mode traces. "
            "Returns strictly grounded markdown with provenance citations."
        ),
        input_schema=KnowledgeGraphQueryInput,
        execute_fn=kg_execute_fn,
        category="Information Retrieval",
        read_only=True,
        risk_level=_get_risk_level("knowledge_graph_query", "low"),
        requires_approval=_get_requires_approval("knowledge_graph_query", False, read_only=True),
        enabled=kg_enabled,
    ))

    # 11. hardware_status
    registry.register(ToolDefinition(
        name="hardware_status",
        description=(
            "Query live host hardware status and GPU telemetry. "
            "Returns CPU percent, core counts, RAM usage, and GPU VRAM usage and temperature. "
            "Use this when the user asks about current system hardware, resources, CPU, RAM, or GPU telemetry."
        ),
        input_schema=HardwareStatusInput,
        execute_fn=create_hardware_status(model_router),
        category="System",
        read_only=True,
        risk_level=_get_risk_level("hardware_status", "low"),
        requires_approval=_get_requires_approval("hardware_status", False, read_only=True),
        enabled=_is_enabled("hardware_status"),
    ))

    # 12. model_scan
    registry.register(ToolDefinition(
        name="model_scan",
        description=(
            "Scan and report installed local AI models from host Ollama. "
            "Returns discovered models, parameter sizes, quantization, formats, families, and capabilities. "
            "Use this when the user asks to scan, discover, or list installed AI models or their capabilities."
        ),
        input_schema=ModelScanInput,
        execute_fn=create_model_scan(model_router, active_cfg.ollama_base_url),
        category="System",
        read_only=True,
        risk_level=_get_risk_level("model_scan", "low"),
        requires_approval=_get_requires_approval("model_scan", False, read_only=True),
        enabled=_is_enabled("model_scan"),
    ))

    # 13. security_diagnostics
    registry.register(ToolDefinition(
        name="security_diagnostics",
        description=(
            "Run local security diagnostics and posture checks. "
            "Evaluates authentication mode, air-gap egress boundaries, sandbox isolation, and database hardening. "
            "Requires VIEW_SECURITY authorization. Use when the user asks for security diagnostics or posture status."
        ),
        input_schema=SecurityDiagnosticsInput,
        execute_fn=create_security_diagnostics(active_cfg, auth_store),
        category="Security",
        read_only=True,
        risk_level=_get_risk_level("security_diagnostics", "low"),
        requires_approval=_get_requires_approval("security_diagnostics", False, read_only=True),
        enabled=_is_enabled("security_diagnostics"),
    ))

    logger.info("Registered %d tools (%d enabled)",
                len(registry.list_tools()), len(registry.list_enabled_tools()))



# ---------------------------------------------------------------------------
# Lifespan
# ---------------------------------------------------------------------------

async def _close_owned(resource, label):
    try:
        await resource.aclose()
    except Exception:
        # Do not expose provider errors, credentials, or paths in cleanup logs.
        logger.error('Application resource cleanup failed: %s', label)


def _clear_readiness(app):
    app.state.startup_complete = False
    app.state.model_observation = None
    app.state.inference_observation = None
    app.state.vision_observation = None
    app.state.model_observation_generation = getattr(app.state, 'model_observation_generation', 0) + 1
    app.state.inference_check_in_progress = None
    app.state.inference_check_capability = None
    app.state.inference_check_token = None
    app.state.model_check_in_progress = False
    app.state.model_check_token = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Own resources immediately after acquisition, including before startup yields.
    _clear_readiness(app)
    app.state.document_recovery_worker = None
    async with AsyncExitStack() as stack:
        try:
            if getattr(app.state.settings, "is_local_dev", False):
                await _start_local_chat(app, stack)
                yield
                return
            async with _lifespan_body(app, stack):
                yield
        finally:
            _clear_readiness(app)
    from backend.multimodal.document_source_recovery import acknowledge_recovery_worker_shutdown

    acknowledge_recovery_worker_shutdown(app, app.state.source_recovery_registration)


async def _start_local_chat(app: FastAPI, stack: AsyncExitStack) -> None:
    from asyncio import Lock
    from secrets import token_bytes, token_hex
    from tempfile import TemporaryDirectory

    from backend.agent.conversation_registry import ConversationRegistry
    from backend.api.local_chat import LocalChatRuns
    from backend.auth.request_context import effective_owner
    from backend.health.routes import refresh_local_inventory
    from backend.local_dev import announce_viewer, new_viewer, runtime_settings, validate_profile
    from backend.local_history import LocalHistoryStore, LocalRetention, exclusive_history
    from backend.local_investigations import InvestigationStore
    from backend.local_investigation_suggestions import SuggestionStore
    from backend.multimodal.local_images import LocalImages
    from backend.rag.local_knowledge import LocalKnowledge
    from backend.security.provenance_keystore import ProvenanceKeyRing
    from backend.tools.local_drafts import DRAFT_TOOL, DraftRequest, LocalDraft, LocalDrafts, assemble_draft

    requested = app.state.settings
    validate_profile(requested)
    if getattr(app.state, "source_supervisor_admission", None) is not None:
        raise RuntimeError("Supervised deployment cannot start the local_dev profile.")
    root = Path(stack.enter_context(TemporaryDirectory(prefix="sovereign-local-dev-")))
    retention = LocalRetention(requested)
    app.state.local_retention = retention
    viewer, password = new_viewer()
    app.state.local_investigations = None
    if retention.mode == "durable":
        retention.ensure_root()
        stack.enter_context(exclusive_history(retention.root))
        history = LocalHistoryStore(retention, viewer)
        SuggestionStore(history.path).recover_interrupted_at_startup(history.owner)
        app.state.local_investigations = InvestigationStore(history.path)
        cfg = runtime_settings(requested, root, history_db=history.path)
        registry = ConversationRegistry(history.path, transaction_connection=history.borrow_connection)
        memory = ConversationMemory(sqlite_store=history, security_registry=registry, provenance_keys=history.keys)
        token = effective_owner.set(history.owner)
        try:
            memory.recover_local_history(history.owner)
        finally:
            effective_owner.reset(token)
        history.renew_login(viewer.password_hash)
        store = AuthStore(history.path, initialize=False)
        app.state.local_viewer_id = history.owner
        app.state.local_knowledge = LocalKnowledge(history.owner, path=retention.root / "knowledge-v1.json",
                                                  keys=history.keys)
        app.state.local_images = LocalImages(history.owner, retention.root / "images-v1.json", history.keys)
        with history.transaction():
            image_sessions = registry.rows()
        app.state.local_images.prune_revoked(image_sessions)
        app.state.local_knowledge.prune_revoked(image_sessions)
        app.state.local_drafts = LocalDrafts(history.owner, retention.root / "artifacts", history.keys)
        active = {(row['conversation_id'], row['generation']) for row in image_sessions
                  if row['state'] == 'active' and row['owner_id'] == history.owner}
        revoked = [draft.id for draft in app.state.local_drafts.records.values()
                   if (draft.session, draft.generation) not in active]
        if revoked:
            app.state.local_drafts.save(remove=revoked)
    else:
        cfg = runtime_settings(requested, root)
        store = AuthStore(cfg.tasks_db_path)
        store.create_user(viewer)
        app.state.local_viewer_id = viewer.id
        app.state.local_knowledge = LocalKnowledge(viewer.id)
        app.state.local_images = LocalImages(viewer.id)
        keys = startup_provenance_keys(cfg.provenance_key_mode)
        draft_key_id = token_hex(16)
        draft_keys = ProvenanceKeyRing(draft_key_id, {draft_key_id: token_bytes(32)})
        app.state.local_drafts = LocalDrafts(viewer.id, root / "artifacts", draft_keys)
        registry = ConversationRegistry(cfg.tasks_db_path)
        memory = ConversationMemory(storage_file=cfg.conversation_memory_path, provenance_keys=keys)
        memory.attach_security_registry(registry)
    app.state.settings = cfg
    stack.callback(setattr, app.state, "settings", requested)

    app.state.auth_store = store
    app.state.session_manager = SessionManager(
        store=store, idle_timeout_seconds=cfg.auth_idle_timeout_seconds,
        absolute_timeout_seconds=cfg.auth_max_session_seconds,
    )
    app.state.brute_force_protector = BruteForceProtector(
        store=store, max_attempts=cfg.auth_lockout_attempts,
        lockout_window_seconds=cfg.auth_lockout_window_seconds,
    )
    model_router = ModelRouter(cfg)
    stack.push_async_callback(_close_owned, model_router, "model router")
    app.state.model_router = model_router
    local_tools = ToolRegistry(local_viewer_id=app.state.local_viewer_id)
    local_tools.set_audit_logger(AuditLogger(root / "tool-audit.sqlite3"))
    local_tools.register(ToolDefinition(
        name="calculator", description="Evaluate a bounded arithmetic expression.",
        input_schema=CalculatorInput, execute_fn=execute_calculator,
    ))
    register_unit_conversion(local_tools, local=True)
    local_tools.register(ToolDefinition(
        name=DRAFT_TOOL, description="Assemble a preview from admitted local evidence turns.",
        input_schema=DraftRequest, execute_fn=assemble_draft, result_schema=LocalDraft,
    ))
    app.state.conversation_registry = registry
    app.state.conversation_persistence_initialized = memory.persistence_configured
    app.state.engine = AgentEngine(
        settings=cfg, router=model_router, memory=memory,
        tool_registry=local_tools,
        system_prompt=(
            "You are Sovereign Assistant in local development. Answer in plain conversation. "
            "You can use the conversation history and your general knowledge. "
            "Only discuss actions as suggestions. Image questions need an explicit attachment. "
            "Knowledge questions use the authorized local sources."
        ),
    )
    planner = AgentPlanner(max_plan_steps=LOCAL_PLAN_LIMIT)
    plan_validator = PlanValidator(local_tools, max_plan_steps=LOCAL_PLAN_LIMIT)
    app.state.engine.set_planner(planner)
    app.state.engine.set_plan_validator(plan_validator)
    app.state.planner = planner
    app.state.plan_validator = plan_validator
    app.state.local_inventory_lock = Lock()
    app.state.local_chat_runs = local_runs = LocalChatRuns()
    app.state.local_document_intake = Lock()
    app.state.local_image_intake = Lock()
    app.state.local_export_job = None
    stack.push_async_callback(local_runs.close)
    await refresh_local_inventory(app.state)
    app.state.startup_complete = True
    announce_viewer(password, retention.mode)


@asynccontextmanager
async def _lifespan_body(app: FastAPI, stack: AsyncExitStack):
    active_settings = getattr(app.state, "settings", settings)

    # Reject blocked provenance modes before configuration validation touches storage.
    # No native provider is registered until the protected storage boundary is approved.
    try:
        provenance_keys = startup_provenance_keys(active_settings.provenance_key_mode)
    except KeyStoreError as exc:
        logger.error("Assistant provenance startup blocked (%s)", exc.code.value)
        raise

    validator = ConfigValidator(active_settings)
    validator.enforce_or_exit()

    logger.info("=== %s v%s starting (%s) ===", active_settings.app_name, active_settings.app_version, active_settings.app_env)

    # Ensure runtime directories exist
    active_settings.ensure_dirs()
    images_dir = active_settings.upload_dir / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    logger.info("Image storage directory: %s", images_dir)

    # Check before AuthStore can create the shared security database.
    from backend.agent.conversation_registry import require_registry_for_existing_history
    from backend.agent.memory import MEMORY_FILE
    require_registry_for_existing_history(active_settings.conversation_memory_path or MEMORY_FILE, active_settings.tasks_db_path)

    # Serialize lifespan admission and the maintenance barrier before any shared DB client starts.
    from backend.multimodal.document_source_recovery import register_recovery_worker

    registration = register_recovery_worker(app)

    # ---- Phase 7: Local Authentication & Audit Systems ----
    auth_store = AuthStore(db_path=active_settings.tasks_db_path)
    session_manager = SessionManager(
        store=auth_store,
        idle_timeout_seconds=active_settings.auth_idle_timeout_seconds,
        absolute_timeout_seconds=active_settings.auth_max_session_seconds,
    )
    brute_force_protector = BruteForceProtector(
        store=auth_store,
        max_attempts=active_settings.auth_lockout_attempts,
        lockout_window_seconds=active_settings.auth_lockout_window_seconds,
    )
    audit_logger = AuditLogger(
        db_path=active_settings.tasks_db_path,
        retention_days=active_settings.audit_retention_days,
        max_rows=active_settings.audit_max_rows,
    )

    # First-run admin initialization & Startup Banner
    if registration.supervised:
        # Detached workers have no credential-delivery console.
        if not auth_store.count_users():
            raise RuntimeError('Supervised startup requires an initialized authentication catalog')
        admin_one_time_pwd = None
    else:
        admin_one_time_pwd = initialize_admin_user_if_empty(auth_store)
    if admin_one_time_pwd:
        print("\n" + "=" * 70)
        print(" [SECURITY] INITIAL ADMINISTRATOR ACCOUNT GENERATED")
        print(" Username: admin")
        print(f" Temporary Password: {admin_one_time_pwd}")
        print(" Notice: Password change will be required upon first login.")
        print("=" * 70 + "\n")

    if not getattr(active_settings, "auth_enabled", True):
        print("\n" + "!" * 70)
        print(" [SECURITY WARNING] AUTHENTICATION IS DISABLED (DEVELOPMENT MODE)")
        print(" Requests will assume synthetic local admin identity.")
        print(" For production deployments, ensure AUTH_ENABLED=true.")
        print("!" * 70 + "\n")

    # ---- Model router ----
    model_router = ModelRouter(active_settings)
    stack.push_async_callback(_close_owned, model_router, 'model router')
    logger.info("ModelRouter ready | default=%s", model_router.default_model_id)

    # ---- Conversation memory ----
    from backend.agent.conversation_registry import ConversationRegistry
    conversation_registry = ConversationRegistry(active_settings.tasks_db_path)
    memory = ConversationMemory(storage_file=active_settings.conversation_memory_path, provenance_keys=provenance_keys)
    memory.attach_security_registry(conversation_registry)
    app.state.conversation_registry = conversation_registry

    # ---- RAG: Embedding service ----
    embedding_service = (_UnavailableEmbeddingService() if getattr(active_settings, 'local_chat_only', False)
        else EmbeddingService(base_url=active_settings.ollama_base_url, model=active_settings.embedding_model))
    stack.push_async_callback(_close_owned, embedding_service, 'embedding service')
    # ---- RAG: Vector store ----
    vector_store = _initialize_vector_store(active_settings)
    if getattr(active_settings, 'local_chat_only', False):
        logger.info("Document vector store unavailable in local chat-only profile")
    else:
        logger.info("VectorStore ready | chunks=%d", vector_store.count())

    # ---- RAG: Retriever ----
    rag_top_k = 5
    retriever = Retriever(
        embedding_service=embedding_service,
        vector_store=vector_store,
        top_k=rag_top_k,
    )

    # ---- RAG: Document service ----
    from backend.security.provenance_foundation import QuarantinedSources
    source_registry = QuarantinedSources(active_settings.tasks_db_path)
    source_registry.mark_restart_unverified()
    doc_service = DocumentService(
        settings=active_settings,
        embedding_service=embedding_service,
        vector_store=vector_store,
        retriever=retriever,
        source_registry=source_registry,
    )
    logger.info(
        "DocumentService ready | indexed_docs=%d",
        len(doc_service.list_documents()),
    )

    # ---- Phase C Step 11: Knowledge Graph ----
    kg_db_path = active_settings.tasks_dir / "knowledge_graph.db"
    kg_store = KnowledgeGraphStore(db_path=kg_db_path)
    kg_service = KnowledgeGraphService(store=kg_store)
    doc_service.set_graph_service(kg_service)
    logger.info("KnowledgeGraphService ready | SQLite path=%s", kg_db_path)

    # ---- Tool registry (Phase 4 & 7 & Step 11) ----
    tool_registry = ToolRegistry()
    tool_registry.set_audit_logger(audit_logger)
    tools_config = _load_tools_config(active_settings)
    _register_tools(
        tool_registry,
        retriever,
        tools_config,
        graph_service=kg_service,
        cfg=active_settings,
        model_router=model_router,
        auth_store=auth_store,
    )

    # ---- Code Execution Isolation Startup Diagnostics ----
    from backend.security.execution_policy import code_execution_allowed
    isolation_mode = getattr(active_settings, "code_exec_isolation", "subprocess").lower()
    if not code_execution_allowed():
        tool_registry.disable("code_execution")
        logger.warning("Code execution disabled pending independently verified isolation.")
    elif isolation_mode == "docker":
        from backend.tools.code_execution import check_docker_daemon_available, check_docker_image_available
        daemon_ok = check_docker_daemon_available()
        image_name = getattr(active_settings, "code_exec_docker_image", "sovereign-code-sandbox:latest")
        image_ok = check_docker_image_available(image_name) if daemon_ok else False

        if not daemon_ok:
            logger.error(
                "[CODE EXECUTION] Docker container isolation is configured, but Docker daemon is unreachable or stopped. "
                "Disabling code_execution tool to fail-closed."
            )
            tool_registry.disable("code_execution")
        elif not image_ok:
            logger.error(
                "[CODE EXECUTION] Docker container isolation is configured, but local sovereign image '%s' is missing. "
                "Air-gap policy prohibits automatic pulls. Disabling code_execution tool to fail-closed.",
                image_name
            )
            tool_registry.disable("code_execution")
        else:
            logger.info(
                "[CODE EXECUTION] Container isolation ACTIVE via Docker (image: %s, --network none, read-only root).",
                image_name
            )
    else:
        logger.warning(
            "[CODE EXECUTION ADVISORY] Hardened local subprocess execution active (process group isolation, "
            "env sanitization, AST checks). Container-level OS boundary is NOT active."
        )

    # ---- Agent engine ----
    engine = AgentEngine(
        settings=active_settings,
        router=model_router,
        memory=memory,
        doc_service=doc_service,
        tool_registry=tool_registry,
    )

    # ---- Phase 6: Task persistence + planning ----
    task_store = TaskStore(db_path=active_settings.tasks_db_path)
    task_manager = TaskManager(store=task_store)
    planner = AgentPlanner(max_plan_steps=active_settings.max_plan_steps)
    plan_validator = PlanValidator(
        tool_registry=tool_registry,
        max_plan_steps=active_settings.max_plan_steps,
    )
    approval_manager = ApprovalManager(
        store=task_store,
        timeout_seconds=active_settings.approval_timeout_seconds,
    )
    approval_manager.set_audit_logger(audit_logger)
    task_manager.set_audit_logger(audit_logger)
    tool_registry.set_task_store(task_store)

    # Wire Phase 6 components into the engine & task manager
    engine.set_task_manager(task_manager)
    engine.set_planner(planner)
    engine.set_plan_validator(plan_validator)
    engine.set_approval_manager(approval_manager)
    task_manager.set_approval_manager(approval_manager)

    # Phase 7: Task restart crash recovery
    recovery_counts = task_manager.recover_tasks_on_startup(
        tool_registry=tool_registry,
        approval_manager=approval_manager,
    )
    logger.info(
        "Startup task recovery: interrupted=%d re_approval_required=%d active=%d",
        recovery_counts["interrupted"], recovery_counts["re_approval_required"], recovery_counts["active"],
    )

    # ---- Attach to app.state ----
    app.state.model_router = model_router
    app.state.router = model_router
    app.state.engine = engine
    app.state.doc_service = doc_service
    app.state.tool_registry = tool_registry
    app.state.vector_store = vector_store
    app.state.conversation_persistence_initialized = memory.persistence_configured
    app.state.upload_dir = active_settings.upload_dir
    app.state.task_manager = task_manager
    app.state.task_store = task_store
    app.state.approval_manager = approval_manager
    app.state.planner = planner
    app.state.plan_validator = plan_validator
    app.state.graph_service = kg_service
    app.state.graph_store = kg_store

    # Phase 7 state
    app.state.auth_store = auth_store
    app.state.session_manager = session_manager
    app.state.brute_force_protector = brute_force_protector
    app.state.audit_logger = audit_logger

    if active_settings.auth_enabled is True:
        from backend.agent.deployment_documents import install_deployment_documents
        from backend.multimodal.document_reasoning import ReasoningError

        try:
            stack.enter_context(install_deployment_documents(app))
        except ReasoningError:
            logger.warning("Internal document workflow unavailable: deployment authority could not be initialized.")

    logger.info("Application startup complete | configured bind=%s:%d", active_settings.backend_host, active_settings.backend_port)

    app.state.startup_complete = True
    if registration.supervised:
        from backend.multimodal.document_recovery_supervisor import verify_worker_startup

        verify_worker_startup(app)
    yield


# ---------------------------------------------------------------------------
def create_app(custom_settings: Optional[Settings] = None, *, local_frontend: Path | None = None) -> FastAPI:
    import uuid
    from fastapi import Request

    active_settings = custom_settings or settings
    local = getattr(active_settings, "is_local_dev", False)
    if local:
        from backend.local_dev import validate_profile

        validate_profile(active_settings)
        if local_frontend is None or not (local_frontend / "index.html").is_file():
            raise ValueError("local_dev requires the built frontend. Build it and launch with python -m backend.")
    is_prod = active_settings.app_env.lower() in ("production", "prod")
    show_docs = not local and (not is_prod or getattr(active_settings, "enable_docs_in_prod", False))

    docs_url = "/docs" if show_docs else None
    redoc_url = "/redoc" if show_docs else None
    openapi_url = "/openapi.json" if show_docs else None

    app = FastAPI(
        title="Sovereign On-Premise Agentic AI Workbench",
        description=(
            "SIH26117 — A sovereign, on-premise agentic AI workbench for local "
            "document reasoning, tool execution, and provider-agnostic model routing."
        ),
        version=active_settings.app_version,
        docs_url=docs_url,
        redoc_url=redoc_url,
        openapi_url=openapi_url,
        lifespan=lifespan,
    )
    app.state.settings = active_settings
    app.state.enforce_model_readiness = True

    # ---- Request ID & Context Tracing Middleware (Phase 7 & Step 9 Error Guard) ----
    @app.middleware("http")
    async def request_tracing_middleware(request: Request, call_next):
        req_id = f"req_{uuid.uuid4().hex}"
        request.state.server_request_id = req_id
        token = request_id_ctx.set(req_id)
        try:
            try:
                response = await call_next(request)
            except Exception as exc:
                logger.exception(
                    "Unhandled server exception on %s %s [req_id=%s]: %s",
                    request.method,
                    request.url.path,
                    req_id,
                    exc,
                )
                audit_logger = getattr(request.app.state, "audit_logger", None)
                if audit_logger:
                    audit_logger.log(
                        event_type="system.internal_error",
                        action=f"{request.method} {request.url.path}",
                        resource=request.url.path,
                        success=False,
                        failure_reason=f"{type(exc).__name__}: unhandled exception",
                        request_id=req_id,
                        metadata={
                            "exception_type": type(exc).__name__,
                            "path": request.url.path,
                            "method": request.method,
                        },
                    )

                if is_prod:
                    response = JSONResponse(
                        status_code=500,
                        content={
                            "detail": "An internal server error occurred.",
                            "error_code": "INTERNAL_SERVER_ERROR",
                            "request_id": req_id,
                        },
                    )
                else:
                    response = JSONResponse(
                        status_code=500,
                        content={
                            "detail": "An internal server error occurred.",
                            "error_code": "INTERNAL_SERVER_ERROR",
                            "request_id": req_id,
                        },
                    )
            response.headers["X-Request-ID"] = req_id
            return response
        finally:
            request_id_ctx.reset(token)

    # ---- Security Headers Middleware (Phase B Step 9) ----
    @app.middleware("http")
    async def security_headers_middleware(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = (
            "accelerometer=(), camera=(), geolocation=(), gyroscope=(), "
            "magnetometer=(), microphone=(), payment=(), usb=()"
        )
        response.headers["X-XSS-Protection"] = "0"
        return response

    # ---- Cache-Control Middleware for Sensitive Endpoints (Phase B Step 9) ----
    @app.middleware("http")
    async def cache_control_middleware(request: Request, call_next):
        response = await call_next(request)
        path = request.url.path
        if (
            path.startswith(("/api/auth", "/api/audit", "/api/tasks", "/api/chat", "/api/security"))
            and not path.startswith(("/health", "/ready"))
        ):
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
            response.headers["Pragma"] = "no-cache"
        return response

    # ---- Global Exception Handler (Phase B Step 9) ----
    @app.exception_handler(Exception)
    async def global_exception_handler(request: Request, exc: Exception):
        if isinstance(exc, (HTTPException, StarletteHTTPException)):
            return await http_exception_handler(request, exc)
        if isinstance(exc, RequestValidationError):
            return await request_validation_exception_handler(request, exc)

        req_id = getattr(request.state, 'server_request_id', None) or f"req_{uuid.uuid4().hex}"
        logger.exception(
            "Unhandled server exception on %s %s [req_id=%s]: %s",
            request.method,
            request.url.path,
            req_id,
            exc,
        )

        audit_logger = getattr(request.app.state, "audit_logger", None)
        if audit_logger:
            audit_logger.log(
                event_type="system.internal_error",
                action=f"{request.method} {request.url.path}",
                resource=request.url.path,
                success=False,
                failure_reason=f"{type(exc).__name__}: unhandled exception",
                request_id=req_id,
                metadata={
                    "exception_type": type(exc).__name__,
                    "path": request.url.path,
                    "method": request.method,
                },
            )

        if is_prod:
            return JSONResponse(
                status_code=500,
                content={
                    "detail": "An internal server error occurred.",
                    "error_code": "INTERNAL_SERVER_ERROR",
                    "request_id": req_id,
                },
                headers={"X-Request-ID": req_id},
            )
        else:
            return JSONResponse(
                status_code=500,
                content={
                    "detail": "An internal server error occurred.",
                    "error_code": "INTERNAL_SERVER_ERROR",
                    "request_id": req_id,
                },
                headers={"X-Request-ID": req_id},
            )

    # ---- CORS ----
    if not local:
        cors_origins = active_settings.cors_origins_list
        allow_creds = "*" not in cors_origins
        app.add_middleware(
            CORSMiddleware,
            allow_origins=cors_origins,
            allow_credentials=allow_creds,
            allow_methods=["*"],
            allow_headers=["*"],
        )
    from backend.auth.request_context import ClearanceContextMiddleware
    app.add_middleware(ClearanceContextMiddleware)
    from backend.security.request_limits import MultipartBodyLimitMiddleware
    app.add_middleware(MultipartBodyLimitMiddleware, max_file_bytes=active_settings.max_file_size_mb * 1024 * 1024)

    # ---- Routes ----
    if local:
        from backend.api.local_chat import router as local_chat_router
        from backend.api.local_drafts import router as local_draft_router
        from backend.api.local_workflows import router as local_workflow_router
        from backend.local_dev import install_http_boundary

        local_paths = {
            "/api/auth/login", "/api/auth/logout", "/api/auth/me", "/api/auth/me/permissions",
            "/api/chat", "/api/chat/sessions", "/api/chat/sessions/{session_id}",
            "/api/chat/sessions/{session_id}/title",
            "/api/health", "/api/health/ready", "/api/health/live",
            "/api/health/capabilities", "/api/health/capabilities/ollama-check",
        }
        app.include_router(APIRouter(routes=[
            route for router in (chat_router, auth_router, health_router)
            for route in router.routes if route.path in local_paths
        ]))
        app.include_router(local_chat_router)
        app.include_router(local_draft_router)
        app.include_router(local_workflow_router)
        install_http_boundary(app, active_settings, local_frontend)
        return app

    app.include_router(chat_router)
    app.include_router(models_router)
    app.include_router(documents_router)
    app.include_router(tools_router)
    app.include_router(tasks_router)
    app.include_router(hardware_router)
    app.include_router(artifacts_router)
    app.include_router(demo_router)
    app.include_router(auth_router)
    app.include_router(audit_router)
    app.include_router(health_router)
    app.include_router(security_router)
    app.include_router(knowledge_graph_router)

    return app


if not settings.is_local_dev:
    app = create_app()
