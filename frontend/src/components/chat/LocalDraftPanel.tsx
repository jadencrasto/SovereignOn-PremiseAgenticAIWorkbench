import { useEffect, useRef, useState } from 'react';
import { apiRequest, ApiError } from '../../api/client';
import { workflowRequestMessage } from '../../api/workflows';
import type { ChatMessage, LocalKnowledgeResult } from '../../types';
import { draftEvidenceOptions, MAX_DRAFT_EVIDENCE_TURNS } from './localTurns';

type Finding = {
  topic: string;
  text: string;
  kind: 'source_value' | 'source_excerpt' | 'visual_interpretation' | 'comparison' | 'missing' | 'user_edited' | 'stale';
  coverage: string;
  source?: LocalKnowledgeResult['citations'][number];
  field?: NonNullable<NonNullable<LocalKnowledgeResult['coverage']>[number]['fields']>[number];
  image?: { filename: string; sha256: string; model: string };
};

type Draft = {
  id: string;
  turn_id?: string;
  revision_turn_id?: string;
  revision: number;
  format: 'docx' | 'xlsx' | 'pdf';
  title: string;
  summary: string;
  state: 'draft' | 'approved' | 'exported' | 'stale' | 'cancelled';
  exporting: boolean;
  pending_revision?: boolean;
  historical?: boolean;
  history?: number[];
  available_formats?: string[];
  change?: { parent: number; operation: string; created_at: string; sections: string[]; added: number; removed: number; unverified: number };
  layout?: { sections: { id: string; heading: string; wording?: string }[]; columns: string[]; comparison: boolean; inline_references: boolean };
  workflow_steps?: ('retrieve' | 'vision' | 'vision_unavailable' | 'draft')[];
  findings: Finding[];
};

const statusLabels = {
  source_value: 'Source-attributed value',
  source_excerpt: 'Source excerpt',
  visual_interpretation: 'Model-generated visual interpretation',
  comparison: 'Comparison of cited values',
  missing: 'Insufficient evidence',
  user_edited: 'User-edited wording, unverified',
  stale: 'Evidence unavailable',
};

const workflowLabels = {
  retrieve: 'Source evidence checked',
  vision: 'Image analyzed',
  vision_unavailable: 'Image analysis unavailable',
  draft: 'Draft assembled',
};

const draftLabels: Record<Draft['state'], string> = {
  draft: 'Draft', approved: 'Local review confirmed', exported: 'Local export ready',
  stale: 'Evidence changed', cancelled: 'Cancelled',
};

function draftStatus(draft: Draft) {
  return draft.state === 'exported' && draft.historical ? 'Local export recorded'
    : draftLabels[draft.state] ?? 'Status unavailable';
}

function location(finding: Finding) {
  const source = finding.source;
  if (!source) return '';
  const locator = finding.field?.document_locator ?? source.document_locator;
  if (!locator) return `${source.line_end && source.line_end > source.line
    ? `lines ${source.line}–${source.line_end}` : `line ${source.line}`}, span ${source.start}–${source.end}`;
  if (locator.format === 'xlsx') return `${locator.sheet}!${locator.cell ?? locator.range ?? ''}`;
  if (locator.format === 'pdf') return `page ${locator.page}${locator.block ? `, block ${locator.block}` : ''}`;
  if (locator.paragraph) return `paragraph ${locator.paragraph}`;
  return `table ${locator.table}, row ${locator.row}${locator.column ? `, column ${locator.column}` : ''}`;
}

type Props = {
  sessionId: string;
  retention?: 'disposable' | 'durable';
  messages: ChatMessage[];
  refreshKey: string;
  selected: string[];
  onSelection: (ids: string[]) => void;
  reviewTurnId?: string;
  activityReviewTurnId?: string;
  onBackToActivity?: () => void;
  reviewDraftId?: string;
  draftTarget?: { id: string; revision: number };
  onDraftTarget?: (target?: { id: string; revision: number }) => void;
};

type Edit = { id: string; revision: number; title: string; summary: string; wording: Record<number, string> };

