/**
 * frontend/src/components/chat/ChatView.tsx
 * ------------------------------------------
 * Main Chat & Agent Conversation Interface with Persistent Multi-Session History,
 * Visual Explanations (Mermaid, Callouts, Tables), and Resumable Workflows.
 */

import { sessionFetch } from '../../api/client';
import React, { useState, useRef, useCallback, useEffect } from 'react';
import type { ChatMessage, ImageAttachment, LocalWorkflowPreview, SourceReference, StreamChunkPayload, StreamErrorInfo, ToolEvent } from '../../types';
import { MessageList } from './MessageList';
import { ChatInput } from './ChatInput';
import { LocalKnowledgePanel } from './LocalKnowledgePanel';
import { LocalWorkflowSetup, type LocalHistoryView } from './LocalWorkflowSetup';
import { WorkflowTemplates } from './WorkflowTemplates';
import type { HistoricalTemplateContext, TemplateSource } from '../../api/workflows';
import type { CitationCue } from './EvidenceInspection';
import { LocalWorkflowActivity, type WorkflowAttempt } from './LocalWorkflowActivity';
import { LocalDraftPanel } from './LocalDraftPanel';
import { WorkflowClarification } from './WorkflowClarification';
import { useWorkbench } from '../../context/WorkbenchContext';
import {
  createSession, fetchSessions, streamChat, streamChatMultimodal, streamChatTextFile, streamChatTextFiles,
  cancelLocalTurn, guardChatCallbacks, previewLocalWorkflow, streamLocalClarification, type TextFileBatch, type TextFileLineRange,
  fetchLocalImages, localImageUrl, removeLocalImage, uploadLocalImage, uploadClarificationAttachment, type LocalImageAttachment,
} from '../../api/chat';
import { useAuth } from '../../context/AuthContext';
import { capabilityFor, chatDisabled, describeCapability, permitsCapability, modelInInventory } from '../../api/capabilities';
import { approveTaskStep, rejectTaskStep } from '../../api/tasks';
import { workflowRequestMessage } from '../../api/workflows';
import {
  ChatHistorySidebar, loadSession,
  type ChatSession,
} from './ChatHistorySidebar';
import { draftEvidenceOptions, draftRefinementIntent, isLocalDraftRequest, latestLocalUser, MAX_DRAFT_EVIDENCE_TURNS, needsWorkflowPreview, reconcileLocalSubmission, retryLocalSubmission, type LocalSubmission } from './localTurns';
import {
  Clock,
  Plus,
} from 'lucide-react';

function fileTurnError(message: string, info?: StreamErrorInfo): string {
  switch (info?.code) {
    case 'TEXT_FILE_REATTACH_REQUIRED':
      return 'Reattach the TXT, CSV or JSON sources and restate any previous filters or selections in your question.';
    case 'TEXT_SOURCE_REQUIRED':
    case 'TEXT_SOURCE_AMBIGUOUS':
    case 'TEXT_SOURCE_CONFLICT':
    case 'TEXT_SOURCE_INVALID':
      return message || 'Attach the files again and choose the sources needed for your question.';
    case 'TEXT_CROSS_SOURCE_UNSUPPORTED':
      return 'Attach TXT limits and CSV or JSON readings for a comparison, or ask about one source.';
    case 'TEXT_SOURCE_OPERATION_UNSUPPORTED':
      return 'Ask for a supported calculation or passage lookup on one attached source.';
    case 'TEXT_ATTACHMENTS_TOO_LARGE':
      return 'The combined files exceed 4 KiB. Attach smaller files.';
    case 'TEXT_FORM_TOO_LARGE':
      return 'The combined upload request is too large. Attach smaller files.';
    case 'TEXT_SOURCE_UNVERIFIED':
      return 'The result could not be matched to the selected sources. Attach the files again to retry.';
    case 'TEXT_WORKFLOW_STEP_FAILED':
    case 'TEXT_WORKFLOW_TIMEOUT':
      // The attachment runner exposes a public step description and verified summary.
      return message;
    case 'TEXT_WORKFLOW_LIMIT':
      return 'This analysis exceeds the step limit. Ask for a shorter workflow.';
    case 'MODEL_NOT_READY':
      return 'Check the selected text model in Models before trying again.';
    case 'CSV_HEADER_INVALID':
    case 'CSV_ROW_WIDTH':
    case 'CSV_INVALID':
    case 'CSV_EMPTY':
      return 'The CSV needs valid comma-delimited rows and unique headers. Check it and attach it again.';
    case 'JSON_DUPLICATE_KEY':
      return 'JSON keys must be unique in each object.';
    case 'JSON_INVALID':
    case 'JSON_SHAPE':
    case 'JSON_LIMIT':
    case 'JSON_AMBIGUOUS_FIELD':
    case 'JSON_NUMBER':
      return 'Check the JSON format, unique fields, and supported record and number limits.';
    case 'CSV_RANGE_INVALID':
    case 'TEXT_FILE_RANGE_INVALID':
      return 'Choose and preview a valid range before submitting.';
    case 'STREAM_CONNECTION_LOST':
      return 'The file analysis connection was interrupted. Reattach the file to try again.';
  }
  if (info?.status === 403) return 'You do not have access to file analysis in this session.';
  if (info?.status === 413) return 'The file exceeds the 2 KiB or decoded text limit.';
  if (info?.status === 415) return 'Choose a supported UTF-8 TXT, CSV or JSON file.';
  if (info?.status === 400 || info?.status === 422) return 'Check the file and selected range, then attach it again.';
  return 'We could not answer the file question. Reattach the file to try again.';
}

const draftEvidenceRejected = (failure: { status?: number; code?: string } | undefined) =>
  failure?.status === 409 && failure.code === 'LOCAL_DRAFT_EVIDENCE';

function fileAttachmentMime(filename: string) {
  const name = filename.toLowerCase();
  return name.endsWith('.json') ? 'application/json' : name.endsWith('.csv') ? 'text/csv' : 'text/plain';
}

function matchesComparisonSources(batch: TextFileBatch, sources: NonNullable<StreamChunkPayload['file_sources']>): boolean {
  if (!Array.isArray(sources) || sources.length !== 2) return false;
  const [limits, measurements] = sources;
  if (limits?.role !== 'limits' || limits.mime_type !== 'text/plain' ||
      measurements?.role !== 'measurements' ||
      !['text/csv', 'application/json'].includes(measurements.mime_type) ||
      measurements.attachment_id !== 'source-' + batch.source) return false;
  const number = /^source-([1-3])$/.exec(limits.attachment_id);
  if (!number || Number(number[1]) === batch.source) return false;
  const txt = batch.files[Number(number[1]) - 1];
  const table = batch.files[batch.source - 1];
  return Boolean(txt && txt.name.toLowerCase().endsWith('.txt') && txt.name === limits.filename &&
    txt.size === limits.size_bytes && table && fileAttachmentMime(table.name) === measurements.mime_type &&
    table.name === measurements.filename && table.size === measurements.size_bytes);
}

