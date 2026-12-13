import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { fetchSession } from '../../api/chat';
import { apiRequest, ApiError } from '../../api/client';
import type { LocalKnowledgeResult } from '../../types';

type Citation = LocalKnowledgeResult['citations'][number];
export type CitationOrigin = { owner: string; turnId: string; attempt: number };
export type CitationCue = CitationOrigin & { sessionId: string; messageId: string; signal: AbortSignal;
  citation: Pick<Citation, 'source_id' | 'revision' | 'digest' | 'label' | 'passage_id' |
    'line' | 'line_end' | 'start' | 'end' | 'document_locator'> };
type Inspection =
  | { kind: 'loading' }
  | { kind: 'ready'; citation: Citation; cue?: CitationCue }
  | { kind: 'unavailable' | 'stale' | 'expired' | 'forbidden' | 'error'; currentRevision?: number };

const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const cell = /^[A-Z]{1,3}[1-9]\d*$/;
const range = /^[A-Z]{1,3}[1-9]\d*:[A-Z]{1,3}[1-9]\d*$/;

export function evidenceKey(citation: Citation): string | undefined {
  if (!citation || !hasText(citation.source_id) || !hasText(citation.passage_id) ||
      !hasText(citation.label) || !hasText(citation.digest) || !positiveInteger(citation.revision) ||
      !positiveInteger(citation.number)) return;

  const locator = citation.document_locator;
  let position: unknown[];
  if (locator === undefined) {
    const end = citation.line_end ?? citation.line;
    if (!positiveInteger(citation.line) || !positiveInteger(end) || end < citation.line) return;
    position = ['line', citation.line, end];
  } else if (locator?.format === 'xlsx') {
    if (!hasText(locator.sheet) || !range.test(locator.range) ||
        (locator.cell !== undefined && !cell.test(locator.cell))) return;
    position = ['xlsx', locator.sheet, locator.range, locator.cell];
  } else if (locator?.format === 'pdf' || locator?.format === 'docx') {
    if (locator.table !== undefined && (!positiveInteger(locator.table) || !positiveInteger(locator.row))) return;
    if (locator.column !== undefined && (locator.table === undefined || !positiveInteger(locator.column))) return;
    const row = [locator.table, locator.row, locator.column];
    if (locator.format === 'pdf') {
      if (!positiveInteger(locator.page) || (locator.table === undefined && !positiveInteger(locator.block))) return;
      position = ['pdf', locator.page, locator.block, ...row];
    } else {
      if (locator.table === undefined && !positiveInteger(locator.paragraph)) return;
      position = ['docx', locator.paragraph, ...row];
    }
  } else return;

  return JSON.stringify([citation.number, citation.source_id, citation.revision, citation.digest,
    citation.passage_id, ...position]);
}

interface EvidenceInspectionProps {
  sessionId: string;
  messageId: string;
  citation: Citation;
  citationKey: string;
  location: string;
  renderDetails: (verified: Citation) => ReactNode;
  onClose: () => void;
  origin?: CitationOrigin;
  onHandoff?: (cue: CitationCue) => void;
}

const exactPosition = (citation: Citation) => JSON.stringify([citation.line, citation.line_end, citation.start, citation.end,
  Object.entries(citation.document_locator ?? {}).sort()]);

