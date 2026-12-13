export type MessageRole = 'system' | 'user' | 'assistant';

export interface SourceReference {
  document_id: string;
  filename: string;
  chunk_id: string;
  chunk_index: number;
  page?: number | null;
  score: number;
  file_type?: string;
}

// Phase 4: Tool event types
export interface ToolEvent {
  type: 'tool_start' | 'tool_result';
  tool: string;
  arguments?: Record<string, string>;
  success?: boolean;
  summary?: string;
  invocation_id?: string;
}

// Phase 5: Image attachment (client-side, no base64 in API responses)
export interface ImageAttachment {
  localAvailable?: boolean;
  /** UUID assigned by backend after successful upload */
  id: string;
  /** Original sanitized filename */
  filename: string;
  /** MIME type, e.g. 'image/png' */
  mimeType: string;
  sourceNumber?: number;
  /** File size in bytes */
  sizeBytes: number;
  /** Width in pixels (from backend, if available) */
  width?: number | null;
  /** Height in pixels (from backend, if available) */
  height?: number | null;
  /**
   * Browser-local object URL created from File.
   * Used for thumbnail display — revoked when no longer needed.
   * NEVER sent to backend; never stored in the database.
   */
  objectUrl?: string;
}

export interface LocalKnowledgeScope {
  corpus_id: string;
  mode: 'all' | 'selected';
  sources: { source_id: string; label: string; revision: number; digest: string }[];
}

export type LocalDocumentLocator =
  | { format: 'pdf'; page: number; block?: number; table?: number; row?: number; column?: number }
  | { format: 'docx'; paragraph?: number; table?: number; row?: number; column?: number }
  | { format: 'xlsx'; sheet: string; range: string; cell?: string };

export interface LocalKnowledgeResult {
  state: 'grounded' | 'partial' | 'insufficient' | 'unavailable';
  scope?: LocalKnowledgeScope;
  coverage?: {
    question: string;
    state: 'supported' | 'incomplete' | 'absent' | 'conflict';
    citations: number[];
    fields?: {
      citation: number;
      attribute: string;
      value: string;
      unit: string;
      equipment: string[];
      conditions: string[];
      line: number;
      column?: number;
      header?: string;
      header_line?: number;
      start: number;
      end: number;
      document_locator?: LocalDocumentLocator;
    }[];
  }[];
  citations: {
    source_id: string;
    label: string;
    revision: number;
    digest: string;
    passage_id: string;
    number: number;
    line: number;
    line_end?: number;
    heading?: string;
    heading_line?: number;
    sections?: { id: string; title: string; line: number; level: number }[];
    equipment?: string[];
    measurements?: string[];
    table_header?: string;
    match_reasons?: ('equipment' | 'section' | 'exact_measurement' | 'equivalent_measurement' | 'within_range')[];
    start: number;
    end: number;
    excerpt: string;
    document_locator?: LocalDocumentLocator;
  }[];
}

export interface ChatMessage {
  localKnowledge?: LocalKnowledgeResult;
  localVisual?: boolean;
  id: string;
  role: MessageRole;
  content: string;
  timestamp: string;
  model_used?: string;
  sources?: SourceReference[];
  toolEvents?: ToolEvent[];
  isStreaming?: boolean;
  imageProgress?: 'uploading' | 'analyzing_image' | 'reasoning';
  textFileAnswer?: boolean;
  fileName?: string;
  fileSource?: number;
  fileSources?: readonly FileComparisonSource[];
  error?: boolean;
  errorMessage?: string;
  withheld?: boolean;
  localTurn?: LocalTurnState;
  localPreview?: boolean;
  localPreviewAttempt?: number;
  checkingLocalOutcome?: boolean;
  clientInterrupted?: boolean;
  savedTask?: { status: string; approvalStates: string[] };
  activityFromHistory?: boolean;
  localActivity?: { stage: 'accepted' | NonNullable<ChatMessage['localAgentStatus']>; tool?: ChatMessage['localSelectedTool'] }[];
  numericSourceTurn?: number;
  numericSecondarySourceTurn?: number;
  localAgentStatus?: 'planning' | 'tool_selected' | 'analyzing_image' | 'drafting' | 'retrieving_evidence' | 'comparing_evidence' | 'awaiting_model';
  localSelectedTool?: 'calculator' | 'unit_conversion';
  workflowStatus?: 'planning' | 'executing' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  // Request-scoped image previews and metadata for both attachment types.
  attachments?: ImageAttachment[];
  // Phase 6: Plan and Approval states
  plan?: {
    taskId?: string;
    objective: string;
    steps: PlanStep[];
  };
  pendingApproval?: ApprovalRequest;
}