export const ChatView: React.FC = () => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState<boolean>(false);
  const [historyView, setHistoryView] = useState<LocalHistoryView | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [sessionTitle, setSessionTitle] = useState<string>('New Conversation');
  const [sessionCount, setSessionCount] = useState<number>(0);

  const abortControllerRef = useRef<AbortController | null>(null);
  const selectionVersion = useRef(0);
  const creating = useRef<AbortController | null>(null);
  const restorePending = useRef(false);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [draftRevision, setDraftRevision] = useState(0);
  const [restoring, setRestoring] = useState(false);
  const [localNotice, setLocalNotice] = useState('');
  const [localAccepted, setLocalAccepted] = useState(false);
  const [localStopping, setLocalStopping] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [localImages, setLocalImages] = useState<{ session: string; files: LocalImageAttachment[] }>();
  const [selectedImage, setSelectedImage] = useState<{ session: string; id: string }>();
  const [imagesRevision, setImagesRevision] = useState(0);
  const [removingImage, setRemovingImage] = useState(false);
  const [draftEvidence, setDraftEvidence] = useState<string[]>([]);
  const [draftTarget, setDraftTarget] = useState<LocalSubmission['draft_target']>();
  const [draftsRefresh, setDraftsRefresh] = useState(0);
  const [workflowReview, setWorkflowReview] = useState<{
    command: LocalSubmission; preview?: LocalWorkflowPreview; stale?: boolean; evidenceRejected?: boolean; error?: string;
  }>();
  const [clarificationUpload, setClarificationUpload] = useState<{ file: File; error?: string }>();
  const clarificationTransfer = useRef<AbortController | null>(null);
  const pendingLocal = useRef<LocalSubmission | null>(null);
  const sendingLocal = useRef<LocalSubmission | null>(null);
  const historyRequest = useRef(0);
  const sourceRevision = useRef(0);
  const attachmentUrls = useRef<Set<string>>(new Set());
  const releaseAttachmentUrls = useCallback(() => {
    for (const url of attachmentUrls.current) URL.revokeObjectURL(url);
    attachmentUrls.current.clear();
  }, []);
  useEffect(() => releaseAttachmentUrls, [releaseAttachmentUrls]);
  const { user, refreshUser } = useAuth();
  const selectionKey = `sovereign-active-conversation:${user?.id || ''}`;
  const { selectedModel, selectedVisionModel, addToast, capabilities, runProfile, historyRetention, isCheckingHealth } = useWorkbench();
  const local = (runProfile ?? capabilities?.run_profile) === 'local_dev';
  const evidenceOptions = local ? draftEvidenceOptions(messages) : [];
  const evidenceByReply = new Map(evidenceOptions.map(option => [option.messageId, option.id]));
  const availableEvidence = new Set(evidenceByReply.values());
  const draftEvidenceUnavailable = draftEvidence.some(id => !availableEvidence.has(id));
  const previewEvidenceUnavailable = workflowReview?.command.draft_turn_ids?.some(id => !availableEvidence.has(id));
  const draftPanelVersion = selectionVersion.current;
  const openDraftEvidence = () => {
    if (selectionVersion.current !== draftPanelVersion) return;
    const panel = document.getElementById('local-draft-panel') as HTMLDetailsElement | null;
    if (panel) { panel.open = true; panel.querySelector('summary')?.focus(); }
  };
  const [knowledgeActive, setKnowledgeActive] = useState(false);
  const [knowledgeSelection, setKnowledgeSelection] = useState<string[] | null>(null);
  const [usableKnowledgeSources, setUsableKnowledgeSources] = useState<string[]>();
  const knowledgeAvailable = capabilities?.local_knowledge?.available === true;
  const savedImages = localImages?.session === activeSessionId ? localImages?.files ?? [] : [];
  const reusedImageId = selectedImage?.session === activeSessionId ? selectedImage?.id : undefined;
  const knowledgeProblem = !knowledgeAvailable ? 'Local knowledge is unavailable. Use general chat or check availability again.'
    : !usableKnowledgeSources ? 'Check the source list in Local knowledge before sending.'
      : usableKnowledgeSources.length === 0 ? 'No usable local sources. Register a file in Local knowledge or use general chat.'
        : knowledgeSelection?.length === 0 ? 'Choose at least one registered local source.'
          : knowledgeSelection?.some(id => !usableKnowledgeSources.includes(id))
            ? 'A selected source is unavailable. Review your selection in Local knowledge.' : undefined;
  const getTurnContext = useCallback((text: string, image?: File) => {
    const isDraft = local && isLocalDraftRequest(text);
    const refinement = local && !isDraft ? draftRefinementIntent(text) || (draftTarget ? 'edit' : undefined) : undefined;
    const useDraftHistory = isDraft && draftEvidence.length > 0 && !image && !reusedImageId &&
      /^\s*(?:please\s+)?(?:create|draft|prepare|make|generate|write|build)\b/i.test(text);
    const visualQuestion = !refinement && Boolean(image || reusedImageId);
    const knowledgeForTurn = knowledgeActive && !useDraftHistory && (!visualQuestion || isDraft) &&
      (!refinement || refinement === 'sources');
    return { isDraft, refinement, useDraftHistory, visualQuestion, knowledgeForTurn };
  }, [local, draftTarget, draftEvidence.length, reusedImageId, knowledgeActive]);
  const lastLocalUser = local ? latestLocalUser(messages) : undefined;
  const localRunning = lastLocalUser?.localTurn?.state === 'running';
  const clarification = lastLocalUser?.localTurn?.clarification;
  const modelSelection = useRef({ selectedModel, selectedVisionModel, capabilities });
  const approvalsAllowed = permitsCapability(capabilities, 'approval_resume');
  const textDisabled = chatDisabled(capabilities, false, selectedModel);
  const imageDisabled = chatDisabled(capabilities, true, selectedVisionModel) || (!local && textDisabled);
  const chatStatus = capabilityFor(capabilities, capabilities ? 'chat' : 'backend', !isCheckingHealth);
  const imageStatus = capabilityFor(capabilities, 'multimodal', !isCheckingHealth);
  const selectedModelMissing = capabilities?.capabilities?.ollama?.state === 'available' &&
    selectedModel !== capabilities.models.default_chat.id &&
    !modelInInventory(capabilities, selectedModel);

  // Conversation contents are owned and persisted by the server.
  const updateSessionCount = useCallback(() => {
    setHistoryRevision(value => value + 1);
    void fetchSessions().then(result => setSessionCount(result.count)).catch(() => {});
  }, []);
  const clearLocalObservation = useCallback(() => {
    historyRequest.current++;
    clarificationTransfer.current?.abort();
    clarificationTransfer.current = null;
    setClarificationUpload(undefined);
    pendingLocal.current = null;
    sendingLocal.current = null;
    setLocalNotice('');
    setLocalAccepted(false);
    setLocalStopping(false);
    setDraftEvidence([]);
    setDraftTarget(undefined);
    setWorkflowReview(undefined);
    setUploadingImage(false);
    setSelectedImage(undefined);
  }, []);
  const clearConversation = useCallback(() => {
    selectionVersion.current++;
    restorePending.current = false;
    creating.current?.abort();
    creating.current = null;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    clearLocalObservation();
    releaseAttachmentUrls();
    setDraftRevision(revision => revision + 1);
    setRestoring(false);
    setHistoryView(null);
    setActiveSessionId('');
    setSessionTitle('New Conversation');
    setMessages([]);
    sessionStorage.removeItem(selectionKey);
    setIsStreaming(false);
  }, [clearLocalObservation, releaseAttachmentUrls, selectionKey]);
  const handleSessionExpired = useCallback(() => {
    clearConversation();
    addToast('info', 'Your session has expired. Sign in again to continue.');
    void refreshUser();
  }, [clearConversation, addToast, refreshUser]);

  const refreshLocalHistory = useCallback(async (id: string, version = selectionVersion.current,
    expected?: Pick<LocalSubmission, 'turn_id' | 'attempt'> & { admissionRejected?: boolean }) => {
    const request = ++historyRequest.current;
    const isCurrent = () => selectionVersion.current === version && historyRequest.current === request;
    try {
      const session = await loadSession(id);
      if (!isCurrent()) return;
      pendingLocal.current = reconcileLocalSubmission(session.messages, pendingLocal.current);
      setMessages(session.messages);
      setSessionTitle(session.title);
      const saved = expected && session.messages.find(message =>
        message.role === 'user' && !message.withheld && message.id === expected.turn_id)?.localTurn;
      if (expected && saved && saved.attempt > expected.attempt) {
        addToast('info', 'History shows a newer attempt. The earlier attempt’s final outcome is unconfirmed.');
      }
      setLocalNotice(pendingLocal.current ? 'The server has not confirmed this submission. The final outcome is unknown.'
        : expected && !expected.admissionRejected && (!saved || saved.attempt < expected.attempt)
          ? 'Saved recovery information for this attempt is unavailable. Its final outcome is unknown.' : '');
      return session;
    } catch (error) {
      if (!isCurrent()) return;
      const status = (error as {status?: number})?.status;
      if (status === 401) {
        handleSessionExpired();
      } else if (status === 403 || status === 404) {
        clearConversation();
        updateSessionCount();
        addToast('info', 'This conversation is no longer available.');
      } else {
        setLocalNotice(expected && !expected.admissionRejected
          ? 'Conversation history is unavailable. The final outcome of this attempt is unconfirmed. Refresh when the connection returns.'
          : 'Conversation history is unavailable. Refresh it when the connection returns.');
        // A preview from a broken stream cannot be treated as a final message.
        setMessages(previous => previous.filter(message => !message.isStreaming && !message.localPreview));
      }
    }
  }, [addToast, clearConversation, handleSessionExpired, updateSessionCount]);

  const uploadWorkflowFile = async (file: File) => {
    if (!activeSessionId || !lastLocalUser || !clarification || clarificationTransfer.current
        || (clarification.reason !== 'sources' && clarification.reason !== 'image')) return;
    const version = selectionVersion.current;
    const turn = { session_id: activeSessionId, turn_id: lastLocalUser.id };
    const revision = clarification.revision;
    const controller = new AbortController();
    clarificationTransfer.current = controller;
    setClarificationUpload({ file });
    const current = () => selectionVersion.current === version && clarificationTransfer.current === controller;
    try {
      const result = await uploadClarificationAttachment(turn, revision,
        clarification.reason === 'sources' ? 'document' : 'image', file, controller.signal);
      if (!current()) return;
      setMessages(previous => previous.map(message => message.id === turn.turn_id
        && message.localTurn?.clarification?.revision === revision ? { ...message, localTurn: result.turn } : message));
      setClarificationUpload(undefined);
    } catch (error) {
      if (!current()) return;
      if ((error as { status?: number })?.status === 401) {
        handleSessionExpired();
        return;
      }
      // A lost acknowledgement can leave a registered choice in the paused turn.
      const history = await refreshLocalHistory(turn.session_id, version);
      if (!current()) return;
      const observed = history?.messages.find(message => message.id === turn.turn_id)?.localTurn;
      if (observed && observed.clarification?.revision !== revision) {
        setClarificationUpload(undefined);
      } else {
        setClarificationUpload({ file, error: controller.signal.aborted ? 'Upload cancelled.'
          : workflowRequestMessage(error, 'The file could not be uploaded.') });
      }
    } finally {
      if (current()) clarificationTransfer.current = null;
    }
  };

  const invalidateLocalEvidence = useCallback(() => {
    sourceRevision.current++;
    historyRequest.current++;
    setDraftsRefresh(previous => previous + 1);
    setMessages(previous => previous.map(message => message.localKnowledge ? {
      ...message, content: '', withheld: true, localKnowledge: { state: 'unavailable', citations: [] },
    } : message));
  }, []);

  const refreshAfterSourceChange = useCallback(() => {
    invalidateLocalEvidence();
    if (activeSessionId && !abortControllerRef.current) void refreshLocalHistory(activeSessionId);
  }, [activeSessionId, invalidateLocalEvidence, refreshLocalHistory]);

  const runLocalSubmission = useCallback(async (command: LocalSubmission,
    reply?: { revision: number; selection: string[]; usesImage: boolean }, reviewed?: LocalWorkflowPreview) => {
    if (abortControllerRef.current) return;
    const version = selectionVersion.current;
    const controller = new AbortController();
    const previewId = `preview-${command.turn_id}`;
    let evidenceRejected = false;
    let admissionRejected = false;
    let accepted = false;
    const current = () => version === selectionVersion.current && abortControllerRef.current === controller;
    historyRequest.current++;
    abortControllerRef.current = controller;
    sendingLocal.current = command;
    pendingLocal.current = command;
    setReviewedWorkflow(undefined);
    setDraftReviewAttempt(undefined);
    setWorkflowReview(undefined);
    setLocalNotice('');
    setLocalAccepted(false);
    setIsStreaming(true);
    setMessages(previous => [
      ...previous.filter(message => message.id !== command.turn_id && message.id !== previewId),
      { id: command.turn_id, role: 'user', content: command.message, timestamp: new Date().toLocaleTimeString() },
      { id: previewId, role: 'assistant', content: '', timestamp: '', model_used: command.model,
        isStreaming: true, localPreview: true, localPreviewAttempt: command.attempt },
    ]);
    const recordStage = (stage: NonNullable<ChatMessage['localActivity']>[number]) => {
      setMessages(previous => previous.map(message => {
        if (message.id !== previewId) return message;
        const activity = message.localActivity ?? [];
        const recorded = activity.some(item => item.stage === stage.stage && item.tool === stage.tool);
        return { ...message, localActivity: recorded ? activity : [...activity, stage],
          ...(stage.stage === 'accepted' ? {} : { localAgentStatus: stage.stage, localSelectedTool: stage.tool }) };
      }));
    };
    try {
      const callbacks = guardChatCallbacks({
        onAccepted: () => { accepted = true; setLocalAccepted(true); recordStage({ stage: 'accepted' }); },
        onAgentStatus: (status: string, tool?: string) => {
          if (status !== 'planning' && status !== 'tool_selected' && status !== 'analyzing_image' && status !== 'awaiting_model' &&
              status !== 'drafting' && status !== 'retrieving_evidence' && status !== 'comparing_evidence') return;
          const localSelectedTool = tool === 'calculator' || tool === 'unit_conversion' ? tool : undefined;
          recordStage({ stage: status, tool: localSelectedTool });
        },
        onToolEvent: (event: ToolEvent) => setMessages(previous => previous.map(message =>
          message.id === previewId ? { ...message, toolEvents: [...(message.toolEvents ?? []), event] } : message)),
        onDelta: (delta: string) => setMessages(previous => previous.map(message =>
          message.id === previewId ? { ...message, content: message.content + delta } : message)),
        onSources: () => {},
        onDone: () => {},
        onError: (message: string, info?: StreamErrorInfo) => {
          if (info?.status === 401) handleSessionExpired();
          if (command.workflow_template && !accepted && [403, 404, 409, 422, 503].includes(info?.status ?? 0) &&
              info?.code !== 'TURN_RUNNING') {
            admissionRejected = true;
            pendingLocal.current = null;
            addToast('info', message);
          }
          if (draftEvidenceRejected(info)) {
            evidenceRejected = true;
            pendingLocal.current = null;
            invalidateLocalEvidence();
            setWorkflowReview({ command, evidenceRejected: true });
            return;
          }
          if (info?.status && (reply || ['LOCAL_KNOWLEDGE_SOURCE_UNAVAILABLE', 'LOCAL_KNOWLEDGE_CHANGED',
            'LOCAL_KNOWLEDGE_QUESTION', 'LOCAL_IMAGE_UNAVAILABLE', 'LOCAL_VISION_BUSY',
            'LOCAL_IMAGE_REQUIRED', 'LOCAL_IMAGE_AMBIGUOUS', 'LOCAL_IMAGE_REQUEST_INVALID',
            'LOCAL_DRAFT_REQUEST', 'LOCAL_DRAFT_EVIDENCE', 'LOCAL_DRAFT_TARGET_REQUIRED',
            'TURN_CONFLICT', 'LOCAL_WORKFLOW_PREVIEW_CHANGED'].includes(info.code ?? ''))) {
            pendingLocal.current = null;
            addToast('info', message);
            if (info.code === 'LOCAL_WORKFLOW_PREVIEW_CHANGED' && reviewed) {
              setWorkflowReview({ command, preview: reviewed, stale: true });
            }
          }
          // Even an error can race a completed write. History decides the outcome.
        },
      }, current);
      if (reply) await streamLocalClarification(command, reply, callbacks, controller.signal);
      else {
        const { model, ...submission } = command;
        await streamChat(command.workflow_template ? submission : { ...submission, model }, callbacks, controller.signal);
      }
    } catch {
      // Network errors are reconciled by the same read-only history request.
    } finally {
      if (current()) {
        setMessages(previous => previous.map(message => message.id === previewId
          ? { ...message, content: '', isStreaming: false, checkingLocalOutcome: true } : message));
        setLocalNotice('Checking server-owned conversation history…');
        const beforeRead = sourceRevision.current;
        await refreshLocalHistory(command.session_id, version, evidenceRejected ? undefined : {
          turn_id: command.turn_id, attempt: command.attempt, admissionRejected,
        });
        if (current()) {
          abortControllerRef.current = null;
          sendingLocal.current = null;
          setLocalAccepted(false);
          setIsStreaming(false);
          updateSessionCount();
          if (sourceRevision.current !== beforeRead) void refreshLocalHistory(command.session_id, version);
        }
      }
    }
  }, [addToast, handleSessionExpired, invalidateLocalEvidence, refreshLocalHistory, updateSessionCount]);

  const reviewLocalWorkflow = useCallback(async (command: LocalSubmission) => {
    if (abortControllerRef.current) return;
    const version = selectionVersion.current;
    const evidenceVersion = sourceRevision.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setWorkflowReview({ command });
    setIsStreaming(true);
    try {
      const preview = await previewLocalWorkflow(command, controller.signal);
      if (selectionVersion.current === version && !controller.signal.aborted) setWorkflowReview({ command, preview });
    } catch (error) {
      if (selectionVersion.current === version && !controller.signal.aborted) {
        const failure = error as { status?: number; code?: string } | undefined;
        if (failure?.status === 401) handleSessionExpired();
        else if (draftEvidenceRejected(failure)) {
          invalidateLocalEvidence();
          setWorkflowReview({ command, evidenceRejected: true });
        }
        else setWorkflowReview({ command, error: workflowRequestMessage(error, 'The task preview could not be loaded.') });
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsStreaming(false);
        if (selectionVersion.current === version && sourceRevision.current !== evidenceVersion) {
          void refreshLocalHistory(command.session_id, version);
        }
      }
    }
  }, [handleSessionExpired, invalidateLocalEvidence, refreshLocalHistory]);

  useEffect(() => {
    updateSessionCount();
    return () => {
      selectionVersion.current++;
      creating.current?.abort();
      creating.current = null;
      abortControllerRef.current?.abort();
      clarificationTransfer.current?.abort();
    };
  }, [updateSessionCount]);
  useEffect(() => {
    const saved = sessionStorage.getItem(selectionKey);
    if (!saved || !user?.id) return;
    const version = selectionVersion.current;
    const sourceVersion = sourceRevision.current;
    restorePending.current = true;
    setRestoring(true);
    void loadSession(saved).then(session => {
      if (selectionVersion.current !== version) return;
      setActiveSessionId(session.id);
      setSessionTitle(session.title);
      if (sourceVersion !== sourceRevision.current) return refreshLocalHistory(session.id, version);
      setMessages(session.messages);
    }).catch((error) => {
      if (selectionVersion.current !== version) return;
      const status = (error as {status?: number})?.status;
      if (status === 401 || status === 403 || status === 404) {
        sessionStorage.removeItem(selectionKey);
        addToast('info', 'The previous conversation is unavailable.');
      } else {
        setActiveSessionId(saved);
        setLocalNotice('Conversation history is unavailable. Refresh it when the connection returns.');
      }
    }).finally(() => { if (selectionVersion.current === version) { restorePending.current = false; setRestoring(false); } });
    return () => { selectionVersion.current++; };
  }, [selectionKey, user?.id]);
  useEffect(() => {
    if (!user?.id || restoring || restorePending.current) return;
    if (activeSessionId) sessionStorage.setItem(selectionKey, activeSessionId);
    else sessionStorage.removeItem(selectionKey);
  }, [activeSessionId, selectionKey, restoring, user?.id]);

  const persistSession = useCallback((_messages: ChatMessage[], _title?: string) => {
    // Server-side chat handling persists messages; browser history is quarantined.
  }, []);

  const handleApproveRef = useRef<(taskId: string) => Promise<void>>(async () => {});
  const handleRejectRef = useRef<(taskId: string) => Promise<void>>(async () => {});

  /**
   * Core message sender — handles text-only, multimodal, and agent planning paths.
   */
  const handleSendMessage = useCallback(
    async (text: string, image?: File, textFile?: File, lineRange?: TextFileLineRange, batch?: TextFileBatch) => {
      if (!text.trim() || isStreaming || abortControllerRef.current || restoring || creating.current ||
          (local && (localRunning || clarification || workflowReview || localNotice || pendingLocal.current || localStopping))) return;
      const { isDraft, refinement, useDraftHistory, visualQuestion, knowledgeForTurn } = getTurnContext(text, image);
      if (draftEvidenceUnavailable && (useDraftHistory || refinement === 'evidence')) {
        addToast('info', 'Review unavailable evidence in Drafts before sending.');
        return;
      }
      if (refinement && image) {
        addToast('info', 'Analyze the image in chat first. Then select its completed observations in Drafts.');
        return;
      }
      if (local && knowledgeForTurn && knowledgeProblem) {
        addToast('info', knowledgeProblem);
        return;
      }
      if (textFile && capabilities?.text_file_understanding !== true) {
        addToast('info', 'Text-file questions require the authenticated local chat-only profile.');
        return;
      }
      const textReady = local || !chatDisabled(capabilities, false, selectedModel);
      if (!textReady || (visualQuestion && chatDisabled(capabilities, true, selectedVisionModel))) {
        addToast('info', describeCapability(textReady ? imageStatus : chatStatus));
        return;
      }

      // Natural language approval / rejection interception when an approval is pending
      const activePendingMsg = messages.slice().reverse().find(
        (m) => m.pendingApproval && m.pendingApproval.status === 'pending'
      );
      const pendingApproval = activePendingMsg?.pendingApproval;

      if (!image && !textFile && pendingApproval) {
        const cleanText = text.trim().toLowerCase().replace(/^[^\w]+|[^\w]+$/g, '');
        const isApproval = /^(yes(\s+approve)?|approve[d]?|proceed|continue|confirm)$/i.test(cleanText);
        const isRejection = /^(no|reject(ed)?|deny|denied|cancel(led)?)$/i.test(cleanText);

        if ((isApproval || isRejection) && !approvalsAllowed) {
          addToast('info', 'Task approval and resume are blocked while task authorization cannot be safely revalidated.');
          return;
        }

        if (isApproval) {
          const userTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const userMsg: ChatMessage = {
            id: 'msg_' + Math.random().toString(36).substring(2, 9),
            role: 'user',
            content: text,
            timestamp: userTimestamp,
          };
          setMessages((prev) => [...prev, userMsg]);
          handleApproveRef.current(pendingApproval.task_id);
          return;
        } else if (isRejection) {
          const userTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const userMsg: ChatMessage = {
            id: 'msg_' + Math.random().toString(36).substring(2, 9),
            role: 'user',
            content: text,
            timestamp: userTimestamp,
          };
          setMessages((prev) => [...prev, userMsg]);
          handleRejectRef.current(pendingApproval.task_id);
          return;
        }
      }

      let sessionId = activeSessionId;
      if (!sessionId) {
        const version = selectionVersion.current;
        const creation = new AbortController();
        creating.current = creation;
        setIsStreaming(true);
        try {
          const created = await createSession(creation.signal);
          if (creation.signal.aborted || selectionVersion.current !== version) return;
          sessionId = created.session_id;
          setActiveSessionId(sessionId);
          updateSessionCount();
          const current = modelSelection.current;
          if (current.selectedModel !== selectedModel ||
              (!local && chatDisabled(current.capabilities, false, selectedModel)) ||
              (image && (current.selectedVisionModel !== selectedVisionModel ||
                chatDisabled(current.capabilities, true, selectedVisionModel))) ||
              (textFile && current.capabilities?.text_file_understanding !== true)) {
            setIsStreaming(false);
            addToast('info', image || textFile ? 'Check the selected models and attach the file again.' :
              'Check the selected chat model and send your message again.');
            return;
          }
        } catch {
          if (!creation.signal.aborted && selectionVersion.current === version) {
            setIsStreaming(false);
            addToast('error', 'Conversation could not be created. Please try again.');
          }
          return;
        } finally {
          if (creating.current === creation) creating.current = null;
        }
      }
      if (local) {
        let imageId = refinement ? undefined : reusedImageId;
        if (image) {
          const controller = new AbortController();
          const version = selectionVersion.current;
          abortControllerRef.current = controller;
          setUploadingImage(true);
          setIsStreaming(true);
          try {
            imageId = (await uploadLocalImage(sessionId, image, controller.signal)).attachment_id;
            if (controller.signal.aborted || selectionVersion.current !== version) return;
          } catch (error) {
            if (!controller.signal.aborted && selectionVersion.current === version) {
              if ((error as {status?: number})?.status === 401) handleSessionExpired();
              else addToast('error', error instanceof Error ? error.message : 'Local image upload failed.');
            }
            return;
          } finally {
            if (abortControllerRef.current === controller) {
              abortControllerRef.current = null;
              setUploadingImage(false);
              setIsStreaming(false);
              setImagesRevision(previous => previous + 1);
            }
          }
        }
        const explicitlyScoped = /^\s*(?:according to|from|using|use)\s+(?:(?:my|the|our|your)\s+)?(?:registered\s+)?local\s+(?:knowledge(?:\s+sources)?|sources)\b/i.test(text);
        const scopedDraft = isDraft && knowledgeForTurn && !knowledgeSelection && !imageId &&
          /^(?:please\s+)?(?:create|draft|prepare|make|generate|write|build)\b/i.test(text.trim());
        const question = scopedDraft ? `Use my selected documents to ${text.trim()}` :
          knowledgeForTurn && !explicitlyScoped && !isDraft && !refinement ? `According to my local sources, ${text}` : text;
        setSelectedImage(undefined);
        const command: LocalSubmission = {
          session_id: sessionId, turn_id: crypto.randomUUID(), attempt: 1, message: question,
          model: imageId ? selectedVisionModel : selectedModel,
          ...(imageId ? { image_id: imageId } : {}),
          ...(useDraftHistory || (refinement === 'evidence' && draftEvidence.length) ? { draft_turn_ids: draftEvidence } : {}),
          ...(knowledgeForTurn && knowledgeSelection ? { knowledge_source_ids: knowledgeSelection } : {}),
          ...(refinement && draftTarget ? { draft_target: draftTarget } : {}),
        };
        if (!refinement && needsWorkflowPreview(text, knowledgeForTurn)) await reviewLocalWorkflow(command);
        else await runLocalSubmission(command);
        return;
      }
      const userTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      let userAttachments: ImageAttachment[] | undefined;
      if (image) {
        const objectUrl = URL.createObjectURL(image);
        attachmentUrls.current.add(objectUrl);
        userAttachments = [
          {
            id: `local_${Math.random().toString(36).substring(2, 9)}`,
            filename: image.name,
            mimeType: image.type,
            sizeBytes: image.size,
            objectUrl,
          },
        ];
      } else if (textFile) {
        userAttachments = (batch?.files ?? [textFile]).map((file, index) => ({
          id: `local_${Math.random().toString(36).slice(2)}`,
          filename: file.name, mimeType: fileAttachmentMime(file.name),
          sizeBytes: file.size, sourceNumber: batch ? index + 1 : undefined,
        }));
      }

      const userMsg: ChatMessage = {
        id: 'msg_' + Math.random().toString(36).substring(2, 9),
        role: 'user',
        content: text,
        timestamp: userTimestamp,
        attachments: userAttachments,
      };

      const assistantId = 'asst_' + Math.random().toString(36).substring(2, 9);
      const assistantMsg: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        model_used: textFile ? undefined : selectedModel,
        sources: [],
        toolEvents: [],
        isStreaming: true,
        imageProgress: image ? 'uploading' : undefined,
        textFileAnswer: Boolean(textFile),
        fileName: textFile?.name,
      };

      // Determine smart title from first user query
      let currentTitle = sessionTitle;
      if (sessionTitle === 'New Conversation' && messages.length === 0 && !textFile) {
        currentTitle = text.slice(0, 38).trim() + (text.length > 38 ? '…' : '');
        setSessionTitle(currentTitle);
      }

      const updatedWithUser = [...messages, userMsg, assistantMsg];
      setMessages(updatedWithUser);
      setIsStreaming(true);

      // Persist snapshot with user message
      persistSession(updatedWithUser, currentTitle);

      const controller = new AbortController();
      abortControllerRef.current = controller;
      let taskCompletionReported = false;
      let batchAnswer = '';
      let comparisonPlanned = false;

      const callbacks = {
        onDelta: (delta: string) => {
          if (batch) {
            batchAnswer += delta;
            return;
          }
          setMessages((prev) => {
            const next = prev.map((msg) =>
              msg.id === assistantId
                ? { ...msg, content: msg.content + delta, isStreaming: true }
                : msg
            );
            return next;
          });
        },
        onSources: (sources: SourceReference[]) => {
          if (textFile) return;
          setMessages((prev) =>
            prev.map((msg) => (msg.id === assistantId ? { ...msg, sources } : msg))
          );
        },
        onToolEvent: (event: ToolEvent) => {
          if (textFile) return;
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === assistantId
                ? { ...msg, toolEvents: [...(msg.toolEvents || []), event] }
                : msg
            )
          );
        },
        onAgentStatus: (status: string) => {
          if (status === 'planning' || status === 'executing') {
            setMessages(prev => prev.map(msg => msg.id === assistantId
              ? { ...msg, workflowStatus: status } : msg));
          }
          if (image && (status === 'analyzing_image' || status === 'reasoning')) {
            setMessages(prev => prev.map(msg => msg.id === assistantId
              ? { ...msg, imageProgress: status } : msg));
          }
        },
        onPlanCreated: (planData: StreamChunkPayload) => {
          if (textFile && (planData.task_id || !Array.isArray(planData.plan?.steps) || !planData.plan.steps.length)) return;
          if (batch && (planData.plan?.objective === 'Compare TXT limits with CSV readings' ||
                        planData.plan?.objective === 'Compare TXT limits with JSON readings')) {
            comparisonPlanned = true;
          }
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === assistantId
                ? {
                    ...msg,
                    workflowStatus: 'executing',
                    plan: {
                      taskId: planData.task_id,
                      objective: planData.plan?.objective || '',
                      steps: planData.plan?.steps || [],
                    },
                  }
                : msg
            )
          );
        },
        onPlanStep: (stepData: StreamChunkPayload) => {
          setMessages((prev) =>
            prev.map((msg) => {
              if (msg.id !== assistantId || !msg.plan) return msg;
              const updatedSteps = msg.plan.steps.map((s) => {
                if (s.id === stepData.step_id) {
                  return {
                    ...s,
                    status: stepData.status || s.status,
                    description: stepData.description || s.description,
                    summary: stepData.status === 'completed' ? stepData.summary ?? s.summary : s.summary,
                  };
                }
                return s;
              });
              return {
                ...msg,
                plan: {
                  ...msg.plan,
                  steps: updatedSteps,
                },
              };
            })
          );
        },
        onApprovalRequired: (approvalData: any) => {
          if (textFile) return;
          setMessages((prev) => {
            const next = prev.map((msg) =>
              msg.id === assistantId
                ? {
                    ...msg,
                    isStreaming: true,
                    workflowStatus: 'awaiting_approval' as const,
                    pendingApproval: {
                      approval_id: approvalData.approval_id,
                      task_id: approvalData.task_id,
                      step_id: approvalData.step_id,
                      tool_name: approvalData.tool_name,
                      arguments_hash: approvalData.arguments_hash || '',
                      risk_level: approvalData.risk_level || 'high',
                      reason: approvalData.reason || '',
                      status: 'pending',
                      created_at: new Date().toISOString(),
                      expires_at: approvalData.expires_at || '',
                    },
                  }
                : msg
            );
            persistSession(next, currentTitle);
            return next;
          });
          addToast('info', 'A workflow step requires approval.');
        },
        onApprovalResolved: (_status: string) => {
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === assistantId
                ? {
                    ...msg,
                    pendingApproval: undefined,
                  }
                : msg
            )
          );
        },
        onTaskStatus: (status: string, _taskId: string) => {
          if (status === 'task_completed') {
            taskCompletionReported = true;
            return;
          }
          const states = { task_started: 'planning',
            task_failed: 'failed', task_cancelled: 'cancelled' } as const;
          if (status === 'task_failed' || status === 'task_cancelled') taskCompletionReported = false;
          const nextStatus = states[status as keyof typeof states];
          if (nextStatus) setMessages(prev => prev.map(msg => msg.id === assistantId
            ? { ...msg, workflowStatus: nextStatus,
                ...((status === 'task_failed' || status === 'task_cancelled') ? { isStreaming: false } : {}) } : msg));
          if (status === 'task_failed' || status === 'task_cancelled') {
            setIsStreaming(false);
            updateSessionCount();
          }
          // Successful task events can precede the final text and done event.
        },
        onDone: (returnedSessionId: string, modelUsed: string, attachment?: StreamChunkPayload['attachment'],
          fileSources?: StreamChunkPayload['file_sources']) => {
          if (batch) {
            const selected = batch.files[batch.source - 1];
            if (!batchAnswer.trim() || returnedSessionId !== sessionId || attachment?.attachment_id !== 'source-' + batch.source ||
                attachment.filename !== selected.name || attachment.size_bytes !== selected.size ||
                attachment.mime_type !== fileAttachmentMime(selected.name) ||
                (comparisonPlanned && fileSources === undefined) ||
                (fileSources !== undefined && (modelUsed !== 'Deterministic file analysis' ||
                  !matchesComparisonSources(batch, fileSources)))) {
              callbacks.onError('', { code: 'TEXT_SOURCE_UNVERIFIED' });
              return;
            }
          }
          setMessages((prev) => {
            const next = prev.map((msg) =>
              msg.id === assistantId
                ? { ...msg, isStreaming: false, model_used: modelUsed || (textFile ? undefined : selectedModel),
                    ...(batch ? { content: batchAnswer, fileSource: batch.source, fileSources } : {}),
                    ...(taskCompletionReported && !msg.pendingApproval ? { workflowStatus: 'completed' as const } : {}) }
                : msg
            );
            persistSession(next, currentTitle);
            return next;
          });
          setIsStreaming(false);
          updateSessionCount();
        },
        onError: (errorText: string, info?: StreamErrorInfo) => {
          if (info?.status === 401 || info?.code === 'TEXT_FILE_AUTH_CHANGED') {
            handleSessionExpired();
            return;
          }
          if (errorText === 'Conversation unavailable' || errorText === 'Conversation not found' ||
              info?.code === 'CONVERSATION_UNAVAILABLE' || (textFile && info?.status === 404)) {
            clearConversation();
            updateSessionCount();
            addToast('error', 'This conversation is no longer available.');
            return;
          }
          const publicError = textFile || info?.code === 'TEXT_FILE_REATTACH_REQUIRED'
            ? fileTurnError(errorText, info)
            : info?.code === 'STREAM_CONNECTION_LOST' ? 'Response interrupted before completion.' : errorText;
          setMessages((prev) => {
            const next = prev.map((msg) =>
              msg.id === assistantId
                ? { ...msg, errorMessage: publicError, error: true, isStreaming: false,
                    ...(info?.code === 'STREAM_CONNECTION_LOST' ? { clientInterrupted: true } : {}),
                    ...(info?.code === 'TEXT_SOURCE_UNVERIFIED' ? { plan: undefined } : {}),
                    ...(msg.plan?.steps.some(step => step.status === 'failed') && textFile
                      ? { workflowStatus: 'failed' as const }
                      : msg.workflowStatus === 'planning' || msg.workflowStatus === 'executing'
                        ? { workflowStatus: 'interrupted' as const } : {}) }
                : msg
            );
            persistSession(next, currentTitle);
            return next;
          });
          setIsStreaming(false);
          addToast('error', publicError);
        },
      };

      // Ignore late events from a cancelled or previously selected conversation.
      const guardedCallbacks = guardChatCallbacks(callbacks,
        () => abortControllerRef.current === controller && !controller.signal.aborted);
      try {
        if (batch) {
          await streamChatTextFiles(batch, sessionId, selectedModel, text, guardedCallbacks, controller.signal, lineRange);
        } else if (textFile) {
          await streamChatTextFile(textFile, sessionId, selectedModel, text, guardedCallbacks, controller.signal, lineRange);
        } else if (image) {
          await streamChatMultimodal(
            {
              session_id: sessionId,
              message: text,
              model: selectedModel,
              vision_model: selectedVisionModel,
              stream: true,
              image,
            },
            guardedCallbacks,
            controller.signal
          );
        } else {
          await streamChat(
            {
              session_id: sessionId,
              message: text,
              model: selectedModel,
              stream: true,
            },
            guardedCallbacks,
            controller.signal
          );
        }
      } catch (err: any) {
        if (abortControllerRef.current !== controller) return;
        if (err.name !== 'AbortError') guardedCallbacks.onError(err.message || 'Stream connection failed',
          { code: 'STREAM_CONNECTION_LOST' });
        setIsStreaming(false);
      } finally {
        if (abortControllerRef.current === controller) abortControllerRef.current = null;
      }
    },
    [activeSessionId, selectedModel, selectedVisionModel, capabilities, isStreaming, addToast, sessionTitle, messages, persistSession, updateSessionCount, approvalsAllowed, chatStatus, imageStatus, restoring, clearConversation, handleSessionExpired, local, localRunning, clarification, workflowReview, localNotice, localStopping, runLocalSubmission, reviewLocalWorkflow, knowledgeProblem, getTurnContext, knowledgeSelection, reusedImageId, draftEvidence, draftEvidenceUnavailable, draftTarget]
  );

  /**
   * Handle human approval of a pending task step
   */
  const handleApprove = async (taskId: string) => {
    if (!approvalsAllowed) return;
    try {
      addToast('info', 'Submitting approval...');
      let targetMessageId: string | null = null;
      setMessages((prev) =>
        prev.map((m) => {
          if (m.pendingApproval?.task_id === taskId || m.plan?.taskId === taskId) {
            targetMessageId = m.id;
            return { ...m, pendingApproval: undefined, isStreaming: true };
          }
          return m;
        })
      );
      setIsStreaming(true);

      const response = await approveTaskStep(taskId);
      if (!response.ok) {
        throw new Error(`Approval failed with status ${response.status}`);
      }

      const reader = response.body?.getReader();
      if (!reader) return;

      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      const isTarget = (m: ChatMessage) =>
        (targetMessageId !== null && m.id === targetMessageId) || m.plan?.taskId === taskId;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          try {
            const data = JSON.parse(trimmed.slice(6));
            if (data.type === 'delta' && data.content) {
              setMessages((prev) =>
                prev.map((m) =>
                  isTarget(m)
                    ? { ...m, content: (m.content || '') + data.content, isStreaming: true }
                    : m
                )
              );
            } else if (data.type === 'plan_step') {
              setMessages((prev) =>
                prev.map((m) => {
                  if (!isTarget(m)) return m;
                  // If the message has a plan with matching step, update it
                  if (m.plan) {
                    const updatedSteps = m.plan.steps.map((s) =>
                      s.id === data.step_id ? { ...s, status: data.status } : s
                    );
                    return { ...m, plan: { ...m.plan, steps: updatedSteps } };
                  }
                  // Fallback: track step status in toolEvents so UI can reflect completion
                  return {
                    ...m,
                    toolEvents: [
                      ...(m.toolEvents || []),
                      {
                        type: 'plan_step' as any,
                        tool: data.tool_name || data.step_id,
                        status: data.status,
                      },
                    ],
                  };
                })
              );

            } else if (data.type === 'tool_start') {
              setMessages((prev) =>
                prev.map((m) =>
                  isTarget(m)
                    ? {
                        ...m,
                        toolEvents: [
                          ...(m.toolEvents || []),
                          {
                            type: 'tool_start',
                            tool: data.tool,
                            arguments: data.arguments,
                          },
                        ],
                      }
                    : m
                )
              );
            } else if (data.type === 'tool_result') {
              setMessages((prev) =>
                prev.map((m) =>
                  isTarget(m)
                    ? {
                        ...m,
                        toolEvents: [
                          ...(m.toolEvents || []),
                          {
                            type: 'tool_result',
                            tool: data.tool,
                            success: data.success,
                            summary: data.summary,
                          },
                        ],
                      }
                    : m
                )
              );
            } else if (data.type === 'task_completed' || data.type === 'done') {
              setMessages((prev) =>
                prev.map((m) =>
                  isTarget(m)
                    ? { ...m, isStreaming: false }
                    : m
                )
              );
            }
          } catch {}
        }
      }
      setIsStreaming(false);
      setMessages((prev) => {
        const next = prev.map((m) =>
          isTarget(m)
            ? {
                ...m,
                isStreaming: false,
                content: m.content || 'Approval response received.',
              }
            : m
        );
        persistSession(next);
        return next;
      });
      addToast('info', 'Approval response received.');
    } catch (err: any) {
      addToast('error', `Approval execution failed: ${err.message}`);
      setIsStreaming(false);
      setMessages((prev) => {
        const next = prev.map((m) =>
          m.plan?.taskId === taskId
            ? { ...m, isStreaming: false, error: true }
            : m
        );
        persistSession(next);
        return next;
      });
    }
  };

  /**
   * Handle human rejection
   */
  const handleReject = async (taskId: string) => {
    if (!approvalsAllowed) return;
    try {
      addToast('info', 'Rejecting step...');
      setMessages((prev) =>
        prev.map((m) =>
          m.pendingApproval?.task_id === taskId || m.plan?.taskId === taskId
            ? {
                ...m,
                pendingApproval: undefined,
                isStreaming: false,
                content: m.content || 'Task step rejected by operator. Execution halted.',
              }
            : m
        )
      );

      const response = await rejectTaskStep(taskId, 'Rejected by operator');
      if (!response.ok) {
        throw new Error(`Rejection failed with status ${response.status}`);
      }
      addToast('info', 'Task step rejected. Execution halted.');
    } catch (err: any) {
      addToast('error', `Rejection failed: ${err.message}`);
    }
  };

  handleApproveRef.current = handleApprove;
  handleRejectRef.current = handleReject;

  const stopLocalResponse = async () => {
    const live = sendingLocal.current;
    const attempt = live && localAccepted ? live :
      (localRunning || clarification) && lastLocalUser?.localTurn && {
        session_id: activeSessionId, turn_id: lastLocalUser.id, attempt: lastLocalUser.localTurn.attempt,
      };
    if (!attempt || localStopping) return;
    clarificationTransfer.current?.abort();
    clarificationTransfer.current = null;
    setClarificationUpload(undefined);
    const version = selectionVersion.current;
    const observer = abortControllerRef.current;
    setLocalStopping(true);
    try {
      await cancelLocalTurn(attempt.session_id, attempt.turn_id, attempt.attempt);
      if (version !== selectionVersion.current) return;
      if (abortControllerRef.current === observer) {
        observer?.abort();
        abortControllerRef.current = null;
        sendingLocal.current = null;
        setLocalAccepted(false);
        setIsStreaming(false);
        setMessages(previous => previous.map(message => message.id === `preview-${attempt.turn_id}` && message.localPreview && message.localPreviewAttempt === attempt.attempt
          ? { ...message, content: '', isStreaming: false, checkingLocalOutcome: true } : message));
      }
    } catch (error) {
      if (version !== selectionVersion.current) return;
      if ((error as {status?: number})?.status === 401) {
        handleSessionExpired();
        return;
      }
      addToast('error', 'The server did not confirm cancellation.');
    } finally {
      if (version === selectionVersion.current) {
        if (!abortControllerRef.current) await refreshLocalHistory(attempt.session_id, version, attempt);
        if (version === selectionVersion.current) setLocalStopping(false);
      }
    }
  };

  const handleStopStream = () => {
    if (local) {
      if (uploadingImage || workflowReview && !sendingLocal.current) {
        abortControllerRef.current?.abort();
        return;
      }
      void stopLocalResponse();
      return;
    }
    if (creating.current) {
      selectionVersion.current++;
      creating.current.abort();
      creating.current = null;
      setIsStreaming(false);
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      setIsStreaming(false);
      setMessages((prev) => {
        const next = prev.map((msg) => (msg.isStreaming ? {
          ...msg, isStreaming: false, clientInterrupted: true,
          workflowStatus: msg.workflowStatus === 'awaiting_approval' ? msg.workflowStatus : 'interrupted' as const,
        } : msg));
        persistSession(next);
        return next;
      });
      addToast('info', 'Stopped receiving the response. The operation may still be running.');
    }
  };

  const leaveConversation = () => {
    if (!local) {
      handleStopStream();
      return;
    }
    creating.current?.abort();
    creating.current = null;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    clearLocalObservation();
    setIsStreaming(false);
  };

  // Start a fresh, clean conversation session
  const handleStartNewChat = () => {
    if (local) {
      focusNewTask.current = true;
      setHistoryView(null);
    }
    leaveConversation();
    selectionVersion.current++;
    releaseAttachmentUrls();
    restorePending.current = false;
    setRestoring(false);
    setDraftRevision(revision => revision + 1);
    setActiveSessionId('');
    setSessionTitle('New Conversation');
    setMessages([]);
    setReviewedWorkflow(undefined);
    setDraftReviewAttempt(undefined);
    addToast('info', 'Started new conversation session.');
  };

  // Switch to a previous conversation session from history
  const handleSelectSession = (session: ChatSession) => {
    leaveConversation();
    selectionVersion.current++;
    releaseAttachmentUrls();
    restorePending.current = false;
    setRestoring(false);
    setDraftRevision(revision => revision + 1);
    setActiveSessionId(session.id);
    setSessionTitle(session.title);
    setMessages(session.messages);
    setReviewedWorkflow(undefined);
    setDraftReviewAttempt(undefined);
    addToast('info', `Opened conversation: ${session.title}`);
  };

  const [reviewedWorkflow, setReviewedWorkflow] = useState<{ session: string; turn: string; attempt: number; message: string; draftId?: string }>();

  useEffect(() => {
    modelSelection.current = { selectedModel, selectedVisionModel, capabilities };
  }, [selectedModel, selectedVisionModel, capabilities]);

  // Listen to Demo Scenario triggers
  useEffect(() => {
    const lifetime = new AbortController();
    const handlePreloadDemo = async (e: Event) => {
      const customEvent = e as CustomEvent<{
        prompt: string;
        imageFile?: string;
        isMultimodal: boolean;
      }>;
      const { prompt, imageFile, isMultimodal } = customEvent.detail;
      if (!prompt) return;

      if (isMultimodal) {
        if (local) {
          addToast('info', 'Attach an image from your device to try local image chat.');
          return;
        }
        const version = selectionVersion.current;
        const canSend = () => !lifetime.signal.aborted && selectionVersion.current === version;
        try {
          if (imageFile && !imageDisabled) {
            const imgRes = await sessionFetch(`/api/documents/view/images/${encodeURIComponent(imageFile)}`,
                                       { signal: lifetime.signal });
            if (imgRes.ok) {
              const blob = await imgRes.blob();
              if (canSend()) {
                const file = new File([blob], imageFile, { type: blob.type });
                void handleSendMessage(prompt, file);
              }
              return;
            }
          }
        } catch {
          // Attachment retrieval can fail or be cancelled while leaving the prompt unsent.
        }
        if (canSend()) addToast('info', 'The demo image is unavailable. Check image readiness and attach an image to continue.');
        return;
      }

      handleSendMessage(prompt);
    };

    window.addEventListener('workbench:preload-demo', handlePreloadDemo);
    return () => {
      lifetime.abort();
      window.removeEventListener('workbench:preload-demo', handlePreloadDemo);
    };
  }, [handleSendMessage, imageDisabled, addToast, local]);

  useEffect(() => {
    if (!local || !activeSessionId) return;
    const request = new AbortController();
    void fetchLocalImages(activeSessionId, request.signal).then(({ images }) => {
      if (!request.signal.aborted) setLocalImages({ session: activeSessionId, files: images });
    }).catch(() => {
      if (!request.signal.aborted) setLocalImages({ session: activeSessionId, files: [] });
    });
    return () => request.abort();
  }, [activeSessionId, imagesRevision, local]);

  useEffect(() => {
    if (!local || !activeSessionId || isStreaming || localStopping) return;
    let checking = false;
    const version = selectionVersion.current;
    const refresh = () => {
      if (checking || abortControllerRef.current || selectionVersion.current !== version) return;
      checking = true;
      void refreshLocalHistory(activeSessionId, version).finally(() => { checking = false; });
    };
    window.addEventListener('online', refresh);
    const timer = localRunning ? window.setInterval(refresh, 1500) : undefined;
    return () => {
      window.removeEventListener('online', refresh);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [local, activeSessionId, isStreaming, localStopping, localRunning, refreshLocalHistory]);

  const focusNewTask = useRef(false);
  useEffect(() => {
    if (!focusNewTask.current) return;
    focusNewTask.current = false;
    document.getElementById('chat-input-textarea')?.focus();
  }, [draftRevision]);

  const [draftReviewAttempt, setDraftReviewAttempt] = useState<WorkflowAttempt & { session: string }>();
  const openedWorkflow = reviewedWorkflow?.session === activeSessionId ? reviewedWorkflow : undefined;
  const exactOpenedWorkflow = openedWorkflow && messages.some(message => message.role === 'user' && !message.withheld &&
    message.id === openedWorkflow.turn && message.localTurn?.attempt === openedWorkflow.attempt) ? openedWorkflow : undefined;
  const exactDraftReview = draftReviewAttempt?.session === activeSessionId && messages.some(message =>
    message.role === 'user' && !message.withheld && message.id === draftReviewAttempt.turn &&
    message.localTurn?.attempt === draftReviewAttempt.attempt && message.localTurn.state === 'completed' &&
    messages.some(reply => reply.role === 'assistant' && !reply.withheld && !reply.localPreview &&
      reply.id === message.localTurn?.assistant_id)) ? draftReviewAttempt : undefined;
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [templateInventory, setTemplateInventory] = useState<TemplateSource[]>();
  const [historicalTemplate, setHistoricalTemplate] = useState<{ owner: string; generation: number; context: HistoricalTemplateContext }>();
  const [citationHandoff, setCitationHandoff] = useState<{ generation: number; cue: CitationCue }>();
  const savedKnowledge = local && historyRetention === 'durable' && knowledgeAvailable;
  const currentOwner = useRef(user?.id);
  currentOwner.current = user?.id;
  const citationAvailable = (citation: CitationCue['citation']) =>
    !!citation.document_locator && !!templateInventory?.some(source => source.source_id === citation.source_id &&
      source.revision === citation.revision && source.digest === citation.digest && source.passages > 0 &&
      source.document?.format === citation.document_locator?.format);
  const currentCitationCue = (cue: CitationCue) => savedKnowledge && !cue.signal.aborted &&
    cue.owner === currentOwner.current && cue.sessionId === activeSessionId && citationAvailable(cue.citation) &&
    messages.some(message => message.id === cue.turnId && message.role === 'user' && !message.withheld &&
      message.localTurn?.attempt === cue.attempt && message.localTurn.state === 'completed' &&
      message.localTurn.assistant_id === cue.messageId && !message.localTurn.knowledge_scope_stale) &&
    messages.some(message => message.id === cue.messageId && message.role === 'assistant' &&
      !message.withheld && !message.localPreview && !message.isStreaming);
  const liveCitationCue = citationHandoff?.generation === draftPanelVersion &&
    currentCitationCue(citationHandoff.cue) ? citationHandoff.cue : undefined;
  useEffect(() => {
    if (!citationHandoff) return;
    const signal = citationHandoff.cue.signal;
    const discard = () => setCitationHandoff(previous => previous === citationHandoff ? undefined : previous);
    if (!liveCitationCue || signal.aborted) { discard(); return; }
    signal.addEventListener('abort', discard, { once: true });
    return () => signal.removeEventListener('abort', discard);
  }, [citationHandoff, liveCitationCue]);
  const closeTemplates = () => {
    setTemplatesOpen(false);
    setHistoricalTemplate(undefined);
    document.getElementById('local-templates-entry')?.focus();
  };
  const backToActivity = () => {
    const activity = document.getElementById('local-workflow-activity');
    activity?.click();
    activity?.focus();
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white font-sans">
      {/* 1. Main Workspace Top Header */}
      <div className="border-b border-slate-200 px-3 py-1.5 sm:px-4 flex flex-wrap items-center justify-between gap-1.5 shrink-0 bg-white/95 backdrop-blur-md z-20 shadow-sm">
        {local ? <LocalWorkflowSetup historyView={historyView} onHistory={view => {
          setTemplatesOpen(false);
          setHistoryView(current => current === view ? null : view);
        }}
          templatesOpen={templatesOpen} onTemplates={() => {
            setHistoryView(null); setHistoricalTemplate(undefined); setTemplatesOpen(open => !open);
          }}
          closeHistory={() => { setHistoryView(null); setTemplatesOpen(false); }}
          onNew={() => { setTemplatesOpen(false); handleStartNewChat(); }}
          retention={historyRetention} checking={isCheckingHealth} knowledgeAvailable={knowledgeAvailable}
          modelEligible={!textDisabled} imageEligible={!imageDisabled} toolsAvailable={capabilities?.local_tools?.enabled === true} /> :
        <div className="flex items-center gap-3">
          {/* History Toggle Button */}
          <button
            onClick={() => setHistoryView(historyView ? null : 'conversations')}
            className={`px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-2 transition-all ${
              historyView
                ? 'bg-blue-50 text-blue-700 border-blue-200 shadow-sm'
                : 'bg-white text-slate-600 border-slate-200 hover:border-blue-300 hover:text-blue-600 shadow-sm'
            }`}
            title="Open Chat History"
          >
            <Clock className="w-4 h-4 text-blue-500" />
            <span>History</span>
            {sessionCount > 0 && (
              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
                {sessionCount}
              </span>
            )}
          </button>

          {/* New Chat Button */}
          <button
            onClick={handleStartNewChat}
            className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-blue-300 text-slate-600 hover:text-blue-600 text-xs font-medium flex items-center gap-1.5 transition-all shadow-sm"
            title="Start New Conversation"
          >
            <Plus className="w-4 h-4 text-blue-500" />
            <span>New Chat</span>
          </button>

          {/* Current Session Title */}
          <div className="hidden sm:flex items-center gap-2 pl-3 border-l border-slate-200">
            <span className="text-sm font-semibold text-slate-800 truncate max-w-[280px]">
              {sessionTitle}
            </span>
            <span className="text-xs text-slate-400">
              {activeSessionId ? `(${activeSessionId.substring(0, 8)}...)` : ''}
            </span>
          </div>
        </div>}

        {/* Right Status */}
        <div className="flex items-center gap-3 text-xs">
          {local && <span className="font-semibold text-slate-800 break-words">{sessionTitle}</span>}
          <span className="text-xs text-slate-500 hidden md:inline">
            Model: <strong className="text-blue-600">{selectedModel}</strong>
          </span>

        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {local && templatesOpen && <WorkflowTemplates key={activeSessionId + ':' + draftRevision}
        historicalContext={historicalTemplate?.owner === user?.id && historicalTemplate?.generation === draftPanelVersion
          ? historicalTemplate.context : undefined}
        sources={templateInventory} knowledgeAvailable={knowledgeAvailable}
        contextKey={JSON.stringify([selectedModel, textDisabled, capabilities?.models?.default_chat?.id,
          capabilities?.models?.default_chat?.state, capabilities?.local_tools?.tools.unit_conversion.available])}
        prepareSession={async signal => activeSessionId || (await createSession(signal)).session_id}
        onConfirm={command => {
          if (abortControllerRef.current || creating.current || localRunning || restoring || localNotice || clarification || workflowReview) {
            addToast('info', 'Finish the current action before confirming a new template preview.');
            return false;
          }
          if (!activeSessionId) handleSelectSession({ id: command.session_id, title: 'New task', messages: [],
            createdAt: Date.now(), updatedAt: Date.now(), model: '' });
          else if (activeSessionId !== command.session_id) return false;
          closeTemplates();
          void runLocalSubmission(command);
          return true;
        }} onClose={closeTemplates} />}
      {/* 2. Persistent Chat History Drawer */}
      {historyView && <ChatHistorySidebar
        isOpen={Boolean(historyView)}
        workflowView={historyView === 'workflows'}
        onViewChange={local ? setHistoryView : undefined}
        onClose={() => {
          setHistoryView(null);
          if (local) document.getElementById(`local-${historyView}-entry`)?.focus();
        }}
        currentSessionId={activeSessionId}
        sourceRevision={local ? sourceRevision : undefined}
        onSelectSession={handleSelectSession}
        onNewChat={handleStartNewChat}
        onDeleted={updateSessionCount}
        refreshKey={historyRevision}
        workflows={local ? {
          onConfigureTemplate: async (item, signal) => {
            const owner = user?.id;
            if (!owner || !item.template || signal.aborted || selectionVersion.current !== draftPanelVersion) return;
            const history = await loadSession(item.session_id, signal);
            if (signal.aborted || selectionVersion.current !== draftPanelVersion || currentOwner.current !== owner) return;
            const turn = history.messages.find(message => message.role === 'user' && !message.withheld &&
              message.id === item.id && message.localTurn?.attempt === item.attempt &&
              message.localTurn.template?.id === item.template?.id &&
              message.localTurn.template?.version === item.template?.version);
            if (history.id !== item.session_id || !turn) throw new Error('The historical attempt could not be verified.');
            setHistoricalTemplate({ owner, generation: draftPanelVersion, context: {
              template: item.template, objective: turn.content,
              sources: turn.localTurn?.knowledge_scope?.sources ?? item.sources.map(source => ({
                source_id: source.id, revision: source.revision, label: source.label,
              })),
            } });
            setHistoryView(null);
            setTemplatesOpen(true);
          },
          onOpen: async (item, action, signal, draftId) => {
            const version = selectionVersion.current;
            const sourceVersion = sourceRevision.current;
            const session = await loadSession(item.session_id, signal);
            if (signal.aborted || selectionVersion.current !== version) return;
            if (sourceVersion !== sourceRevision.current) throw new Error('Local sources changed. Open the workflow again.');
            const turn = session.messages.find(message => message.role === 'user' && !message.withheld &&
              message.id === item.id && message.localTurn?.attempt === item.attempt);
            if (!turn) throw new Error('The saved attempt is no longer available. Refresh workflows before opening it.');
            const latest = latestLocalUser(session.messages);
            const changed = latest?.id !== item.id || latest.localTurn?.attempt !== item.attempt ||
              (latest.localTurn?.plan_revision ?? null) !== item.plan_revision;
            if (action === 'resume' && (changed || latest?.localTurn?.state !== 'waiting_clarification')) {
              throw new Error('The clarification changed. Refresh workflows to see the current state.');
            }
            const retry = action === 'retry' && !changed ? retryLocalSubmission(session.id, latest) : null;
            if (action === 'retry' && !retry) throw new Error('This attempt can no longer be retried.');
            handleSelectSession(session);
            setReviewedWorkflow({ session: session.id, turn: item.id, attempt: item.attempt,
              message: turn.localTurn?.assistant_id || item.id, draftId });
            setHistoryView(null);
            if (retry) void runLocalSubmission(retry);
          },
          onReuse: async (template, signal) => {
            const version = selectionVersion.current;
            const created = await createSession(signal);
            if (signal.aborted || selectionVersion.current !== version) return;
            handleSelectSession({ id: created.session_id, title: 'New task', messages: [],
              createdAt: Date.now(), updatedAt: Date.now(), model: '' });
            setHistoryView(null);
            void reviewLocalWorkflow({ session_id: created.session_id, turn_id: template.turn_id,
              message: template.message, attempt: 1, model: selectedModel,
              knowledge_source_ids: template.knowledge_source_ids ?? undefined });
            if (template.requires_image_selection) addToast('info', 'Choose an image again if this task needs one.');
          },
        } : undefined}
        onRenamed={(id, title) => { if (id === activeSessionId) setSessionTitle(title); }}
      />}

      {local && activeSessionId && <LocalWorkflowActivity
        key={JSON.stringify([activeSessionId, openedWorkflow?.turn, openedWorkflow?.attempt])}
        sessionId={activeSessionId} messages={messages} pending={sendingLocal.current ?? pendingLocal.current}
        selectedByHistory={openedWorkflow} onReview={attempt => {
          if (selectionVersion.current !== draftPanelVersion) return;
          setDraftReviewAttempt({ ...attempt, session: activeSessionId });
          openDraftEvidence();
        }} onOpenInvestigations={historyRetention === 'durable' && knowledgeAvailable ? () => {
          if (selectionVersion.current !== draftPanelVersion) return;
          document.getElementById('local-saved-investigations')?.click();
        } : undefined} />}
      {/* 3. Message List with Visual Explanations & Mermaid Renderers */}
      <MessageList
        messages={messages}
        evidenceSessionId={local ? activeSessionId : undefined}
        evidenceOwner={savedKnowledge && templateInventory ? user?.id : undefined}
        citationAvailable={citationAvailable}
        onCitationHandoff={savedKnowledge && templateInventory ? cue => {
          if (selectionVersion.current !== draftPanelVersion || !currentCitationCue(cue)) return;
          setCitationHandoff({ generation: draftPanelVersion, cue });
          document.getElementById('local-saved-investigations')?.click();
        } : undefined}
        onBackToActivity={local && activeSessionId && (lastLocalUser || sendingLocal.current || pendingLocal.current) ? backToActivity : undefined}
        renderDraftEvidenceAction={local && activeSessionId ? messageId => {
          const turnId = evidenceByReply.get(messageId);
          if (!turnId) return null;
          const selected = draftEvidence.includes(turnId);
          const full = !selected && draftEvidence.length >= MAX_DRAFT_EVIDENCE_TURNS;
          return <button type="button" className="mt-3 text-xs text-blue-800 underline focus-visible:outline"
            onClick={() => {
              if (selectionVersion.current !== draftPanelVersion) return;
              setDraftEvidence(current => current.includes(turnId) || current.length >= MAX_DRAFT_EVIDENCE_TURNS
                ? current : [...current, turnId]);
              openDraftEvidence();
            }}>{selected ? 'Review selected draft evidence' : full ? 'Review draft evidence limit' : 'Select answer for draft'}</button>;
        } : undefined}
        focusMessageId={exactOpenedWorkflow?.message}
        onSelectPrompt={handleSendMessage}
        onApprove={approvalsAllowed ? handleApprove : undefined}
        onReject={approvalsAllowed ? handleReject : undefined}
      />

      <div className="max-h-[45%] shrink-0 overflow-y-auto" aria-label="Conversation tools and status">
      {!approvalsAllowed && messages.some(message => message.pendingApproval?.status === 'pending') &&
        <p className="px-6 py-2 text-xs text-slate-700" role="status">
          {describeCapability(capabilityFor(capabilities, 'approval_resume', !isCheckingHealth))}
        </p>}
      {local && activeSessionId && (localNotice || localStopping || localRunning ||
        (!isStreaming && retryLocalSubmission(activeSessionId, lastLocalUser))) && (
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-2 text-xs text-slate-700">
          <span role="status">{localStopping ? 'Stopping response…' : localNotice ||
            (localRunning && !isStreaming ? 'Reconnecting to conversation history…' : '')}</span>
          {!isStreaming && !localStopping && <button type="button" className="underline"
            onClick={() => void refreshLocalHistory(activeSessionId)}>Refresh conversation</button>}
          {!isStreaming && !localStopping && !localRunning && (pendingLocal.current ||
            (!localNotice && retryLocalSubmission(activeSessionId, lastLocalUser))) && (
            <button type="button" className="underline" onClick={() => {
              const command = pendingLocal.current || retryLocalSubmission(activeSessionId, lastLocalUser);
              if (command) void runLocalSubmission(command);
            }}>{pendingLocal.current ? 'Resend same attempt' : 'Retry response'}</button>
          )}
        </div>
      )}
      {local && <LocalKnowledgePanel available={knowledgeAvailable} checking={isCheckingHealth} active={knowledgeActive}
        citationHandoff={liveCitationCue}
        comparisonModel={textDisabled ? undefined : selectedModel} comparisonContext={activeSessionId} investigationRetention={historyRetention}
        setActive={setKnowledgeActive} selection={knowledgeSelection} setSelection={setKnowledgeSelection}
        onRevision={refreshAfterSourceChange} onInventory={setUsableKnowledgeSources}
        onTemplateInventory={setTemplateInventory} onAskSource={sourceId => {
          if (!knowledgeAvailable || !usableKnowledgeSources?.includes(sourceId)) return;
          setKnowledgeSelection([sourceId]);
          setKnowledgeActive(true);
          document.getElementById('chat-input-textarea')?.focus();
        }} />}
      {local && workflowReview?.command.session_id === activeSessionId && (
        <section aria-label="Task preview" className="mx-5 my-2 max-h-[35vh] shrink-0 space-y-2 overflow-auto rounded border border-slate-200 px-3 py-2 text-sm">
          <h2 className="font-medium">Review task</h2>
          <p className="break-words">Model selection for this task · {workflowReview.command.model || 'No model selected'}</p>
          <p className="break-words">{workflowReview.preview?.objective ?? workflowReview.command.message}</p>
          {!!workflowReview.preview?.sources.length && <p className="break-words">
            {workflowReview.preview.sources_to_choose ? 'Available sources' : 'Sources'}{' · '}
            {workflowReview.preview.sources.map(source => `${source.label} (rev. ${source.revision})`).join(', ')}
          </p>}
          {!!workflowReview.preview?.images.length && <p className="break-words">Image · {workflowReview.preview.images.join(', ')}</p>}
          {workflowReview.preview && <p>{workflowReview.preview.steps.join(' → ')} · {workflowReview.preview.output}</p>}
          {workflowReview.preview?.question && <p>{workflowReview.preview.question}</p>}
          {workflowReview.stale && <p role="status">The reviewed inputs changed.</p>}
          {workflowReview.error && <p role="alert">{workflowReview.error}</p>}
          <div className="flex flex-wrap gap-3">
            {workflowReview.evidenceRejected ? <>
              <p role="status">The server could not verify current evidence for this draft. Review the saved answers and choose current evidence.</p>
              <button type="button" className="underline" disabled={isStreaming} onClick={() => {
                setWorkflowReview(undefined);
                openDraftEvidence();
              }}>Review evidence in Drafts</button>
            </> : <>
            {previewEvidenceUnavailable && <p role="status">Selected evidence is unavailable. Dismiss this preview and review the selection in Drafts.</p>}
            <button type="button" className="font-medium underline" disabled={isStreaming || previewEvidenceUnavailable}
              onClick={() => workflowReview.stale || !workflowReview.preview ? void reviewLocalWorkflow(workflowReview.command)
                : void runLocalSubmission({ ...workflowReview.command, workflow_preview: workflowReview.preview.token },
                  undefined, workflowReview.preview)}>
              {workflowReview.stale ? 'Review updated inputs' : !workflowReview.preview ? 'Retry preview'
                : workflowReview.preview.question ? 'Continue to clarification' : 'Start workflow'}
            </button>
            </>}
            <button type="button" className="underline" disabled={isStreaming} onClick={() => setWorkflowReview(undefined)}>Dismiss preview</button>
          </div>
        </section>
      )}
      {local && clarification && lastLocalUser?.localTurn && <WorkflowClarification
        key={`${activeSessionId}:${lastLocalUser.id}:${clarification.reason}`} clarification={clarification}
        busy={isStreaming || localStopping}
        upload={uploadWorkflowFile} uploading={Boolean(clarificationUpload && !clarificationUpload.error)}
        uploadError={clarificationUpload?.error}
        retryUpload={clarificationUpload?.error ? () => void uploadWorkflowFile(clarificationUpload.file) : undefined}
        cancelUpload={() => clarificationTransfer.current?.abort()}
        previewImage={id => localImageUrl(activeSessionId, id)}
        cancel={() => void stopLocalResponse()}
        resume={selection => {
          if (clarificationTransfer.current) return;
          void runLocalSubmission({
            session_id: activeSessionId, turn_id: lastLocalUser.id, attempt: lastLocalUser.localTurn!.attempt,
            message: lastLocalUser.content, model: lastLocalUser.localTurn!.model,
          }, { revision: clarification.revision, selection, usesImage: clarification.uses_image });
        }}
      />}
      {local && activeSessionId && <LocalDraftPanel key={activeSessionId} sessionId={activeSessionId} retention={historyRetention}
        messages={messages} refreshKey={`${historyRevision}:${draftsRefresh}:${lastLocalUser?.id}:${lastLocalUser?.localTurn?.state}`}
        selected={draftEvidence} onSelection={setDraftEvidence}
        draftTarget={draftTarget} onDraftTarget={setDraftTarget}
        reviewDraftId={exactDraftReview ? undefined : exactOpenedWorkflow?.draftId}
        activityReviewTurnId={exactDraftReview?.turn}
        onBackToActivity={exactDraftReview ? backToActivity : undefined}
        reviewTurnId={openedWorkflow ? exactOpenedWorkflow?.turn :
          lastLocalUser?.localTurn?.state === 'completed' ? lastLocalUser.id : undefined} />}
      {local && (savedImages.length > 0 || uploadingImage) && (
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-2 text-xs text-slate-700">
          {uploadingImage && <span role="status">Uploading and validating image.</span>}
          {!!savedImages.length && <>
            <label className="flex items-center gap-2">
              Reuse image
              <select value={reusedImageId ?? ''} disabled={isStreaming || localRunning || removingImage}
                className="max-w-56 rounded border border-slate-300 px-2 py-1"
                onChange={event => setSelectedImage(event.target.value
                  ? { session: activeSessionId, id: event.target.value } : undefined)}>
                <option value="">Choose a saved image</option>
                {savedImages.map(file => <option key={file.attachment_id} value={file.attachment_id}>
                  {file.filename} ({file.width} × {file.height})
                </option>)}
              </select>
            </label>
            {reusedImageId && <button type="button" className="underline" disabled={isStreaming || localRunning || removingImage}
              onClick={async () => {
                const version = selectionVersion.current;
                setRemovingImage(true);
                try {
                  await removeLocalImage(activeSessionId, reusedImageId);
                  if (selectionVersion.current !== version) return;
                  setSelectedImage(undefined);
                  setImagesRevision(previous => previous + 1);
                  setDraftsRefresh(previous => previous + 1);
                  await refreshLocalHistory(activeSessionId, version);
                } catch (error) {
                  if (selectionVersion.current !== version) return;
                  if ((error as {status?: number})?.status === 401) handleSessionExpired();
                  else addToast('error', 'The image could not be removed.');
                } finally {
                  setRemovingImage(false);
                }
              }}>Remove selected image</button>}
          </>}
        </div>
      )}
      </div>
      </div>

      {/* 4. Input Composer */}
      {local && <div className="flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-slate-200 px-5 py-1 text-xs text-slate-700">
        <span>{knowledgeActive ? knowledgeSelection === null ? 'Local knowledge · All registered sources'
          : `Local knowledge · ${knowledgeSelection.length} selected ${knowledgeSelection.length === 1 ? 'source' : 'sources'}`
          : 'General chat'}</span>
        <button type="button" className="text-blue-800 underline focus-visible:outline" onClick={() => {
          const panel = document.getElementById('local-knowledge-panel') as HTMLDetailsElement | null;
          if (panel) { panel.open = true; panel.querySelector('summary')?.focus(); }
        }}>Open Local knowledge</button>
        {knowledgeActive && <button type="button" className="underline focus-visible:outline" onClick={() => {
          setKnowledgeActive(false);
          document.getElementById('chat-input-textarea')?.focus();
        }}>Use general chat</button>}
        {knowledgeActive && knowledgeProblem && <span role="status">{knowledgeProblem}</span>}
        {draftEvidenceUnavailable && <span role="status">
          Selected draft evidence is unavailable.{' '}
          <button type="button" className="underline focus-visible:outline" onClick={openDraftEvidence}>Review in Drafts</button>
        </span>}
      </div>}
      <ChatInput
        key={activeSessionId ? activeSessionId + ':' + draftRevision : 'new-draft-' + draftRevision}
        onSendMessage={handleSendMessage}
        canSubmitMessage={local && (knowledgeProblem || draftEvidenceUnavailable) ? (text, image) => {
          const context = getTurnContext(text, image);
          return !(knowledgeProblem && context.knowledgeForTurn) &&
            !(draftEvidenceUnavailable && (context.useDraftHistory || context.refinement === 'evidence'));
        } : undefined}
        sendBlocked={(!local && textDisabled) || restoring || (local && Boolean(workflowReview || clarification || localNotice || localStopping || (reusedImageId && imageDisabled)))}
        imageBlocked={imageDisabled || restoring}
        textOnly={local}
        localImage={local}
        hasEarlierImage={!local && messages.some(message => message.attachments?.some(file => file.mimeType.startsWith('image/')))}
        hasEarlierTextFile={messages.some(message => message.attachments?.some(file => file.mimeType === 'text/plain'))}
        hasEarlierCsvFile={messages.some(message => message.attachments?.some(file => file.mimeType === 'text/csv'))}
        hasEarlierJsonFile={messages.some(message => message.attachments?.some(file => file.mimeType === 'application/json'))}
        onSendTextFile={capabilities?.text_file_understanding === true
          ? (question, file, range) => handleSendMessage(question, undefined, file, range) : undefined}
        onSendTextFiles={capabilities?.text_file_understanding === true
          ? (question, batch, range) => {
            const file = batch.files[batch.source - 1];
            if (file) return handleSendMessage(question, undefined, file, range, batch);
          } : undefined}
        textFileSupported={capabilities?.text_file_understanding === true}
        onSessionExpired={handleSessionExpired}
        sessionId={activeSessionId || undefined}
        sendStatus={local && textDisabled
          ? (capabilities?.local_tools?.enabled
            ? 'The selected model is unavailable. Available local tools can run without Ollama.'
            : 'The selected model is unavailable.')
          : selectedModelMissing && chatStatus.state !== 'blocked' && chatStatus.state !== 'unavailable'
          ? 'The selected model was not found in the checked inventory. Select an available model.'
          : textDisabled && chatStatus.state === 'available' ? 'Verify the selected text model in Models before sending.'
            : textDisabled || chatStatus.state === 'unknown' ? describeCapability(chatStatus) : undefined}
        imageStatus={imageDisabled ? (local ? 'The local vision model is unavailable. Check the Models panel.'
          : textDisabled ? 'The selected chat model is unavailable. Choose an available model before sending an image.' : describeCapability(imageStatus)) : undefined}
        onStopStream={handleStopStream}
        stopDisabled={local && (localStopping || (!uploadingImage && !localAccepted && !localRunning))}
        isStreaming={isStreaming || localRunning}
        onClearSession={handleStartNewChat}
      />
    </div>
  );
};
