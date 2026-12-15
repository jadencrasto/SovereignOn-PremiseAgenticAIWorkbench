# Sovereign On-Premise Agentic AI Workbench

> **SIH26117** — An on-premise agentic AI workbench for local document reasoning,
> bounded tool execution, image questions, and human-reviewed maintenance investigations.

## Quick Start — Windows local demo

Use a Windows 11 checkout with PowerShell, Python 3.13 (the project uses 3.13.7), Node.js 22.12 or later with npm, and a local [Ollama](https://ollama.com/) installation. Prepare dependencies and model weights while network access is available. The `local_dev` demo runs on numeric loopback with local Ollama and a built frontend. These commands assume a fresh checkout with the repository defaults and no conflicting environment overrides.

### 1. Install dependencies and build

Run from the repository root.

```powershell
py -3.13 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm.cmd --prefix frontend ci
npm.cmd --prefix frontend run build
```

### 2. Prepare Ollama

Start Ollama locally. With Ollama running, pull the default text model for Chat and Technical Document Analysis. Pull the vision model only if you want to demonstrate image questions.

```powershell
ollama pull qwen2.5:7b
# Optional vision demo
ollama pull llava:7b
ollama list
```

A configured model role names the expected model. `ollama list` and **Check Ollama** report inventory from a responding provider. Successful inference for the selected model is a separate check that the app records when the model is used. Compare Documented Requirements uses the deterministic local comparison path. Registered Sources uses bounded lexical retrieval and requires no embedding model. Standard-profile vector retrieval is separate.

### 3. Launch and sign in

Choose durable history to demonstrate saved investigations and reopen retained work on this machine. For a run without durable history, set `SOVEREIGNAI_LOCAL_HISTORY` to `disposable` instead.

```powershell
$env:SOVEREIGNAI_RUN_PROFILE = 'local_dev'
$env:SOVEREIGNAI_LOCAL_HISTORY = 'durable'
& .\scripts\dev.ps1 -Python .\.venv\Scripts\python.exe
```

Open the numeric loopback URL printed by the launcher, normally [http://127.0.0.1:8000/](http://127.0.0.1:8000/). FastAPI serves the built frontend and API from that same origin. The foreground terminal prints the generated viewer login for `local_dev`. Use that run's password at sign-in and keep it out of screenshots, shared logs and source control. A later launch prints a new password.

To stop the workbench, press **Ctrl+C** in its launcher terminal and wait for shutdown to finish. If you started Ollama separately, manage its lifecycle separately.

### 4. Try a registered-source workflow

1. Create a synthetic text file named `pump-first.txt` with one line, `P-101 inspection interval is 30 days.`, and import it under **Registered sources**.
2. Open **Templates**, choose **Technical Document Analysis** v1, select that exact registered revision, and enter `What is the P-101 inspection interval?`.
3. Choose **Preview template**, check the selected revision, and then choose **Confirm and run template**.
4. In **Outcome** and **Inspection**, check that the retained result is grounded in the selected file and the citation points to line 1. The fixture's documented value is **30 days**.

Registered Sources accepts bounded TXT/Markdown and can extract PDF, DOCX and XLSX when the corresponding parsers are available. XLSX covers bounded sheet and cell content. Formula evaluation and PDF OCR are outside this scope. CSV attachments belong to a separate standard-profile Chat workflow. The local demo exposes neither that attachment route nor CSV registration. Durable history retains saved investigation records, explicitly attached evidence, saved conclusions and actions, and versioned reports with review state. Timeline edits, equipment template field values, and historical source designations remain workspace-local.

## Standard-profile development

For development on standard-profile features, use a separate PowerShell session without the `SOVEREIGNAI_RUN_PROFILE` override. Create a development `.env` from `.env.example` in a fresh checkout, then review the settings for that profile. Use the Python environment and Node dependencies from step 1. Run the following in separate terminals from the repository root.

```powershell
& .\.venv\Scripts\python.exe -m backend --reload
npm.cmd --prefix frontend run dev
```

Open [http://localhost:5173](http://localhost:5173). Vite proxies API requests to the backend on port 8000 by default. The standard profile has separate task, document and model-provider configuration. See the [architecture overview](docs/ARCHITECTURE.md) for route and retrieval boundaries.

---

## Historical feature phases

The phase table and Phase 7/8 notes below describe earlier standard-profile development. The current demo's scope is described in the Quick Start. Production launcher, protected RAG, protected artifact publication and production approval qualification remain restricted.

| Phase | Feature | Status |
|-------|---------|--------|
| 1 | FastAPI + Ollama (qwen2.5:7b) + SSE streaming + Conversation Memory | ✅ Complete |
| 2 | PDF/DOCX/TXT/MD ingestion + nomic-embed-text + ChromaDB RAG | ✅ Complete |
| 3 | Semantic retrieval + context injection + sources SSE events | ✅ Complete |
| 4 | Tool registry (10 tools) + agent tool-loop + SSE tool events | ✅ Complete |
| 5 | LLaVA vision pipeline + `/api/chat/multimodal` + image UI | ✅ Complete |
| 6 | Enterprise Agent Planning + PlanValidator + Human Approval + SQLite Task Store | ✅ Complete |
| 7 | Enterprise Hardening + Argon2id Auth + Dual-Boundary RBAC + CSRF + Audit Logging | ✅ Complete |
| 8 | SIH Industrial Evaluation Suite + Benchmark Dataset + Master Evaluation Runner | ✅ Complete |

---

## Phase 7 & 8 — Enterprise Hardening & SIH Evaluation Suite

### Security and governance mechanisms
- **Dual-Boundary RBAC:** Strict role enforcement at FastAPI route boundaries AND tool dispatch engine (`ADMIN`, `OPERATOR`, `VIEWER`).
- **Cryptographic Approval Binding:** Human-in-the-loop approvals bound via SHA-256 to `(task_id, step_id, tool_name, arguments)`.
- **Local provider option:** Standard-profile development can configure local Ollama models and ChromaDB vector retrieval. The local demo uses a separate loopback-only runtime and lexical retrieval.
- **Double-Submit CSRF & Argon2id Sessions:** Enterprise authentication and credential protection.
- **Auditable Sandbox:** Comprehensive filesystem sandbox with Windows reserved device / UNC path rejection and atomic file writes.

### Architecture

```
User Multi-Step Request
        │
        ▼
[Complexity Heuristic] ──(Simple)──► Existing Phase 4 Tool Loop
        │ (Multi-Step / Mutating)
        ▼
[AgentPlanner] ──► Generate JSON Plan (PlanStep[])
        │
        ▼
[PlanValidator] ──► Deterministic Backend Safety & Schema Validation
        │
        ▼
[TaskManager] ──► SQLite WAL Task State (data/tasks/tasks.db)
        │
        ├── Safe Steps ──────────► [ToolRegistry] ──► Execute & Update Step State
        │
        └── High-Risk Steps ─────► [ApprovalManager] ──► SHA-256 Hash Binding
                                           │
                                           ▼ (Yield approval_required event)
                                  [Human Operator Review]
                                           │
                                    Approve / Reject
                                           │
                                           ▼
                                 Recompute & Verify Hash ──(Match)──► Execute Step
```

### Historical standard-profile endpoint reference

| Method | Endpoint | Notes |
|--------|----------|-------|
| `POST` | `/api/auth/login` | Session login with Argon2id credentials |
| `POST` | `/api/auth/logout` | Revokes current session token |
| `GET`  | `/api/auth/me` | Returns authenticated user profile & RBAC role |
| `POST` | `/api/chat` | JSON — supports `planning_enabled` flag (defaults to true) |
| `POST` | `/api/chat/multimodal` | Multipart FormData — image + text message |
| `GET`  | `/api/documents` | List indexed documents in ChromaDB |
| `POST` | `/api/documents` | Upload & ingest document into ChromaDB |
| `DELETE`| `/api/documents/{doc_id}` | Delete indexed document |
| `GET`  | `/api/tasks` | List recent tasks with status, step counts, and timestamps |
| `GET`  | `/api/tasks/{task_id}` | Full task details, step breakdown, and audit results |
| `POST` | `/api/tasks/{task_id}/approve` | Resumes a paused task following operator approval/rejection |
| `POST` | `/api/tasks/{task_id}/cancel` | Cancels an active or paused task |
| `GET`  | `/api/tasks/{task_id}/approvals` | Approval audit trail for a task |
| `GET`  | `/api/tools` | Returns tools with `risk_level` and `requires_approval` |
| `GET`  | `/api/models` | Returns models with `capabilities` and `capability_routing` |
| `GET`  | `/api/health/live` | Health liveness probe |
| `GET`  | `/api/health/ready` | Health readiness probe checking Ollama and ChromaDB |

---

## Running the SIH Evaluation Suite
To execute the consolidated 8-suite benchmark runner:

```bash
python -m eval.run_all
```

Outputs are automatically generated and saved in `eval/results/`:
- `consolidated_report_latest.md`: Human-readable Markdown scorecard.
- `consolidated_report_latest.json`: Machine-readable benchmark telemetry.

## Running Backend Unit & Integration Tests

```bash
python -m pytest tests/ -v
```


