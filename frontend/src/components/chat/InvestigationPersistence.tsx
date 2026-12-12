import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import type { TemplateIdentity } from './investigationTemplates';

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
type Summary = Pick<SavedInvestigation, 'id' | 'lifecycle' | 'version' | 'updated_at'> & { title: string };
type Page = { items: Summary[]; next_offset: number | null };
export type PersistenceSession = {
  initial?: SavedInvestigation;
  onPersisted: (record: SavedInvestigation) => void;
  onDirty: (dirty: boolean) => void;
};
type OperationState = 'loading' | 'creating' | 'saving' | 'transitioning';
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
  const dirty = saved ? normalized(content) !== normalized(saved.content) : recordFields.some(([field]) => Boolean(content[field]));
  const readOnly = saved?.lifecycle === 'completed' || saved?.lifecycle === 'archived';

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    session?.onDirty(dirty);
  }, [dirty, session?.onDirty]);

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
      if (!saved ? response.version !== 1 || response.lifecycle !== 'draft'
        : status === 'loading' ? response.version < saved.version : response.version !== saved.version + 1) {
        throw new Error('Unexpected investigation version');
      }
      setSaved(response);
      apply(response);
      session.onPersisted(response);
      setConflict(false);
      setMessage(status === 'loading' ? 'Loaded server version.' : 'Saved to SQLite.');
    } catch (error) {
      if (!request.signal.aborted && controller.current === request) {
        setConflict(error instanceof ApiError && error.status === 409);
        setMessage(failureMessage(error));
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
      if (!saved && content.title?.trim() && content.problem?.trim()) void perform('creating', '', 'POST', JSON.parse(normalized(content)));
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
    {busy && <p role="status">{{ loading: 'Loading server record…', creating: 'Creating investigation…',
      saving: 'Saving investigation…', transitioning: 'Updating investigation lifecycle…' }[busy]}</p>}
    {state.message && <p role="status">{state.message}</p>}
    {dirty && <p>Record fields have unsaved changes.</p>}
    {saved && <div className="flex flex-wrap gap-3">
      {!readOnly && <button type="button" className="underline disabled:opacity-50" disabled={!valid || !dirty || !!busy || conflict}
        onClick={state.save}>Save investigation changes</button>}
      <button type="button" className="underline disabled:opacity-50" disabled={!!busy} onClick={state.reload}>Reload server version</button>
      {lifecycleActions[saved.lifecycle].map(([operation, label]) =>
        <button type="button" className="underline disabled:opacity-50" key={operation} disabled={dirty || !!busy || conflict}
          onClick={() => state.transition(operation)}>{label}</button>)}
    </div>}
    <p>Saved fields include the selected template. Template field values, evidence, timeline, reviews, suggestions and reports remain transient.</p>
  </section>;
}

function remember(id?: string) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(parameter, id);
  else url.searchParams.delete(parameter);
  window.history.replaceState(window.history.state, '', url);
}

export function InvestigationLibrary({ children }: { children: (session: PersistenceSession, key: number) => ReactNode }) {
  const [initial, setInitial] = useState<SavedInvestigation>();
  const [profileKey, setProfileKey] = useState(0);
  const [activeId, setActiveId] = useState<string>();
  const [busy, setBusy] = useState<'list' | 'load'>();
  const [notice, setNotice] = useState('');
  const [page, setPage] = useState<Page>();
  const [offset, setOffset] = useState(0);
  const dirty = useRef(false);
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

  const open = (id: string) => {
    if (!idValid(id)) return;
    void request<SavedInvestigation>('load', '/' + id, item => {
      const record = validateRecord(item, id);
      setInitial(record);
      setActiveId(id);
      setProfileKey(key => key + 1);
      dirty.current = false;
      remember(id);
    });
  };
  useEffect(() => {
    const browser = window;
    const linked = new URL(browser.location.href).searchParams.get(parameter);
    if (linked && idValid(linked)) open(linked);
    else if (linked) setNotice('Investigation not found.');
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

  const permittedToSwitch = () => (!activeId && !dirty.current) ||
    window.confirm('Switch investigations? Unsaved edits and transient workspace material will be cleared.');
  const list = (start: number) => void request<Page>('list', '?limit=20&offset=' + start, result => {
    if (!Array.isArray(result?.items) || result.items.some(item => !idValid(item.id) || typeof item.title !== 'string')) {
      throw new Error('Invalid investigation list');
    }
    setPage(result);
    setOffset(start);
  });

  return <section className="space-y-2" aria-label="Investigation library">
    <div className="flex flex-wrap gap-3">
      <button type="button" className="underline disabled:opacity-50" disabled={!!busy} onClick={() => list(0)}>List saved investigations</button>
      <button type="button" className="underline disabled:opacity-50" disabled={!!busy} onClick={() => {
        if (!permittedToSwitch()) return;
        setInitial(undefined);
        setActiveId(undefined);
        setProfileKey(key => key + 1);
        dirty.current = false;
        remember();
      }}>New investigation workspace</button>
    </div>
    {busy && <p role="status">{busy === 'load' ? 'Loading saved investigation…' : 'Loading investigation library…'}</p>}
    {notice && <p role="alert">{notice}</p>}
    {page && <div className="space-y-1">
      {!page.items.length && <p>No saved investigations on this page.</p>}
      {page.items.map(item => <div key={item.id} className="break-words">
        <button type="button" className="underline disabled:opacity-50" disabled={!!busy || activeId === item.id}
          onClick={() => { if (permittedToSwitch()) open(item.id); }}>{item.title}</button> · {item.lifecycle} · Version {item.version}
      </div>)}
      {offset > 0 && <button type="button" className="mr-3 underline" disabled={!!busy} onClick={() => list(Math.max(0, offset - 20))}>Previous page</button>}
      {page.next_offset !== null && <button type="button" className="underline" disabled={!!busy} onClick={() => list(page.next_offset!)}>Next page</button>}
    </div>}
    <fieldset disabled={busy === 'load'} className="min-w-0">
      {children({ initial, onDirty, onPersisted: record => {
        setActiveId(record.id);
        setPage(undefined);
        remember(record.id);
      } }, profileKey)}
    </fieldset>
  </section>;
}