export function EvidenceInspection({ sessionId, messageId, citation, citationKey, location, renderDetails, onClose,
  origin, onHandoff }: EvidenceInspectionProps) {
  const [inspection, setInspection] = useState<Inspection>({ kind: 'loading' });
  const closeButton = useRef<HTMLButtonElement>(null);
  const sourceId = citation.source_id;
  const revision = citation.revision;
  const owner = origin?.owner;
  const turnId = origin?.turnId;
  const attempt = origin?.attempt;
  const readyCue = useRef<CitationCue | undefined>(undefined);
  const positionKey = exactPosition(citation);
  useEffect(() => { closeButton.current?.focus(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const cueLifetime = new AbortController();
    let pending = false;
    let finished = false;

    async function revalidate() {
      if (pending || finished || signal.aborted) return;
      pending = true;
      readyCue.current = undefined;
      setInspection({ kind: 'loading' });
      try {
        const session = await fetchSession(sessionId, signal);
        if (signal.aborted) return;
        const message = session.session_id === sessionId && Array.isArray(session.messages)
          ? session.messages.find(item => item?.id === messageId && item.role === 'assistant') : undefined;
        const knowledge = message?.local_knowledge;
        const exact = message?.withheld === false && (knowledge?.state === 'grounded' || knowledge?.state === 'partial') &&
          Array.isArray(knowledge.citations) && knowledge.citations.find(item => evidenceKey(item) === citationKey);
        if (exact && typeof exact.excerpt === 'string') {
          const turn = turnId && session.messages.find(item => item.id === turnId && item.role === 'user' && item.withheld === false);
          const { source_id, revision, digest, label, passage_id, line, line_end, start, end, document_locator } = exact;
          const cue = owner && turnId && positiveInteger(attempt) && turn && turn.turn?.state === 'completed' &&
            turn.turn.attempt === attempt && turn.turn.assistant_id === messageId && !turn.turn.knowledge_scope_stale &&
            document_locator && positiveInteger(line) && (line_end === undefined || positiveInteger(line_end) && line_end >= line) &&
            Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) && end > start &&
            exactPosition(exact) === positionKey && !cueLifetime.signal.aborted ? {
              owner, turnId, attempt, sessionId, messageId, signal: cueLifetime.signal,
              citation: { source_id, revision, digest, label, passage_id, line, line_end, start, end, document_locator },
            } : undefined;
          if (!cue) cueLifetime.abort();
          readyCue.current = cue;
          setInspection({ kind: 'ready', citation: exact, cue });
        } else if (message?.withheld === true && knowledge?.state === 'unavailable') {
          finished = true;
          setInspection({ kind: 'stale' });
          // The inventory supplies a revision number only. Its current passage is never used as evidence.
          const inventory = await apiRequest<{ sources: { source_id: string; revision: number }[] }>(
            '/api/chat/local-knowledge', { signal, cache: 'no-store' });
          if (signal.aborted || !Array.isArray(inventory.sources)) return;
          const current = inventory.sources.find(source => source?.source_id === sourceId)?.revision;
          if (positiveInteger(current) && current > revision) setInspection({ kind: 'stale', currentRevision: current });
        } else {
          finished = true;
          setInspection({ kind: 'unavailable' });
        }
      } catch (error) {
        if (signal.aborted) return;
        const status = error instanceof ApiError ? error.status : undefined;
        if (status === 401) setInspection({ kind: 'expired' });
        else if (status === 403) setInspection({ kind: 'forbidden' });
        else if (status === 404) setInspection({ kind: 'unavailable' });
        else if (status === 409) setInspection({ kind: 'stale' });
        else if (!finished) setInspection({ kind: 'error' });
        finished = true;
      } finally {
        pending = false;
        if (finished) {
          cueLifetime.abort();
          window.clearInterval(timer);
        }
      }
    }

    const timer = window.setInterval(revalidate, 15_000);
    void revalidate();
    window.addEventListener('focus', revalidate);
    return () => {
      controller.abort();
      cueLifetime.abort();
      readyCue.current = undefined;
      window.clearInterval(timer);
      window.removeEventListener('focus', revalidate);
    };
  }, [sessionId, messageId, citationKey, sourceId, revision, owner, turnId, attempt, positionKey]);

  const cue = inspection.kind === 'ready' ? inspection.cue : undefined;
  const canHandoff = cue && cue === readyCue.current && !cue.signal.aborted &&
    cue.owner === owner && cue.turnId === turnId && cue.attempt === attempt &&
    cue.sessionId === sessionId && cue.messageId === messageId &&
    inspection.kind === 'ready' && evidenceKey(inspection.citation) === citationKey &&
    exactPosition(inspection.citation) === positionKey;
  return <section aria-label={`Evidence for citation ${citation.number}`} className="mt-2 space-y-2 rounded-md bg-slate-50 p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <p className="min-w-0 break-words font-semibold">{citation.label} · Cited revision {revision} · {location}</p>
      <button ref={closeButton} type="button" onClick={onClose} className="text-blue-800 underline focus-visible:outline">
        Close evidence
      </button>
    </div>
    {inspection.kind === 'ready' ? inspection.citation.excerpt.trim() ? <>
      <p className="font-medium text-slate-700">{citation.document_locator ? 'Extracted passage' : 'Cited source excerpt'}</p>
      {renderDetails(inspection.citation)}
      {onHandoff && canHandoff &&
        <button type="button" className="text-blue-800 underline focus-visible:outline" onClick={() => {
          if (cue === readyCue.current && !cue.signal.aborted) onHandoff(cue);
        }}>Find in saved investigation</button>}
    </> : <p role="status">The cited location has no displayable text.</p> : <p role="status">
      {{ loading: 'Checking access to the cited revision…', unavailable: 'The cited evidence is unavailable.',
        stale: inspection.kind === 'stale' && inspection.currentRevision !== undefined
          ? `The source is now at revision ${inspection.currentRevision}. Cited revision ${revision} is unavailable.`
          : `Cited revision ${revision} is stale or unavailable.`,
        expired: 'Your session ended. Sign in again to inspect evidence.',
        forbidden: 'You are not authorized to inspect this evidence.',
        error: 'Evidence access could not be verified. Close and reopen to try again.' }[inspection.kind]}
    </p>}
  </section>;
}