export interface LocalTurnState {
  template?: { id: string; version: number };
  draft_turn_ids?: string[] | null;
  draft_target?: { id: string; revision: number };
  draft_source_ids?: string[];
  image_id?: string;
  knowledge_scope?: LocalKnowledgeScope;
  knowledge_scope_stale?: boolean;
  attempt: number;
  tools_enabled?: false;
  model: string;
  state: 'running' | 'waiting_clarification' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  plan_revision?: number;
  workflow_progress?: ('retrieve' | 'compare' | 'vision' | 'evidence')[];
  clarification?: LocalClarification;
  error_code?: string;
  assistant_id?: string;
}

export interface LocalClarification {
  revision: number;
  reason: 'sources' | 'image' | 'equipment' | 'measurement' | 'format';
  question: string;
  count: number;
  uses_image: boolean;
  options: { id: string; label: string }[];
}

export interface LocalWorkflowPreview {
  objective: string;
  sources: { label: string; revision: number }[];
  images: string[];
  steps: string[];
  output: string;
  sources_to_choose: boolean;
  question: string | null;
  token: string;
}

export type FileComparisonSource = {
  attachment_id: string;
  filename: string;
  size_bytes: number;
} & ({ role: 'limits'; mime_type: 'text/plain' } | { role: 'measurements'; mime_type: 'text/csv' | 'application/json' });

export interface ChatRequestPayload {
  workflow_preview?: string;
  knowledge_source_ids?: string[];
  draft_turn_ids?: string[];
  draft_target?: { id: string; revision: number };
  image_id?: string;
  session_id?: string;
  turn_id?: string;
  attempt?: number;
  message: string;
  model?: string;
  stream?: boolean;
  tools_enabled?: boolean;
}

// Phase 5: Multimodal request payload (sent as FormData)
export interface MultimodalChatRequestPayload {
  session_id?: string;
  message: string;
  model?: string;
  vision_model?: string;
  stream?: boolean;
  tools_enabled?: boolean;
  image?: File;  // actual File object to be included in FormData
}

export interface ChatResponsePayload {
  session_id: string;
  message: {
    role: MessageRole;
    content: string;
  };
  model_used: string;
  sources?: SourceReference[] | null;
}

export interface StreamChunkPayload {
  type: 'accepted' | 'delta' | 'sources' | 'done' | 'error' | 'tool_start' | 'tool_result' | 'agent_status'
    | 'plan_created' | 'plan_step' | 'approval_required' | 'approval_granted'
    | 'approval_rejected' | 'task_started' | 'task_completed' | 'task_failed' | 'task_cancelled';
  content: string;
  error_code?: string;
  session_id?: string;
  turn_id?: string;
  attempt?: number;
  sequence?: number;
  model_used?: string;
  sources?: SourceReference[];
  // Tool event fields
  tool?: string;
  tool_args?: Record<string, string>;
  success?: boolean;
  summary?: string;
  // Phase 5: attachment metadata in done event
  attachment?: {
    attachment_id: string;
    filename: string;
    mime_type: string;
    size_bytes: number;
    width?: number | null;
    height?: number | null;
  };
  file_sources?: readonly FileComparisonSource[];
  // Phase 6: planning/approval event data
  task_id?: string;
  plan?: {
    objective: string;
    steps: Array<{
      id: string;
      description: string;
      tool_name?: string | null;
      requires_approval: boolean;
      status: string;
    }>;
  };
  step_id?: string;
  status?: string;
  description?: string;
  approval_id?: string;
  risk_level?: string;
  reason?: string;
  expires_at?: string;
  steps_completed?: number;
  error?: string;
}

export interface DocumentItem {
  document_id: string;
  filename: string;
  file_type: string;
  chunk_count: number;
}

export interface DocumentListResponse {
  documents: DocumentItem[];
  total: number;
}

export interface DocumentUploadResponse {
  document_id: string;
  filename: string;
  file_type: string;
  chunks: number;
  status: string;
}

export interface DocumentDeleteResponse {
  document_id: string;
  chunks_deleted: number;
  status: string;
}

export interface DocumentChunkItem {
  chunk_id: string;
  chunk_index: number;
  page?: number | null;
  text: string;
  metadata?: Record<string, any>;
}

export interface DocumentDetailResponse {
  document_id: string;
  filename: string;
  file_type: string;
  chunk_count: number;
  relative_path?: string | null;
  chunks: DocumentChunkItem[];
}

// Phase 5: Extended models response with capability metadata
export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  capabilities: string[];  // e.g. ['chat', 'vision'] or ['embedding']
  description?: string;
  installed: boolean;
}

export interface ModelsResponse {
  providers: Record<string, string[]>;
  default: string;
  // Phase 5 additions (optional, for backward compat)
  models?: ModelInfo[];
  capability_routing?: {
    chat?: string;
    vision?: string;
    embedding?: string;
  };
}

export interface HealthResponse {
  status: string;
  service: string;
  version: string;
  environment: string;
  model_provider: string;
  default_model: string;
  ollama_url: string;
}

