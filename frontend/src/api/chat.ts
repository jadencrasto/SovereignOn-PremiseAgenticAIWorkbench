import { apiRequest, streamSSE, streamSSEFromFormData } from './client';
import type { LocalKnowledgeResult } from '../types';
import type {
  ChatRequestPayload,
  ChatResponsePayload,
  LocalTurnState,
  LocalWorkflowPreview,
  MultimodalChatRequestPayload,
  SourceReference,
  StreamChunkPayload,
  StreamErrorInfo,
  ToolEvent,
} from '../types';

export async function sendChatSync(
  payload: ChatRequestPayload
): Promise<ChatResponsePayload> {
  return apiRequest<ChatResponsePayload>('/api/chat', {
    method: 'POST',
    body: JSON.stringify({ ...payload, stream: false }),
  });
}

export function previewLocalWorkflow(payload: ChatRequestPayload, signal?: AbortSignal) {
  return apiRequest<LocalWorkflowPreview>('/api/chat/workflow-preview', {
    method: 'POST', body: JSON.stringify(payload), cache: 'no-store', signal,
  });
}

export async function streamChat(
  payload: ChatRequestPayload,
  callbacks: {
    onDelta: (delta: string) => void;
    onSources: (sources: SourceReference[]) => void;
    onDone: (sessionId: string, modelUsed: string, attachment?: StreamChunkPayload['attachment'], fileSources?: StreamChunkPayload['file_sources']) => void;
    onError: (error: string, info?: StreamErrorInfo) => void;
    onAccepted?: () => void;
    onToolEvent?: (event: ToolEvent) => void;
    onAgentStatus?: (status: string, tool?: string) => void;
    onPlanCreated?: (planData: any) => void;
    onPlanStep?: (stepData: any) => void;
    onApprovalRequired?: (approvalData: any) => void;
    onApprovalResolved?: (status: string, approvalData?: any) => void;
    onTaskStatus?: (status: string, taskId: string) => void;
  },
  signal?: AbortSignal
): Promise<void> {
  return streamSSE(
    '/api/chat',
    { ...payload, stream: true },
    callbacks,
    signal
  );
}

export async function streamLocalClarification(
  turn: { session_id: string; turn_id: string; attempt: number },
  reply: { revision: number; selection: string[]; usesImage: boolean },
  callbacks: Parameters<typeof streamSSE>[2],
  signal?: AbortSignal,
): Promise<void> {
  const path = `/api/chat/sessions/${encodeURIComponent(turn.session_id)}/turns/${encodeURIComponent(turn.turn_id)}/clarify`;
  return streamSSE(path, { revision: reply.revision, selection: reply.selection }, callbacks, signal,
    { ...turn, image_id: reply.usesImage ? 'attached' : undefined });
}

export function uploadClarificationAttachment(
  turn: { session_id: string; turn_id: string }, revision: number,
  kind: 'document' | 'image', file: File, signal: AbortSignal,
) {
  const root = `/api/chat/sessions/${encodeURIComponent(turn.session_id)}/turns/${encodeURIComponent(turn.turn_id)}`;
  const query = new URLSearchParams({ revision: String(revision), kind, filename: file.name });
  return apiRequest<{ turn: LocalTurnState }>(`${root}/clarify/attachment?${query}`, {
    method: 'POST', body: file, signal, headers: { 'Content-Type': 'application/octet-stream' }, cache: 'no-store',
  });
}

/**
 * Phase 5: Multimodal streaming chat.
 *
 * When payload.image is present, sends multipart/form-data to
 * /api/chat/multimodal which routes through the two-step vision pipeline
 * (LLaVA → qwen2.5:7b tool loop).
 *
 * When no image is provided, falls back to the standard JSON /api/chat path.
 */
