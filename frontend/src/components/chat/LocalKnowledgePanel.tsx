import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, ApiError } from '../../api/client';
import type { TemplateSource } from '../../api/workflows';
import type { CitationCue } from './EvidenceInspection';
import { DocumentComparison, type ComparisonSource } from './DocumentComparison';
import { MaintenanceInvestigation, SavedMaintenanceInvestigation } from './MaintenanceInvestigation';

interface Source extends ComparisonSource {
  bytes: number;
}

interface Corpus {
  mode: 'bounded_lexical';
  retention: 'disposable' | 'durable';
  max_sources: number;
  max_source_bytes: number;
  document_formats?: string[];
  max_document_bytes?: number;
  sources: Source[];
}

const endpoint = '/api/chat/local-knowledge';
const mediaTypes: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function sourceChangeError(failure: unknown, file: File | null): string {
  if (!(failure instanceof ApiError)) return 'The source change could not be confirmed. Refresh the list before trying again.';
  const detail = failure.data?.detail;
  switch (failure.status) {
    case 401: return 'Your session ended. Sign in again to manage local sources.';
    case 403: return 'You are not authorized to change this local source.';
    case 404: return 'This source is no longer available.';
    case 408: return 'The upload timed out. Try again.';
    case 409:
      if (detail === 'A local document upload is already in progress.') return 'Another document upload is in progress.';
      if (detail === 'The source has reached its revision limit.') return 'This source has reached its revision limit.';
      if (detail === 'This content or filename is already registered. Replace the existing source to reindex it.') {
        return 'This content or filename is already registered. Review the existing source.';
      }
      return 'The source changed or the update conflicted. Check the current revision before trying again.';
    case 413:
      return detail === 'The local knowledge corpus is full.'
        ? 'Local knowledge storage is full. Remove an unused source before retrying.'
        : 'The file exceeds a local size or extraction limit.';
    case 415: return 'The file type or signature does not match a supported format.';
    case 422:
      if (detail === 'The document has no supported extractable content. Scanned PDFs require OCR.' ||
          detail === 'The document has no supported extractable evidence.' ||
          detail === 'Include some body text in the source.' || detail === 'The text file is empty.') {
        return 'No usable evidence was extracted. Choose a file with supported text or table content.';
      }
      if (detail === 'Document extraction exceeded the local time limit.') return 'Extraction exceeded the local time limit.';
      if (detail === 'The file must be valid UTF-8.') return 'This text file is unreadable. Save it as UTF-8 and try again.';
      return file ? 'The file could not be read as supported content. Check that it opens and contains extractable text or tables.'
        : 'The removal request was rejected. Refresh the source list and try again.';
    case 503: return detail === 'The local parser for this format is unavailable.' ||
      detail === 'The local document parser could not start.'
      ? 'The local extractor for this format is currently unavailable.'
      : 'Local knowledge is currently unavailable. The source change was not confirmed.';
    default: return 'The source change could not be confirmed. Refresh the list before trying again.';
  }
}