export interface ToolInfo {
  name: string;
  description?: string;
  category?: string;
  input_schema?: Record<string, unknown>;
  read_only?: boolean;
  requires_confirmation?: boolean;
  requires_approval?: boolean;
  risk_level?: 'low' | 'medium' | 'high';
  enabled?: boolean;
  availability?: 'blocked' | 'disabled' | 'unknown';
  availability_reason?: string | null;
}

export interface ToolsListResponse {
  tools: ToolInfo[];
  total: number;
}

export type ActiveTab =
  | 'chat'
  | 'demo'
  | 'graph'
  | 'tasks'
  | 'artifacts'
  | 'documents'
  | 'models'
  | 'tools'
  | 'audit'
  | 'health'
  | 'security'
  | 'settings'
  | 'roles';



// Phase 5: Allowed image MIME types for client-side validation
export const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const ALLOWED_IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'] as const;
export const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

// Phase 6: Plan / Task / Approval types
export interface PlanStep {
  id: string;
  description: string;
  tool_name?: string | null;
  arguments?: Record<string, any>;
  requires_approval: boolean;
  status: string; // 'pending' | 'awaiting_approval' | 'approved' | 'running' | 'completed' | 'failed' | 'skipped' (skipped = not required/N/A)
  result?: string | null;
  summary?: string;
  error?: string | null;
}

export interface StreamErrorInfo {
  status?: number;
  code?: string;
}

export interface AgentPlan {
  task_id: string;
  objective: string;
  steps: PlanStep[];
  status: string;
  created_at: string;
}

export interface ApprovalRequest {
  approval_id: string;
  task_id: string;
  step_id: string;
  tool_name: string;
  arguments_hash: string;
  risk_level: string;
  reason: string;
  status: string; // 'pending' | 'approved' | 'rejected' | 'expired'
  created_at: string;
  expires_at: string;
  resolved_at?: string | null;
}

export interface TaskAction {
  available: boolean;
  reason: 'available' | 'permission_denied' | 'terminal_state' | 'incompatible_state' | 'content_unverified';
}

export interface TaskMetadata {
  metadata_state?: 'available';
  disclosure?: {
    request: 'withheld'; session: 'withheld';
    plan: 'withheld' | 'absent'; result: 'withheld' | 'absent'; error: 'withheld' | 'absent';
    reason: 'content_unverified';
  };
  actions?: { cancel: TaskAction; approve: TaskAction; resume: TaskAction };
}

export interface TaskSummary extends TaskMetadata {
  task_id: string;
  session_id: string;
  user_request: string;
  status: string;
  step_count: number | null;
  completed_steps: number | null;
  created_at: string;
  updated_at: string;
  completed_at?: string | null;
}

export interface TaskDetail extends TaskMetadata {
  task_id: string;
  session_id: string;
  user_request: string;
  plan?: AgentPlan | null;
  current_step_idx: number;
  step_count?: number | null;
  completed_steps?: number | null;
  status: string;
  result?: string | null;
  error?: string | null;
  created_at: string;
  updated_at: string;
  completed_at?: string | null;
}

export interface TaskListResponse {
  tasks: TaskSummary[];
  total: number;
}

// ---------------------------------------------------------------------------
// Phase 7: Authentication, RBAC, Audit & Observability Types
// ---------------------------------------------------------------------------

export type UserRole = 'admin' | 'operator' | 'viewer';

export interface User {
  id: string;
  username: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  created_at: string;
  last_login_at?: string | null;
}

export interface AuditEvent {
  event_id: string;
  timestamp: string;
  session_id?: string | null;
  user_id?: string | null;
  role?: string | null;
  event_type: string;
  action?: string | null;
  resource?: string | null;
  tool?: string | null;
  task_id?: string | null;
  step_id?: string | null;
  success: boolean;
  duration_ms?: number | null;
  metadata: Record<string, any>;
  failure_reason?: string | null;
  request_id?: string | null;
}

export interface AuditSummary {
  total_events: number;
  failed_events: number;
  denied_actions: number;
  tool_executions: number;
  auth_failures: number;
}

export interface AuditListResponse {
  events: AuditEvent[];
  total: number;
  limit: number;
  offset: number;
}

export interface SecurityDiagnosticItem {
  id: string;
  category: string;
  title: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  details: string;
  remediation?: string;
}

export interface SecurityStatusResponse {
  overall_status: 'PASS' | 'WARN' | 'FAIL';
  diagnostics: SecurityDiagnosticItem[];
}

export interface ComponentHealth {
  name: string;
  status: 'healthy' | 'degraded' | 'unhealthy';
  details: string;
  latency_ms?: number | null;
}

export interface ReadinessResponse {
  ready: boolean;
  status: string;
  components: ComponentHealth[];
  cached: boolean;
}

export interface TaskMonitoringSummary {
  total_tasks: number;
  stale_tasks: number;
  counts_by_status: Record<string, number>;
  grouped_tasks: Record<string, any[]>;
}