export async function streamChatMultimodal(
  payload: MultimodalChatRequestPayload,
  callbacks: {
    onDelta: (delta: string) => void;
    onSources: (sources: SourceReference[]) => void;
    onDone: (sessionId: string, modelUsed: string, attachment?: StreamChunkPayload['attachment'], fileSources?: StreamChunkPayload['file_sources']) => void;
    onError: (error: string, info?: StreamErrorInfo) => void;
    onToolEvent?: (event: ToolEvent) => void;
    onAgentStatus?: (status: string) => void;
    onPlanCreated?: (planData: any) => void;
    onPlanStep?: (stepData: any) => void;
    onApprovalRequired?: (approvalData: any) => void;
    onApprovalResolved?: (status: string, approvalData?: any) => void;
    onTaskStatus?: (status: string, taskId: string) => void;
  },
  signal?: AbortSignal
): Promise<void> {
  if (!payload.image) {
    // No image — use the standard text-only path
    return streamSSE(
      '/api/chat',
      {
        session_id: payload.session_id,
        message: payload.message,
        model: payload.model,
        stream: true,
        tools_enabled: payload.tools_enabled,
      },
      callbacks,
      signal
    );
  }

  // Image attached — use multipart endpoint
  const formData = new FormData();
  formData.append('message', payload.message);
  if (payload.session_id) formData.append('session_id', payload.session_id);
  if (payload.model) formData.append('model', payload.model);
  if (payload.vision_model) formData.append('vision_model', payload.vision_model);
  formData.append('stream', 'true');
  formData.append('tools_enabled', 'false');
  formData.append('image', payload.image, payload.image.name);

  return streamSSEFromFormData('/api/chat/multimodal', formData, callbacks, signal);
}

export async function createSession(signal?: AbortSignal): Promise<{ session_id: string }> {
  return apiRequest('/api/chat/sessions', { method: 'POST', signal });
}

export interface TextFilePreview {
  filename: string;
  size_bytes: number;
  line_count: number;
  text: string;
  truncated: boolean;
}

export interface TextFileLineRange {
  start: number;
  end: number;
}

export interface TextFileBatch {
  files: readonly File[];
  source: number;
}

export const MAX_TEXT_ATTACHMENTS = 3;
export const MAX_TEXT_ATTACHMENT_BYTES = 2048;
export const MAX_TEXT_ATTACHMENT_TOTAL_BYTES = 4096;

export interface CsvPreview {
  filename: string;
  size_bytes: number;
  headers: string[];
  column_types: string[];
  rows: string[][];
  row_count: number;
  truncated: boolean;
}

function appendTextFileRange(form: FormData, field: 'line' | 'row', range?: TextFileLineRange) {
  if (range) {
    form.append(`${field}_start`, String(range.start));
    form.append(`${field}_end`, String(range.end));
  }
}

function attachmentPreview<T>(file: File, sessionId: string | undefined, signal: AbortSignal,
  field: 'line' | 'row', range?: TextFileLineRange, format = field === 'row' ? 'csv' : 'text'): Promise<T> {
  const form = new FormData();
  form.append('file', file, file.name);
  if (sessionId) form.append('session_id', sessionId);
  appendTextFileRange(form, field, range);
  return apiRequest('/api/chat/' + format + '-preview', { method: 'POST', body: form, signal, cache: 'no-store' });
}

export function previewTextFile(file: File, sessionId: string | undefined, signal: AbortSignal, range?: TextFileLineRange) {
  return attachmentPreview<TextFilePreview>(file, sessionId, signal, 'line', range);
}

export function previewCsvFile(file: File, sessionId: string | undefined, signal: AbortSignal, range?: TextFileLineRange) {
  return attachmentPreview<CsvPreview>(file, sessionId, signal, 'row', range);
}

export function previewJsonFile(file: File, sessionId: string | undefined, signal: AbortSignal, range?: TextFileLineRange) {
  return attachmentPreview<CsvPreview>(file, sessionId, signal, 'row', range, 'json');
}

export async function streamChatTextFile(
  file: File, sessionId: string, model: string, question: string,
  callbacks: Parameters<typeof streamChat>[1], signal: AbortSignal, range?: TextFileLineRange,
): Promise<void> {
  if (file.name.toLowerCase().endsWith('.json')) {
    return streamChatTextFiles({ files: [file], source: 1 }, sessionId, model, question, callbacks, signal, range);
  }
  const form = new FormData();
  form.append('file', file, file.name);
  form.append('session_id', sessionId);
  form.append('model', model);
  form.append('message', question);
  const csvFile = file.name.toLowerCase().endsWith('.csv');
  appendTextFileRange(form, csvFile ? 'row' : 'line', range);
  return streamSSEFromFormData(csvFile ? '/api/chat/csv-file' : '/api/chat/text-file', form, callbacks, signal);
}