export function LocalDraftPanel({ sessionId, retention, messages, refreshKey, selected, onSelection,
  reviewTurnId, reviewDraftId, activityReviewTurnId, onBackToActivity, draftTarget, onDraftTarget }: Props) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [edit, setEdit] = useState<Edit>();
  const [action, setAction] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');
  const generation = useRef(0);
  const [historical, setHistorical] = useState<{ id: string; revision: number; preview?: Draft }>();
  const historyRequest = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const cancellation = useRef<AbortController | null>(null);
  const base = `/api/chat/sessions/${encodeURIComponent(sessionId)}/drafts`;
  const [loadedBase, setLoadedBase] = useState(base);
  useEffect(() => {
    setLoadedBase(base);
    setDrafts([]);
    setListState('loading');
    setEdit(undefined);
    setAction('');
    setError('');
    return () => {
      historyRequest.current?.abort();
      mutation.current?.abort();
      cancellation.current?.abort();
      historyRequest.current = mutation.current = cancellation.current = null;
    };
  }, [base]);
  useEffect(() => {
    if (action) return;
    setListState('loading');
    const controller = new AbortController();
    const version = ++generation.current;
    historyRequest.current?.abort();
    setHistorical(undefined);
    void apiRequest<{ drafts: Draft[] }>(base, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted && generation.current === version) {
        setDrafts(result.drafts);
        setListState('ready');
        const ownRevision = result.drafts.find(row => row.id === draftTarget?.id && row.revision_turn_id &&
          row.revision_turn_id === reviewTurnId);
        if (ownRevision && ownRevision.revision !== draftTarget?.revision) {
          onDraftTarget?.({ id: ownRevision.id, revision: ownRevision.revision });
        }
      }
    }).catch(failure => {
      if (!controller.signal.aborted && generation.current === version) {
        setDrafts([]);
        setListState('error');
        setError(workflowRequestMessage(failure, 'Local drafts could not be loaded.'));
      }
    });
    return () => controller.abort();
  }, [base, refreshKey, reload, action]);

  async function showRevision(draft: Draft, revision: number) {
    historyRequest.current?.abort();
    if (revision === draft.revision) {
      setHistorical(undefined);
      return;
    }
    setHistorical({ id: draft.id, revision });
    setError('');
    const controller = new AbortController();
    historyRequest.current = controller;
    try {
      const preview = await apiRequest<Draft>(`${base}/${encodeURIComponent(draft.id)}/revisions/${revision}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (preview.id !== draft.id || preview.revision !== revision) throw new Error('Unexpected revision');
      setHistorical({ id: draft.id, revision, preview });
    } catch (error) {
      if (controller.signal.aborted) return;
      setHistorical(undefined);
      setError(workflowRequestMessage(error, 'The earlier draft revision could not be loaded.'));
      if (error instanceof ApiError && error.status === 409) {
        setReload(value => value + 1);
      }
    }
  }

  const evidence = draftEvidenceOptions(messages);
  const available = new Set(evidence.map(row => row.id));
  const unavailable = selected.filter(id => !available.has(id));
  const visibleEvidence = evidence.filter((row, index) => index < 10 || selected.includes(row.id));

  async function change(draft: Draft, operation: 'edit' | 'approve' | 'export' | 'cancel-export' | 'cancel-workflow' | 'remove') {
    const isCancellation = operation === 'cancel-export' || operation === 'cancel-workflow';
    if (loadedBase !== base || !drafts.includes(draft) || cancellation.current ||
        (mutation.current && !isCancellation)) return;
    const controller = new AbortController();
    const request = isCancellation ? cancellation : mutation;
    request.current = controller;
    const requestPath = `${base}/${encodeURIComponent(draft.id)}`;
    const url = operation === 'edit' ? requestPath : operation === 'remove'
      ? `${requestPath}?revision=${draft.revision}` : `${requestPath}/${operation}`;
    const method = operation === 'edit' ? 'PATCH' : operation === 'remove' ? 'DELETE' : 'POST';
    const body = operation === 'edit' && edit
      ? { revision: edit.revision, title: edit.title, summary: edit.summary, wording: edit.wording }
      : { revision: draft.revision };
    if (!mutation.current || !isCancellation) setAction(`${operation}:${draft.id}`);
    setError('');
    generation.current++;
    historyRequest.current?.abort();
    setHistorical(undefined);
    try {
      const result = await apiRequest<Draft>(url, { method, signal: controller.signal,
        ...(method === 'DELETE' ? {} : { body: JSON.stringify(body) }) });
      if (controller.signal.aborted) return;
      if (operation === 'remove') setDrafts(current => current.filter(row => row.id !== draft.id));
      else if (operation !== 'cancel-export' && result.id === draft.id) {
        setDrafts(current => current.map(row => row.id === result.id && row.revision <= result.revision &&
          !(row.state === 'cancelled' && row.revision === result.revision) ? result : row));
      }
      if (operation === 'edit') setEdit(undefined);
    } catch (error) {
      if (controller.signal.aborted) return;
      setError(workflowRequestMessage(error, operation === 'export'
        ? 'The local export could not be completed.' : 'The draft operation could not be completed.'));
      if (operation === 'edit') setEdit(undefined);
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!mutation.current && !cancellation.current) {
          setAction('');
          setReload(value => value + 1);
        }
      }
    }
  }

  const linkedDraft = (draft: Draft) => Boolean(activityReviewTurnId &&
    [draft.turn_id, draft.revision_turn_id].includes(activityReviewTurnId));
  const reviewing = (draft: Draft) => activityReviewTurnId ? linkedDraft(draft) : reviewDraftId ? draft.id === reviewDraftId :
    Boolean(reviewTurnId && [draft.turn_id, draft.revision_turn_id].includes(reviewTurnId));
  if (loadedBase !== base) return null;
  return (
    <details id="local-draft-panel" open={drafts.some(reviewing) || undefined}
      className="shrink-0 border-t border-slate-200 px-5 py-2 text-sm text-slate-700">
      <summary className="cursor-pointer font-medium">Drafts{drafts.length ? ` (${drafts.length})` : ''}
        {drafts.some(draft => draft.state === 'draft') && ' · Awaiting review'}
      </summary>
      <div className="max-h-[40vh] space-y-3 overflow-y-auto py-2">
        {retention && <p className="text-xs">{retention === 'durable'
          ? 'Drafts are retained with local conversation history.'
          : 'Drafts last for this local run.'}</p>}
        <p className="text-xs">After checking a cited passage, ask Chat to prepare a report or spreadsheet. Select evidence turns below to use specific answers, or leave the selection empty to use the latest eligible knowledge answer.</p>
        <p className="text-xs">Drafts, reviews and exports stay local. Review applies to one revision. An edit creates a new revision that requires a new review before export.</p>
        {draftTarget && <p className="text-xs">Chat is targeting the selected draft at revision {draftTarget.revision}.{' '}
          <button type="button" className="underline" onClick={() => onDraftTarget?.()}>Clear draft target</button>
        </p>}
        <button type="button" className="text-xs underline" disabled={!!action || listState === 'loading'}
          onClick={() => { setError(''); setReload(value => value + 1); }}>Refresh drafts</button>
        {listState === 'loading' && <p role="status" className="text-xs">Checking local drafts…</p>}
        {listState === 'ready' && drafts.length === 0 && <p className="text-xs">No drafts in this conversation yet.</p>}
        {(visibleEvidence.length > 0 || selected.length > 0) && <fieldset className="space-y-1 text-xs">
          <legend className="font-medium">Evidence turns (up to five)</legend>
          {visibleEvidence.map(row => <label key={row.id} className="flex items-baseline gap-2">
            <input type="checkbox" checked={selected.includes(row.id)}
              disabled={!selected.includes(row.id) && selected.length >= MAX_DRAFT_EVIDENCE_TURNS}
              onChange={event => onSelection(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
            <span className="truncate">{row.label}</span>
          </label>)}
          {unavailable.length > 0 && <p role="status">
            {unavailable.length} selected {unavailable.length === 1 ? 'answer is' : 'answers are'} unavailable.
            {' '}Wait for conversation refresh or <button type="button" className="underline"
              onClick={() => onSelection(selected.filter(id => available.has(id)))}>remove unavailable evidence</button>.
          </p>}
          {selected.length > 0 && <button type="button" className="underline" onClick={() => onSelection([])}>Clear evidence selection</button>}
        </fieldset>}
        {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
        {activityReviewTurnId && <div className="space-y-1 text-xs">
          {onBackToActivity && <button type="button" className="text-blue-800 underline focus-visible:outline"
            onClick={onBackToActivity}>Back to workflow activity</button>}
          <p role="status">{listState === 'loading' ? 'Checking drafts for this turn…' : listState === 'error'
            ? 'Draft availability could not be confirmed.' : drafts.some(linkedDraft)
              ? 'Drafts linked to this turn are marked below. Check revision history for earlier content.'
              : 'No listed draft is linked to this turn.'}</p>
        </div>}
        {drafts.map(draft => {
          const editing = edit?.id === draft.id ? edit : undefined;
          const exporting = action === `export:${draft.id}` || draft.exporting;
          const prior = historical?.id === draft.id ? historical : undefined;
          return <details key={draft.id} open={reviewing(draft) || undefined}
            className="rounded border border-slate-200 p-2">
            <summary className="cursor-pointer break-words font-medium">
              {linkedDraft(draft) && 'Linked to selected turn · '}{draft.title} · {draft.format.toUpperCase()} · current revision {draft.revision} · {draft.pending_revision ? 'Refinement interrupted' : draftStatus(draft)}
            </summary>
            {draft.state === 'draft' && !draft.pending_revision && <p className="my-2 text-xs">
              Confirm local review of revision {draft.revision} to request an export.
            </p>}
            {draft.pending_revision && <p role="status" className="my-2 text-xs">A refinement was interrupted. Retry the chat turn to finish it.</p>}
            {draft.change && <p className="my-2 text-xs">
              Previous revision {draft.change.parent} · {draft.change.operation.replaceAll('_', ' ')}
              {draft.change.sections.length > 0 && ` · ${draft.change.sections.join(', ')}`}
              {` · ${draft.change.added} findings added or changed · ${draft.change.removed} removed or replaced · ${draft.change.unverified} edited findings unverified`}
            </p>}
            {!!draft.history?.length && !draft.pending_revision && <label className="flex gap-2 text-xs">Compare with earlier revision
              <select disabled={!!action} value={prior?.revision ?? draft.revision} onChange={event => void showRevision(draft, Number(event.target.value))}>
                <option value={draft.revision}>Current revision</option>
                {[...draft.history].reverse().map(revision => <option key={revision} value={revision}>Revision {revision}</option>)}
              </select>
            </label>}
            {prior && <section className="my-2 rounded border p-2 text-xs">
              {prior.preview ? <>
                <h4 className="font-medium">Revision {prior.revision} · {draftStatus(prior.preview)} · read-only</h4>
                <p>{prior.preview.title} · {prior.preview.format.toUpperCase()}</p>
                <p>Summary wording is unverified. {prior.preview.summary}</p>
                <ol>{prior.preview.findings.map((row, index) => <li key={index} className="break-words">
                  {index + 1}. {row.text} · {statusLabels[row.kind]}{row.source && ` · ${row.source.label} · ${location(row)}`}
                </li>)}</ol>
              </> : <p role="status">Loading earlier revision.</p>}
            </section>}
            {draft.workflow_steps && !draft.pending_revision && <p className="my-2 text-xs text-slate-600">
              {draft.state === 'cancelled' ? 'Workflow cancelled.' : draft.state === 'stale' ? 'Evidence changed. Start a new workflow.' :
                [...draft.workflow_steps.map(step => workflowLabels[step]),
                  draft.state === 'exported' ? 'Export ready' : draft.exporting ? 'Exporting' :
                  draft.state === 'approved' ? 'Ready to export' : 'Awaiting your local review'].join(' · ')}
            </p>}
            {editing ? <div className="my-2 grid gap-2">
              <label className="grid">Title
                <input className="rounded border px-2 py-1" maxLength={160} value={editing.title}
                  onChange={event => setEdit({...editing, title: event.target.value})} />
              </label>
              <label className="grid">Executive summary
                <textarea className="rounded border p-2" maxLength={2000} value={editing.summary}
                  onChange={event => setEdit({...editing, summary: event.target.value})} />
              </label>
            </div> : <p className="my-2 whitespace-pre-wrap break-words text-xs">Summary wording is unverified. {draft.summary}</p>}
            {draft.layout && <div className="my-2 space-y-1 text-xs">
              <p>{draft.layout.sections.map(section => section.heading).join(' · ')}</p>
              {draft.layout.sections.filter(section => section.wording).map(section => <p key={section.id} className="break-words">
                {section.heading} · Unverified wording · {section.wording}
              </p>)}
              {draft.layout.comparison && <p>Includes a source-value comparison table.</p>}
              {draft.format === 'xlsx' && <p>{draft.layout.columns.join(' · ')}</p>}
              {draft.layout.inline_references && <p>Includes references alongside findings.</p>}
              {draft.available_formats && <p>Export formats · {draft.available_formats.map(format => format.toUpperCase()).join(', ')}</p>}
            </div>}
            <ol className="space-y-2">
              {draft.findings.map((finding, index) => <li key={index} className="rounded bg-slate-50 p-2 text-xs">
                <p className="font-medium">{finding.topic}</p>
                <p>{statusLabels[finding.kind]}{finding.coverage === 'conflict' && finding.kind !== 'user_edited' && ' · Conflicting evidence'}</p>
                <p className="whitespace-pre-wrap break-words">{finding.text}</p>
                {editing && <label className="mt-1 grid">Replace wording
                  <input className="rounded border px-2 py-1" maxLength={2000} value={editing.wording[index] ?? ''}
                    onChange={event => {
                      const wording = {...editing.wording};
                      if (event.target.value) wording[index] = event.target.value;
                      else delete wording[index];
                      setEdit({...editing, wording});
                    }} />
                </label>}
                {finding.source && <details className="mt-1">
                  <summary className="cursor-pointer break-words">{finding.kind === 'user_edited' ? 'Original reference · ' : ''}
                    {finding.source.label} · {location(finding)} · revision {finding.source.revision}</summary>
                  {finding.field?.attribute && <p className="mt-1 break-words">
                    {[finding.field.header || finding.field.attribute.replaceAll('_', ' '),
                      ...(finding.field.equipment ?? []), ...(finding.field.conditions ?? [])].join(' · ')}
                  </p>}
                  {finding.field?.value && <p className="break-words">Source value · {finding.field.value}
                    {finding.field.unit && !finding.field.value.endsWith(finding.field.unit) ? ` ${finding.field.unit}` : ''}
                  </p>}
                  <p className="whitespace-pre-wrap break-words">{finding.source.excerpt}</p>
                </details>}
                {finding.image && <details className="mt-1">
                  <summary className="cursor-pointer break-words">{finding.image.filename} · {finding.image.model}</summary>
                  <p className="break-all">SHA-256 {finding.image.sha256}</p>
                </details>}
              </li>)}
            </ol>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
              {editing ? <>
                <button type="button" className="underline" disabled={!!action}
                  onClick={() => void change(draft, 'edit')}>Save revision</button>
                <button type="button" className="underline" onClick={() => setEdit(undefined)}>Cancel edits</button>
              </> : <>
                {draft.state !== 'stale' && draft.state !== 'cancelled' && !draft.pending_revision && <>
                  <button type="button" disabled={!!action || exporting} className="underline"
                    onClick={() => setEdit({id: draft.id, revision: draft.revision, title: draft.title, summary: draft.summary, wording: {}})}>Edit</button>
                  {draft.state === 'draft' && <button type="button" disabled={!!action} className="underline"
                    onClick={() => void change(draft, 'approve')}>Confirm local review of revision {draft.revision}</button>}
                  {draft.state === 'approved' && !exporting && <button type="button" disabled={!!action} className="underline"
                    onClick={() => void change(draft, 'export')}>Export locally</button>}
                  {draft.state === 'exported' && !draft.historical && <a className="underline"
                    href={`${base}/${encodeURIComponent(draft.id)}/download?revision=${draft.revision}`}
                    aria-label={`Download ${draft.format.toUpperCase()} revision ${draft.revision}`}>Download {draft.format.toUpperCase()}</a>}
                </>}
                {onDraftTarget && !draft.pending_revision && draft.state !== 'cancelled' && <button type="button"
                  className="underline" disabled={!!action || exporting}
                  onClick={() => onDraftTarget({ id: draft.id, revision: draft.revision })}>Refine this draft</button>}
                {draft.state === 'stale' && <p role="status">A source or image changed. Select current sources to regenerate this draft in chat.</p>}
                {draft.workflow_steps && !draft.pending_revision && ['draft', 'approved'].includes(draft.state) &&
                  <button type="button" className="underline" onClick={() => void change(draft, 'cancel-workflow')}>Cancel workflow</button>}
                {!exporting && <button type="button" disabled={!!action} className="underline"
                  onClick={() => void change(draft, 'remove')}>Remove draft</button>}
              </>}
              {exporting && <>
                <span role="status">Generating local export.</span>
                <button type="button" className="underline" onClick={() => void change(draft, 'cancel-export')}>Cancel export</button>
              </>}
            </div>
          </details>;
        })}
      </div>
    </details>
  );
}