export function LocalKnowledgePanel({ available, checking, active, setActive, selection, setSelection, onRevision,
  onInventory, onTemplateInventory, onAskSource, comparisonModel, comparisonContext, investigationRetention, citationHandoff }: {
  available: boolean;
  checking?: boolean;
  active: boolean;
  setActive: (active: boolean) => void;
  selection: string[] | null;
  setSelection: (selection: string[] | null) => void;
  onRevision: () => void;
  onInventory?: (usableIds: string[] | undefined) => void;
  onTemplateInventory?: (sources: TemplateSource[] | undefined) => void;
  onAskSource?: (sourceId: string) => void;
  comparisonModel?: string;
  comparisonContext?: string;
  investigationRetention?: 'durable' | 'disposable';
  citationHandoff?: CitationCue;
}) {
  const [corpus, setCorpus] = useState<Corpus>();
  const [listError, setListError] = useState(false);
  const [action, setAction] = useState<{ kind: 'progress' | 'success' | 'error'; message: string }>();
  const busy = action?.kind === 'progress';
  const [loading, setLoading] = useState(false);
  const channel = useRef<BroadcastChannel | undefined>(undefined);
  const listRequest = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setLoading(true);
    setListError(false);
    onInventory?.(undefined);
    onTemplateInventory?.(undefined);
    try {
      const report = await apiRequest<Corpus>(endpoint, { signal: controller.signal, cache: 'no-store' });
      if (!Array.isArray(report?.sources)) throw new Error('Invalid source inventory');
      if (!controller.signal.aborted) {
        setCorpus(report);
        onTemplateInventory?.(report.sources.filter(source =>
          !source.document || report.document_formats?.includes(source.document.format)));
        onInventory?.(report.sources.filter(source => source.passages > 0).map(source => source.source_id));
      }
    } catch {
      if (!controller.signal.aborted) {
        setCorpus(undefined);
        setListError(true);
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [onInventory, onTemplateInventory]);

  useEffect(() => {
    setAction(undefined);
    if (!available) {
      setCorpus(undefined);
      setListError(false);
      setLoading(false);
      onInventory?.(undefined);
      onTemplateInventory?.(undefined);
      return;
    }
    void refresh();
    const update = () => {
      onRevision();
      void refresh();
    };
    if (typeof BroadcastChannel !== 'undefined') {
      channel.current = new BroadcastChannel('sovereign-local-knowledge');
      channel.current.onmessage = update;
    }
    window.addEventListener('focus', update);
    return () => {
      listRequest.current?.abort();
      mutation.current?.abort();
      mutation.current = null;
      channel.current?.close();
      channel.current = undefined;
      window.removeEventListener('focus', update);
    };
  }, [available, onInventory, onTemplateInventory, onRevision, refresh]);

  const formats = ['txt', 'md', ...(corpus?.document_formats ?? [])];
  const missingParsers = ['pdf', 'docx', 'xlsx'].filter(format => !formats.includes(format));
  const accept = formats.map(format => `.${format}`).join(',');
  const change = async (file: File | null, source?: Source) => {
    if (!available || !corpus || loading || mutation.current || (!file && !source)) return;
    const format = file?.name.split('.').pop()?.toLowerCase() ?? '';
    if (file) {
      if (!formats.includes(format) || !Object.hasOwn(mediaTypes, format)) {
        setAction({ kind: 'error', message: 'Unsupported file format. Choose one of the listed import formats.' });
        return;
      }
      const maxBytes = ['txt', 'md'].includes(format) ? corpus?.max_source_bytes : corpus?.max_document_bytes;
      if (file.size === 0) {
        setAction({ kind: 'error', message: 'The file is empty. Choose a file that contains readable content.' });
        return;
      }
      if (maxBytes !== undefined && file.size > maxBytes) {
        setAction({ kind: 'error', message: `Choose a ${format.toUpperCase()} file of at most ${maxBytes / 1024} KiB.` });
        return;
      }
    }
    const controller = new AbortController();
    mutation.current = controller;
    setAction({ kind: 'progress', message: file ? `Reading ${file.name} for local knowledge…` : `Removing ${source?.label}…` });
    const params = new URLSearchParams();
    if (file) params.set('filename', file.name);
    if (source) params.set('revision', String(source.revision));
    const path = endpoint + '/sources' + (source ? '/' + encodeURIComponent(source.source_id) : '');
    try {
      let message: string;
      let changed = true;
      if (file) {
        const saved = await apiRequest<Source>(path + '?' + params, {
          method: source ? 'PUT' : 'POST', signal: controller.signal,
          body: file, headers: { 'Content-Type': mediaTypes[format] },
        });
        if (!saved?.source_id || (source ? saved.source_id !== source.source_id ||
            (saved.revision !== source.revision && saved.revision !== source.revision + 1) : saved.revision !== 1)) {
          throw new Error('Invalid source acknowledgement');
        }
        changed = !source || saved.revision !== source.revision;
        message = !source ? `Source registered at revision ${saved.revision}.`
          : changed ? `Source updated to revision ${saved.revision}. Citations to revision ${source.revision} can no longer be verified.`
            : `The source still matches revision ${saved.revision}.`;
      } else {
        const removed = await apiRequest<{ removed: boolean }>(path + '?' + params, { method: 'DELETE', signal: controller.signal });
        if (removed?.removed !== true) throw new Error('Invalid removal acknowledgement');
        message = 'Source removed. Citations to this source can no longer be verified.';
      }
      if (controller.signal.aborted) return;
      if (changed) {
        onRevision();
        channel.current?.postMessage('changed');
      }
      await refresh();
      if (!controller.signal.aborted) setAction({ kind: 'success', message });
    } catch (failure) {
      if (controller.signal.aborted) return;
      const status = failure instanceof ApiError ? failure.status : undefined;
      if (status === 409 || status === 404) {
        onRevision();
        await refresh();
      }
      if (!controller.signal.aborted) setAction({ kind: 'error', message: sourceChangeError(failure, file) });
    } finally {
      if (mutation.current === controller) {
        mutation.current = null;
      }
    }
  };

  return (
    <details id="local-knowledge-panel" className="border-t border-slate-200 px-5 py-2 text-sm text-slate-700">
      <summary className="cursor-pointer font-medium">
        Local knowledge · {!available ? checking ? 'checking availability' : 'unavailable' : corpus ? `${corpus.sources.length} sources${active ? ' · selected for Chat' : ''}`
          : listError ? 'source list unavailable' : 'loading sources'}
      </summary>
      {!available && active && <button type="button" className="mt-2 text-xs underline" onClick={() => setActive(false)}>
        Use general chat
      </button>}
      {available && (
        <div className="mt-2 max-h-[38dvh] space-y-2 overflow-y-auto text-xs">
          <p>Registered sources are available for text matching in the local corpus. Composer image attachments are conversation inputs separate from the corpus.</p>
          <p>Use bounded TXT or XLSX content within the local extraction limits. XLSX requires an available parser.
            CSV attachments are a separate standard-profile Chat workflow. Local development does not expose CSV attachments or CSV registration.</p>
          {corpus && !loading && <p>Import formats · {formats.map(format => format.toUpperCase()).join(', ')}.
            {missingParsers.length > 0 && ` Unavailable parsers · ${missingParsers.map(format => format.toUpperCase()).join(', ')}.`}</p>}
          {loading && <p role="status">Loading local sources…</p>}
          {!loading && corpus?.sources.length === 0 && <p>No local sources registered. Import a file, then choose a source to ask about it in Chat.</p>}
          {listError && <p role="alert">Local sources could not be loaded.</p>}
          <button type="button" disabled={busy || loading} className="underline focus-visible:outline"
            onClick={() => { onRevision(); void refresh(); }}>
            {listError ? 'Retry source list' : 'Refresh source list'}
          </button>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={active} disabled={!active && (busy || loading || !corpus?.sources.some(source => source.passages > 0))}
              onChange={event => setActive(event.target.checked)} />
            Answer from local sources
          </label>
          {active && <fieldset className="flex flex-wrap gap-3">
            <legend className="font-medium">Registered source scope for the next task</legend>
            <label className="flex items-center gap-1">
              <input type="radio" checked={selection === null} onChange={() => setSelection(null)} />
              All my registered local sources
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" checked={selection !== null} onChange={() => setSelection([])} />
              Selected sources
            </label>
            {corpus && !loading && !busy && <p className="basis-full break-words">{selection === null
              ? 'The server checks the registered revisions when preparing the task.'
              : corpus.sources.filter(source => selection.includes(source.source_id))
                .map(source => `${source.label} (revision ${source.revision})`).join(', ')}</p>}
            {selection?.length === 0 && <span role="status">Choose at least one registered source.</span>}
            {corpus && selection?.some(id => !corpus.sources.some(source => source.source_id === id)) &&
              <button type="button" className="underline" onClick={() => setSelection(
                selection.filter(id => corpus.sources.some(source => source.source_id === id)),
              )}>Clear removed selections</button>}
          </fieldset>}
          {corpus && <p>{corpus.sources.length} of {corpus.max_sources} sources · {corpus.retention} retention</p>}
          <label className="flex flex-wrap items-center gap-2">
            Import an authorized local file
            <input type="file" accept={accept} disabled={busy || loading || !corpus}
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void change(file);
              }} />
          </label>
          {action && <p role={action.kind === 'error' ? 'alert' : 'status'}
            className={action.kind === 'error' ? 'text-rose-800' : undefined}>{action.message}</p>}
          <ul className="space-y-2">
            {corpus?.sources.map(source => (
              <li key={source.source_id} className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
                {active && selection !== null && <input type="checkbox" aria-label={`Select ${source.label}`}
                  checked={selection.includes(source.source_id)} onChange={event => setSelection(event.target.checked
                    ? [...selection, source.source_id] : selection.filter(id => id !== source.source_id))} />}
                <span className="break-all font-medium">{source.label}</span>
                <span>Revision {source.revision} · {source.passages} {source.passages === 1 ? 'passage' : 'passages'}</span>
                <span>{source.document ? `${source.document.format.toUpperCase()} · ${
                  source.document.status === 'partial' ? 'Partially extracted'
                    : source.document.status === 'ready' ? 'Extracted' : 'Extraction status unavailable'}`
                  : `${source.label.toLowerCase().endsWith('.md') ? 'Markdown' : 'TXT'} · Text available`}</span>
                <label className="cursor-pointer underline focus-within:outline">
                  Replace source
                  <input type="file" className="sr-only" accept={accept} disabled={busy || loading} aria-label={`Replace ${source.label}`}
                    onChange={event => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (file) void change(file, source);
                    }} />
                </label>
                <button type="button" className="underline focus-visible:outline" aria-label={`Remove ${source.label}`}
                  disabled={busy || loading} onClick={() => void change(null, source)}>
                  Remove
                </button>
                {onAskSource && source.passages > 0 && <button type="button" className="font-medium text-blue-800 underline focus-visible:outline"
                  aria-label={`Ask about ${source.label}`} disabled={busy || loading} onClick={() => onAskSource(source.source_id)}>
                  Ask in Chat
                </button>}
                <details className="basis-full">
                  <summary className="cursor-pointer underline focus-visible:outline" aria-label={`Extraction details for ${source.label}`}>
                    Extraction details{source.document?.warnings.length ? ` (${source.document.warnings.length} warnings)` : ''}
                  </summary>
                  <div className="mt-1 space-y-1 pl-3">
                    {Number.isSafeInteger(source.bytes) && <p>Registered text size: {source.bytes} bytes.</p>}
                    {source.document?.status === 'partial' && <p>Only the extracted portions are available for local text matching.</p>}
                    {!!source.document?.warnings.length && <ul className="list-disc space-y-1 pl-4 text-amber-800" aria-label="Extraction warnings">
                      {source.document.warnings.map(warning => <li key={warning}>{
                        warning === 'Some paragraphs or cells could not be indexed without changing their structure.'
                          ? 'Some paragraphs or cells were excluded because extraction would change their structure.' : warning
                      }</li>)}
                    </ul>}
                    <p>To inspect an available passage, ask Chat about this source and open a citation in the answer.</p>
                  </div>
                </details>
              </li>
            ))}
          </ul>
          <DocumentComparison key={comparisonContext} sources={corpus?.sources} model={comparisonModel}
            checking={loading || busy || !corpus && !listError} />
          {investigationRetention === 'durable' ?
            <div className="space-y-2 border-t pt-2">
              <h2 id="saved-investigations-entry" tabIndex={-1} className="font-semibold focus-visible:outline">Saved investigations</h2>
              <SavedMaintenanceInvestigation key={`investigation:${comparisonContext ?? ''}`} sources={corpus?.sources} model={comparisonModel}
                checking={loading || busy || !corpus && !listError} citationHandoff={citationHandoff} />
            </div> :
            <MaintenanceInvestigation key={`investigation:${comparisonContext ?? ''}`} sources={corpus?.sources} model={comparisonModel}
              checking={loading || busy || !corpus && !listError} />}
        </div>
      )}
    </details>
  );
}