export async function streamChatTextFiles(
  batch: TextFileBatch, sessionId: string, model: string, question: string,
  callbacks: Parameters<typeof streamChat>[1], signal: AbortSignal, range?: TextFileLineRange,
): Promise<void> {
  const selected = batch.files[batch.source - 1];
  if (!selected) throw new RangeError('Select one attached source.');
  const form = new FormData();
  for (const file of batch.files) form.append('file', file, file.name);
  form.append('source', String(batch.source));
  form.append('session_id', sessionId);
  form.append('model', model);
  form.append('message', question);
  appendTextFileRange(form, /\.(?:csv|json)$/i.test(selected.name) ? 'row' : 'line', range);
  return streamSSEFromFormData('/api/chat/text-attachments', form, callbacks, signal);
}

export async function fetchSessions(): Promise<{ sessions: string[]; count: number }> {
  return apiRequest<{ sessions: string[]; count: number }>('/api/chat/sessions');
}

export async function clearSession(sessionId: string): Promise<{ deleted: string }> {
  return apiRequest<{ deleted: string }>(`/api/chat/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
}


export interface LocalImageAttachment {
  attachment_id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  available?: boolean;
  width?: number;
  height?: number;
}

export function localImageUrl(sessionId: string, imageId?: string): string {
  const base = `/api/chat/sessions/${encodeURIComponent(sessionId)}/images`;
  return imageId ? `${base}/${encodeURIComponent(imageId)}` : base;
}

export function uploadLocalImage(sessionId: string, file: File, signal: AbortSignal): Promise<LocalImageAttachment> {
  return apiRequest(`${localImageUrl(sessionId)}?filename=${encodeURIComponent(file.name)}`, {
    method: 'POST', body: file, signal, headers: { 'Content-Type': file.type || 'application/octet-stream' },
  });
}

export function fetchLocalImages(sessionId: string, signal?: AbortSignal): Promise<{ images: LocalImageAttachment[] }> {
  return apiRequest(localImageUrl(sessionId), { signal });
}

export function removeLocalImage(sessionId: string, imageId: string): Promise<{ removed: boolean }> {
  return apiRequest(localImageUrl(sessionId, imageId), { method: 'DELETE' });
}

interface SessionMessage {
  numeric_source_turn?: number;
  numeric_secondary_source_turn?: number;
  local_knowledge?: LocalKnowledgeResult;
  local_visual?: boolean;
  id?: string | null;
  role: 'system' | 'user' | 'assistant';
  content: string;
  created_at?: string | null;
  withheld?: boolean;
  turn?: LocalTurnState;
  response_state?: 'interrupted' | 'failed' | null;
  tool_events?: {type: 'tool_result'; tool: string; success: boolean; invocation_id: string}[];
  attachments?: LocalImageAttachment[];
}

export async function cancelLocalTurn(sessionId: string, turnId: string, attempt: number): Promise<LocalTurnState> {
  return apiRequest(`/api/chat/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/attempts/${attempt}/cancel`, {
    method: 'POST',
  });
}

export async function fetchSession(sessionId: string, signal?: AbortSignal): Promise<{session_id: string; title?: string | null; created_at?: string | null; updated_at?: string | null; tasks?: {task_id: string; status: string; approval_statuses: string[]}[]; messages: SessionMessage[]}> {
  return apiRequest(`/api/chat/sessions/${encodeURIComponent(sessionId)}`, { signal, cache: 'no-store' });
}

export async function renameSession(sessionId: string, title: string): Promise<{ title: string }> {
  return apiRequest(`/api/chat/sessions/${encodeURIComponent(sessionId)}/title`, {
    method: 'PATCH', body: JSON.stringify({ title }),
  });
}

export async function legacyExportAllowed(): Promise<{ allowed: boolean }> {
  return apiRequest('/api/chat/legacy-export-policy');
}

/** Ignore callbacks from a generation that is no longer the active request. */
export function guardChatCallbacks<T extends object>(callbacks: T, isActive: () => boolean): T {
  return new Proxy(callbacks, {
    get(target, property) {
      const callback = Reflect.get(target, property);
      if (typeof callback !== 'function') return callback;
      return (...args: any[]) => {
        if (isActive()) (callback as (...values: any[]) => void)(...args);
      };
    },
  });
}
