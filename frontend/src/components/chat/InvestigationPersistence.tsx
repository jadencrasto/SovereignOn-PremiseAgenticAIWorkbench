import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import type { TemplateIdentity } from './investigationTemplates';
import type { CitationCue } from './EvidenceInspection';

const base = '/api/chat/local-investigations';
const parameter = 'investigation';
export const recordFields = [
  ['title', 'Investigation title', 120], ['equipment', 'Equipment identifier', 120],
  ['description', 'Equipment type or description', 240], ['area', 'Location or plant area', 240],
  ['problem', 'Reported problem', 2000], ['symptoms', 'Observed symptoms', 2000],
  ['measurements', 'User-provided measurements', 2000], ['context', 'Time or operating context', 2000],
  ['notes', 'Investigator notes', 2000], ['hypotheses', 'Unverified hypotheses', 2000], ['unknowns', 'Missing information', 2000],
] as const;
type Field = typeof recordFields[number][0];
export type WorkingRecord = Partial<Record<Field, string>>;
type Content = WorkingRecord & { template: TemplateIdentity | null };
type Lifecycle = 'draft' | 'active' | 'completed' | 'archived';
type Operation = 'activate' | 'complete' | 'reopen' | 'archive' | 'restore';
export type SavedInvestigation = {
  id: string; owner_id: string; version: number; schema_version: 1; lifecycle: Lifecycle;
  content: Content; created_at: string; updated_at: string;
};
type Progress = {
  missing_information: boolean; evidence: number; evidence_attention: number; conclusions: number;
  conclusion_attention: number; actions: number; action_attention: number; actions_completed: number; suggestions: number;
  suggestion_attention: number; report: 'none' | 'stale' | 'generated' | 'acknowledged' | 'rejected';
};
type LibraryArea = 'overview' | 'equipment' | 'evidence' | 'conclusion' | 'report';
type Summary = Pick<SavedInvestigation, 'id' | 'lifecycle' | 'version' | 'updated_at'> & {
  title: string; equipment?: string; area?: string; problem?: string; progress?: Progress;
};
type Page = { items: Summary[]; next_offset: number | null; lifecycle_counts?: Record<Lifecycle, number> };
const lifecycleLabels = { draft: 'Draft', active: 'Active', completed: 'Completed', archived: 'Archived' };
const reportLabels = { none: 'Not generated', stale: 'Stale · Regenerate', generated: 'Awaiting acknowledgement',
  acknowledged: 'Acknowledged', rejected: 'Rejected · Regenerate' };
export type PersistenceSession = {
  initial?: SavedInvestigation;
  initialArea?: LibraryArea;
  citationSearch?: CitationCue;
  citationSearchAvailable?: boolean;
  onPersisted: (record: SavedInvestigation) => void;
  onDirty: (dirty: boolean) => void;
};
type OperationState = 'loading' | 'checking' | 'creating' | 'saving' | 'transitioning';
const lifecycleActions: Record<Lifecycle, [Operation, string][]> = {
  draft: [['activate', 'Activate investigation'], ['archive', 'Archive investigation']],
  active: [['complete', 'Complete investigation'], ['archive', 'Archive investigation']],
  completed: [['reopen', 'Reopen investigation'], ['archive', 'Archive investigation']],
  archived: [['restore', 'Restore investigation']],
};

const idValid = (value: string | null) => Boolean(value && /^[0-9a-f]{32}$/.test(value));

function draftFields(content: Content): WorkingRecord {
  return Object.fromEntries(recordFields.flatMap(([key]) => typeof content[key] === 'string' ? [[key, content[key]]] : []));
}

export function savedFields(record?: SavedInvestigation): WorkingRecord {
  return record ? draftFields(record.content) : {};
}

function normalized(content: Content) {
  return JSON.stringify({ ...draftFields(content), template: content.template });
}

function validateRecord(item: SavedInvestigation, expectedId?: string) {
  if (!item || !idValid(item.id) || (expectedId && item.id !== expectedId) || item.schema_version !== 1 ||
      !Number.isInteger(item.version) || item.version < 1 || !Object.hasOwn(lifecycleActions, item.lifecycle) ||
      typeof item.content?.title !== 'string' || typeof item.content?.problem !== 'string' ||
      recordFields.some(([key]) => item.content[key] != null && typeof item.content[key] !== 'string')) {
    throw new Error('Invalid investigation response');
  }
  return item;
}

function failureMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) return 'Unauthorized to access saved investigations. Sign in with the local account.';
    if (error.status === 404) return 'Investigation not found.';
    if (error.status === 409) return 'Conflict. Changes are unsaved. Explicitly reload the server version to reconcile.';
    if (error.status === 422 || error.status === 413) return 'Investigation content was rejected. Check the fields and size before saving.';
  }
  return 'Investigation persistence unavailable. Changes are unsaved.';
}

export function useInvestigationPersistence(session: PersistenceSession | undefined, content: Content,
  apply: (record: SavedInvestigation) => void) {
  const [saved, setSaved] = useState(session?.initial);
  const [busy, setBusy] = useState<OperationState>();
  const [message, setMessage] = useState(session?.initial ? 'Loaded from SQLite.' : '');
  const [conflict, setConflict] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const latestSaved = useRef(saved);
  latestSaved.current = saved;
  const dirty = saved ? normalized(content) !== normalized(saved.content) : recordFields.some(([field]) => Boolean(content[field]));
  const readOnly = saved?.lifecycle === 'completed' || saved?.lifecycle === 'archived';

  useEffect(() => () => controller.current?.abort(), []);
  const perform = async (status: OperationState, suffix: string, method: string, body?: unknown) => {
    if (!session || controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(status);
    setMessage('');
    try {
      const response = validateRecord(await apiRequest<SavedInvestigation>(base + suffix, {
        method, signal: request.signal, cache: 'no-store', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), saved?.id);
      if (request.signal.aborted || controller.current !== request) return;
      if (latestSaved.current && response.version < latestSaved.current.version) {
        throw new Error('The saved version advanced during the request');
      }
      if (!saved ? response.version !== 1 || response.lifecycle !== 'draft'
        : method === 'GET' ? response.version < saved.version : response.version !== saved.version + 1) {
        throw new Error('Unexpected investigation version');
      }
      if (status === 'checking' && saved && response.version !== saved.version &&
          normalized(response.content) !== normalized(content)) {
        setConflict(true);
        setMessage('A newer server version exists. Your draft is kept. Reload explicitly to replace the draft.');
        return;
      }
      setSaved(response);
      if (status !== 'checking') apply(response);
      session.onPersisted(response);
      setConflict(false);
      setMessage(status === 'checking' ? 'Server version checked. Compare any remaining draft before saving.'
        : status === 'loading' ? 'Loaded server version.' : 'Saved to SQLite.');
    } catch (error) {
      if (!request.signal.aborted && controller.current === request) {
        const uncertain = !(error instanceof ApiError) || error.status >= 500 || error.status === 408;
        if (method !== 'GET') setConflict(uncertain || error instanceof ApiError && error.status === 409);
        setMessage(method !== 'GET' && uncertain
          ? saved ? 'Save outcome unknown. Check the server version before retrying. Your draft is kept.'
            : 'Creation outcome unknown. Check the investigation library for the draft before creating another.'
          : failureMessage(error));
      }
    } finally {
      if (controller.current === request && !request.signal.aborted) {
        controller.current = null;
        setBusy(undefined);
      }
    }
  };

  return {
    saved, busy, message, conflict, dirty, readOnly,
    observeVersion: (id: string, expected: number, next: number) => setSaved(previous =>
      previous?.id === id && previous.version === expected ? { ...previous, version: next } : previous),
    create: () => {
      if (!saved && !conflict && content.title?.trim() && content.problem?.trim()) void perform('creating', '', 'POST', JSON.parse(normalized(content)));
    },
    save: () => {
      if (saved && dirty && !readOnly && !conflict && content.title?.trim() && content.problem?.trim()) {
        void perform('saving', '/' + saved.id, 'PUT', { expected_version: saved.version, content: JSON.parse(normalized(content)) });
      }
    },
    reload: () => {
      if (saved && (!dirty || window.confirm('Replace the unsaved record fields with the server version?'))) {
        void perform('loading', '/' + saved.id, 'GET');
      }
    },
    check: () => { if (saved) void perform('checking', '/' + saved.id, 'GET'); },
    transition: (operation: Operation) => {
      if (saved && !dirty && !conflict) void perform('transitioning', '/' + saved.id + '/transition', 'POST',
        { expected_version: saved.version, operation });
    },
  };
}

export function InvestigationPersistenceControls({ state, valid }: {
  state: ReturnType<typeof useInvestigationPersistence>; valid: boolean;
}) {
  const { saved, busy, readOnly, dirty, conflict } = state;
  return <section aria-label="Saved investigation record" className="space-y-2 rounded border p-2">
    {saved ? <>
      <p className="break-all">Investigation ID {saved.id} · {saved.lifecycle} · Version {saved.version}</p>
      {readOnly && <p>{saved.lifecycle === 'archived' ? 'Archived' : 'Completed'} record · Read-only</p>}
    </> : <p>Create a saved draft from the investigation title and reported problem in Equipment details.</p>}
    <p>Lifecycle describes investigation progress. It grants no maintenance or operational authority.</p>
    {busy && <p role="status">{{ loading: 'Loading server record…', checking: 'Checking server version…', creating: 'Creating investigation…',
      saving: 'Saving investigation…', transitioning: 'Updating investigation lifecycle…' }[busy]}</p>}
    {state.message && <p role="status">{state.message}</p>}
    {dirty && <p>Record fields have unsaved changes.</p>}
    {saved && <div className="flex flex-wrap gap-3">
      {!readOnly && <button type="button" className="underline disabled:opacity-50" disabled={!valid || !dirty || !!busy || conflict}
        onClick={state.save}>Save investigation changes</button>}
      <button type="button" className="underline disabled:opacity-50" disabled={!!busy} onClick={state.reload}>Reload server version</button>
      {conflict && <button type="button" className="underline focus-visible:outline" disabled={!!busy}
        onClick={state.check}>Check server version and keep draft</button>}
      {lifecycleActions[saved.lifecycle].map(([operation, label]) =>
        <button type="button" className="underline disabled:opacity-50" key={operation} disabled={dirty || !!busy || conflict}
          onClick={() => state.transition(operation)}>{label}</button>)}
    </div>}
    <p>The saved record includes the selected template. Template field values and timeline edits stay in this workspace.</p>
    <p>Saved records retain explicitly attached evidence with its current or historical role, saved conclusions and actions,
      and versioned reports with their review state.</p>
  </section>;
}

function remember(id?: string) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(parameter, id);
  else url.searchParams.delete(parameter);
  window.history.replaceState(window.history.state, '', url);
}

export function InvestigationLibrary({ children, citationHandoff }: {
  children: (session: PersistenceSession, key: number) => ReactNode;
  citationHandoff?: CitationCue;
}) {
  const [initial, setInitial] = useState<SavedInvestigation>();
  const [profileKey, setProfileKey] = useState(0);
  const [inLibrary, setInLibrary] = useState(true);
  const [citationSearch, setCitationSearch] = useState<CitationCue>();
  const latestCue = useRef(citationHandoff);
  latestCue.current = citationHandoff;
  const [initialArea, setInitialArea] = useState<LibraryArea>('overview');
  const [search, setSearch] = useState('');
  const [lifecycle, setLifecycle] = useState<Lifecycle | ''>('');
  const [applied, setApplied] = useState({ search: '', lifecycle: '' });
  const [activeId, setActiveId] = useState<string>();
  const [busy, setBusy] = useState<'list' | 'load'>();
  const [notice, setNotice] = useState('');
  const [page, setPage] = useState<Page>();
  const [offset, setOffset] = useState(0);
  const dirty = useRef(false);
  const libraryHeading = useRef<HTMLHeadingElement>(null);
  const workspace = useRef<HTMLFieldSetElement>(null);
  const restoreFocus = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const onDirty = useRef((value: boolean) => { dirty.current = value; }).current;

  const request = async <T,>(kind: 'list' | 'load', path: string, apply: (value: T) => void) => {
    if (controller.current) return;
    const pending = new AbortController();
    controller.current = pending;
    setBusy(kind);
    setNotice('');
    try {
      const response = await apiRequest<T>(base + path, { signal: pending.signal, cache: 'no-store' });
      if (!pending.signal.aborted && controller.current === pending) apply(response);
    } catch (error) {
      if (!pending.signal.aborted && controller.current === pending) setNotice(failureMessage(error));
    } finally {
      if (controller.current === pending && !pending.signal.aborted) {
        controller.current = null;
        setBusy(undefined);
      }
    }
  };

  const open = (id: string, area: LibraryArea = 'overview', cue?: CitationCue) => {
    if (!idValid(id)) return;
    void request<SavedInvestigation>('load', '/' + id, item => {
      const record = validateRecord(item, id);
      if (cue && (latestCue.current !== cue || cue.signal.aborted || record.owner_id !== cue.owner ||
          (record.lifecycle !== 'draft' && record.lifecycle !== 'active'))) {
        setNotice('The cited passage or destination could not be verified.');
        return;
      }
      setCitationSearch(cue);
      setInitial(record);
      setInitialArea(area);
      setInLibrary(false);
      setActiveId(id);
      setProfileKey(key => key + 1);
      dirty.current = false;
      remember(id);
    });
  };
  const permittedToSwitch = () => (!activeId && !dirty.current) ||
    window.confirm('Switch investigations? Unsaved edits and transient workspace material will be cleared.');

  const list = (start: number, filter = applied) => {
    const params = new URLSearchParams({ limit: '20', offset: String(start) });
    if (filter.lifecycle) params.set('lifecycle', filter.lifecycle);
    if (filter.search.trim()) params.set('q', filter.search.trim());
    void request<Page>('list', '?' + params, result => {
      if (!Array.isArray(result?.items) || result.items.length > 20 ||
          result.items.some(item => !idValid(item.id) || typeof item.title !== 'string' ||
            !Object.hasOwn(lifecycleLabels, item.lifecycle))) {
        throw new Error('Invalid investigation list');
      }
      setPage(result);
      setOffset(start);
      setApplied(filter);
    });
  };
  useEffect(() => {
    const browser = window;
    const linked = new URL(browser.location.href).searchParams.get(parameter);
    if (linked && idValid(linked)) open(linked);
    else if (linked) setNotice('Investigation not found.');
    else list(0);
    const unload = (event: BeforeUnloadEvent) => {
      if (dirty.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    browser.addEventListener('beforeunload', unload);
    return () => {
      controller.current?.abort();
      controller.current = null;
      browser.removeEventListener('beforeunload', unload);
    };
  }, []);
  useEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    (inLibrary ? libraryHeading.current : workspace.current)?.focus();
  }, [inLibrary]);

  return <section className="space-y-3" aria-label="Investigation library">
    <div className="flex flex-wrap gap-3">
      <button type="button" className="underline focus-visible:outline disabled:opacity-50" disabled={!!busy}
        onClick={() => { if (!inLibrary) restoreFocus.current = true; setInLibrary(true); list(0); }}>List saved investigations</button>
      {citationHandoff && !citationHandoff.signal.aborted && !inLibrary && citationSearch !== citationHandoff &&
        <button type="button" className="underline focus-visible:outline" disabled={!!busy}
          onClick={() => { restoreFocus.current = true; setInLibrary(true); list(0); }}>Choose an investigation for cited passage</button>}
      {inLibrary && (activeId || profileKey > 0) && <button type="button" className="underline focus-visible:outline" disabled={!!busy}
        onClick={() => { restoreFocus.current = true; setInLibrary(false); }}>Resume {initial?.content.title ?? 'unsaved investigation'}</button>}
      <button type="button" className="underline focus-visible:outline disabled:opacity-50" disabled={!!busy} onClick={() => {
        if (!permittedToSwitch()) return;
        setInitial(undefined);
        setCitationSearch(undefined);
        setInitialArea('equipment');
        setInLibrary(false);
        setActiveId(undefined);
        setProfileKey(key => key + 1);
        dirty.current = false;
        remember();
      }}>New investigation workspace</button>
    </div>
    {busy && <p role="status">{busy === 'load' ? 'Loading saved investigation…' : 'Loading investigation library…'}</p>}
    {notice && <p role="alert">{notice}</p>}
    {inLibrary && <>
      <h3 ref={libraryHeading} tabIndex={-1} className="font-semibold focus-visible:outline">Saved investigations</h3>
      {citationHandoff && !citationHandoff.signal.aborted && <p>Choose a saved investigation to search for the cited passage.</p>}
      {page?.lifecycle_counts && <dl aria-label="All saved investigations" className="flex flex-wrap gap-x-5 gap-y-2">
        <div><dt>Total</dt><dd>{Object.values(page.lifecycle_counts).reduce((total, count) => total + count, 0)}</dd></div>
        {Object.entries(lifecycleLabels).map(([key, label]) => <div key={key}>
          <dt>{label}</dt><dd>{page.lifecycle_counts?.[key as Lifecycle] ?? 0}</dd>
        </div>)}
      </dl>}
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
        event.preventDefault();
        list(0, { search, lifecycle });
      }}>
        <label className="grid gap-1">Search investigations<input value={search} maxLength={120}
          placeholder="Title, equipment, area, or problem" className="rounded border p-1 focus-visible:outline"
          onChange={event => setSearch(event.target.value)} /></label>
        <label className="grid gap-1">Lifecycle<select value={lifecycle} className="rounded border p-1 focus-visible:outline"
          onChange={event => setLifecycle(event.target.value as Lifecycle | '')}>
          <option value="">All lifecycles</option>
          {Object.entries(lifecycleLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <button type="submit" className="underline focus-visible:outline" disabled={!!busy}>Apply filters</button>
      </form>
      {page && busy !== 'list' && <>
        {!page.items.length && <p>{applied.search || applied.lifecycle ? 'No saved investigations match these filters.' : 'No saved investigations yet.'}</p>}
        {page.items.length > 0 && <p>Recently updated first. Updates can move records between pages. Evidence status reflects the last saved check. Open Evidence to revalidate the exact passages.</p>}
        <ul className="divide-y">
          {page.items.map(item => {
            const progress = item.progress;
            const shortcut = (area: LibraryArea, label: string) => <button type="button"
              className="underline focus-visible:outline disabled:opacity-50" disabled={!!busy || activeId === item.id}
              aria-label={area === 'overview' ? undefined : label + ' for ' + item.title} onClick={() => { if (permittedToSwitch()) open(item.id, area); }}>{label}</button>;
            return <li key={item.id} className="space-y-2 break-words py-3">
              <div className="flex flex-wrap items-baseline gap-x-3">
                {shortcut('overview', item.title)}
                <span>{lifecycleLabels[item.lifecycle]} · Version {item.version}{activeId === item.id && ' · Selected'}</span>
                {item.updated_at && <time dateTime={item.updated_at}>Updated {new Date(item.updated_at).toLocaleString()}</time>}
              </div>
              {(item.equipment || item.area) && <p>{[item.equipment, item.area].filter(Boolean).join(' · ')}</p>}
              {item.problem && <p>{item.problem}</p>}
              {progress ? <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {progress.missing_information && <li>Missing information recorded</li>}
                <li>Evidence · {progress.evidence ? `${progress.evidence} saved · ${progress.evidence_attention} require attention` : 'Not started'}</li>
                <li>Conclusions · {progress.conclusions ? `${progress.conclusions} saved · ${progress.conclusion_attention} to review` : 'Not started'}</li>
                <li>Actions · {progress.actions ? `${progress.actions_completed} investigator-marked completed of ${progress.actions} · ${progress.action_attention} proposed or awaiting review` : 'Not started'}</li>
                <li>AI suggestions · {progress.suggestions ? `${progress.suggestions} unadopted · ${progress.suggestion_attention} to review` : 'No current unadopted suggestions'}</li>
                <li>Final report · {reportLabels[progress.report]}</li>
              </ul> : <p>Workflow status unavailable.</p>}
              <div className="flex flex-wrap gap-3">{shortcut('evidence', 'Evidence')}
                {shortcut('conclusion', 'Conclusions, actions and AI suggestions')}{shortcut('report', 'Report')}</div>
              {citationHandoff && !citationHandoff.signal.aborted && (item.lifecycle === 'active' || item.lifecycle === 'draft') &&
                <button type="button" className="underline focus-visible:outline" disabled={!!busy}
                  aria-label={`Find cited passage in ${item.title}`} onClick={() => {
                    if (latestCue.current === citationHandoff && !citationHandoff.signal.aborted && permittedToSwitch()) {
                      open(item.id, 'evidence', citationHandoff);
                    }
                  }}>Find cited passage</button>}
            </li>;
          })}
        </ul>
        {offset > 0 && <button type="button" className="mr-3 underline focus-visible:outline" onClick={() => list(Math.max(0, offset - 20))}>Previous page</button>}
        {page.next_offset !== null && <button type="button" className="underline focus-visible:outline" onClick={() => list(page.next_offset!)}>Next page</button>}
      </>}
    </>}
    <fieldset ref={workspace} tabIndex={-1} hidden={inLibrary} disabled={busy === 'load'} className="min-w-0 focus-visible:outline">
      {children({ initial, initialArea, citationSearch,
        citationSearchAvailable: !inLibrary && !!citationSearch && citationSearch === citationHandoff && !citationSearch.signal.aborted,
        onDirty, onPersisted: record => {
        setInitial(record);
        setActiveId(record.id);
        remember(record.id);
      } }, profileKey)}
    </fieldset>
  </section>;
}
