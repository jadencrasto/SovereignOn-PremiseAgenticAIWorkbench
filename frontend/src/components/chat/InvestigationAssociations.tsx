import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { evidenceKey, matchesPassage, Passage, position, type Hit, type Selection } from './InvestigationEvidence';
import type { SavedInvestigation } from './InvestigationPersistence';

type Role = 'current' | 'historical';
const reviews = {
  unreviewed: 'Unreviewed', reviewed: 'Reviewed', needs_clarification: 'Needs clarification',
  rejected: 'Rejected', accepted_for_investigation: 'Accepted for investigation',
} as const;
export type Association = {
  id: string; version: number; role: Role; reference: Selection['reference'];
  location: Pick<Selection['citation'], 'passage_id' | 'line' | 'line_end' | 'start' | 'end' | 'document_locator'>;
  label: string; rationale: string | null; verification: 'verified' | 'stale' | 'unconfirmed'; proof: Hit | null;
  review: keyof typeof reviews; reviewed_by: string | null; reviewed_at: string | null;
};
type Page = { version: number; items: Association[] };
type Suggestion = { key: string; category: string; summary: string; context: string; limitation: string; current: Hit[]; historical: Hit[] };
type Result = { version: number; request_id: string; snapshot_id: string; model: string; suggestions: Suggestion[] };
type Report = { id: string; investigation_id: string; version: number; content: { title: string; problem: string }; evidence: Association[] };
const statusLabels = { verified: 'Verified at last check', stale: 'Stale or unavailable', unconfirmed: 'Unconfirmed' };
const roles = ['current', 'historical'] as const;
const labels = {
  similarity: 'Documented similarity', difference: 'Documented difference', recurring_pattern: 'Potential recurring pattern',
  contradiction: 'Potential contradiction', historical_approach: 'Historical investigative approach',
  missing_context: 'Missing comparison context', insufficient_evidence: 'Insufficient evidence',
};

function failure(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 409) return 'Investigation or evidence changed. Reload the server record and refresh the evidence list.';
    if (error.status === 401 || error.status === 403) return 'Sign in with the authorized local account.';
    if (error.status === 404) return 'The saved investigation or association is unavailable.';
    if (error.code === 'HISTORICAL_LIMIT') return 'The selected context exceeds the comparison limit.';
    if (error.status === 504) return 'The local comparison timed out.';
    if (error.code === 'OLLAMA_UNAVAILABLE' || error.code === 'MODEL_UNAVAILABLE') return 'The selected local text model is unavailable.';
  }
  return 'The request could not be confirmed. Refresh before retrying.';
}

export function useInvestigationAssociations(record: SavedInvestigation | undefined, inventoryScope: string,
  onVersion: (id: string, expected: number, next: number) => void, model?: string) {
  const [page, setPage] = useState<{ scope: string; data: Page }>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [analysis, setAnalysis] = useState<{ scope: string; data: Result }>();
  const [report, setReport] = useState<{ scope: string; data: Report }>();
  const [selected, setSelected] = useState<{ current: string[]; historical: string[] }>({ current: [], historical: [] });
  const [drafts, setDrafts] = useState<Record<string, { rationale?: string; review?: keyof typeof reviews; acknowledged?: boolean; acknowledgedVersion?: number }>>({});
  const request = useRef<AbortController | null>(null);
  const inference = useRef<AbortController | null>(null);
  const scope = JSON.stringify([record?.owner_id, record?.id, record?.version, inventoryScope, refresh]);
  const analysisScope = JSON.stringify([scope, selected, model]);
  const latestAnalysis = useRef(analysisScope);
  latestAnalysis.current = analysisScope;
  const latest = useRef(scope);
  latest.current = scope;
  const path = record ? '/api/chat/local-investigations/' + record.id : undefined;
  const items = page?.scope === scope ? page.data.items : undefined;

  useEffect(() => {
    setBusy('');
    setNotice('');
    setPage(undefined);
    setReport(undefined);
    setAnalysis(undefined);
    if (!path || !record) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy('Loading saved evidence…');
    void apiRequest<Page>(path + '/evidence?expected_version=' + record.version, { signal: controller.signal, cache: 'no-store' })
      .then(data => {
        if (controller.signal.aborted || latest.current !== scope) return;
        if (!Array.isArray(data.items) || data.items.length > 24 || !Number.isInteger(data.version) || data.version < record.version) {
          throw new Error('Invalid evidence page');
        }
        if (data.version === record.version) setPage({ scope, data });
        else onVersion(record.id, record.version, data.version);
      }).catch(error => {
        if (!controller.signal.aborted && latest.current === scope) setNotice(failure(error));
      }).finally(() => {
        if (request.current === controller) {
          request.current = null;
          setBusy('');
        }
      });
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [scope]);

  useEffect(() => {
    setAnalysis(undefined);
    if (inference.current && inference.current === request.current) {
      request.current.abort();
      request.current = null;
      inference.current = null;
      setBusy('');
    }
  }, [analysisScope]);

  const post = async <T,>(suffix: string, body: object, pending: string, accept: (value: T) => void) => {
    if (!record || !path || !items || request.current) return false;
    const controller = new AbortController();
    request.current = controller;
    if (suffix === '/historical-analysis') inference.current = controller;
    setBusy(pending);
    setNotice('');
    try {
      const result = await apiRequest<T>(path + suffix, { method: 'POST', signal: controller.signal, cache: 'no-store',
        body: JSON.stringify({ expected_version: record.version, ...body }) });
      if (controller.signal.aborted || latest.current !== scope) return false;
      accept(result);
      return true;
    } catch (error) {
      if (!controller.signal.aborted && latest.current === scope) {
        if (!(error instanceof ApiError) || error.status === 408 || error.status === 409 || error.status >= 500) {
          setPage(undefined);
          setReport(undefined);
          setAnalysis(undefined);
        }
        setNotice(failure(error));
      }
      return false;
    } finally {
      if (inference.current === controller) inference.current = null;
      if (request.current === controller) {
        request.current = null;
        setBusy('');
      }
    }
  };
  const updated = (value: { version: number }) => {
    if (!record || value.version !== record.version + 1) throw new Error('Invalid evidence version');
    onVersion(record.id, record.version, value.version);
  };
  const resolved = {
    current: selected.current.flatMap(id => items?.filter(row => row.id === id && row.role === 'current' && row.proof) ?? []),
    historical: selected.historical.flatMap(id => items?.filter(row => row.id === id && row.role === 'historical' && row.proof) ?? []),
  };
  const eligible = roles.every(role => resolved[role].length > 0 && resolved[role].length === selected[role].length);

  return {
    items, notice, busy, selected, eligible, drafts,
    draft: (id: string, value: Partial<(typeof drafts)[string]>) =>
      setDrafts(previous => ({ ...previous, [id]: { ...previous[id], ...value } })),
    clearDraft: (id: string) => setDrafts(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id))), refresh: () => setRefresh(value => value + 1),
    analysis: analysis?.scope === analysisScope ? analysis.data : undefined,
    report: report?.scope === scope ? report.data : undefined,
    add: (role: Role, hit: Hit, rationale?: string) => {
      const { passage_id, line, line_end, start, end, document_locator } = hit.citation;
      return post('/evidence', { role, reference: hit.reference,
        location: { passage_id, line, line_end, start, end, document_locator }, rationale }, 'Saving evidence association…', updated);
    },
    change: (item: Association, operation: string, fields = {}) => post('/evidence/' + item.id + '/change',
      { expected_association_version: item.version, operation, ...fields }, 'Saving evidence change…', updated),
    select: (role: Role, id: string, checked: boolean) => {
      setAnalysis(undefined);
      setSelected(previous => ({
        ...previous, [role]: checked ? previous[role].includes(id) || previous[role].length >= 6
          ? previous[role] : [...previous[role], id] : previous[role].filter(value => value !== id),
      }));
    },
    clearUnavailable: () => setSelected({ current: resolved.current.map(item => item.id), historical: resolved.historical.map(item => item.id) }),
    createReport: () => {
      setReport(undefined);
      return post<Report>('/report-snapshots', {}, 'Creating report input snapshot…', value => {
        if (!record || value.version !== record.version || value.investigation_id !== record.id) throw new Error('Invalid snapshot');
        setReport({ scope, data: value });
      });
    },
    analyze: (model: string) => {
      if (!eligible) return;
      setAnalysis(undefined);
      const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      return post<Result>('/historical-analysis', { model, request_id: requestId,
        current: resolved.current.map(({ id, version }) => ({ id, version })),
        historical: resolved.historical.map(({ id, version }) => ({ id, version })) }, 'Comparing saved evidence…', value => {
        if (value.version !== record?.version || value.request_id !== requestId || value.model !== model ||
            !Array.isArray(value.suggestions) || !value.suggestions.length || value.suggestions.length > 6 ||
            value.suggestions.some(item => !Object.hasOwn(labels, item.category) || typeof item.key !== 'string' ||
              ![item.summary, item.context, item.limitation].every(text => typeof text === 'string') ||
              roles.some(role => !Array.isArray(item[role]) || !item[role].length ||
                item[role].some(hit => !resolved[role].some(association => matchesPassage(hit, association.proof!)))))) {
          throw new Error('Invalid comparison');
        }
          if (latestAnalysis.current === analysisScope) setAnalysis({ scope: analysisScope, data: value });
      });
    },
    cancel: () => {
      request.current?.abort();
      request.current = null;
      setBusy('');
      setPage(undefined);
      setAnalysis(undefined);
      setReport(undefined);
      setNotice('Request cancelled. Refresh saved evidence to confirm the server state.');
    },
  };
}

export type AssociationState = ReturnType<typeof useInvestigationAssociations>;

function EvidenceNotice({ state }: { state: AssociationState }) {
  return <>{state.busy && <p role="status">{state.busy}{' '}
    <button type="button" className="underline" onClick={state.cancel}>Cancel saved request</button></p>}
    {state.notice && <p role="alert">{state.notice}</p>}
    <button type="button" className="underline disabled:opacity-50" disabled={!!state.busy}
      onClick={state.refresh}>Refresh saved evidence</button></>;
}

function EvidenceRow({ item, state, readOnly }: { item: Association; state: AssociationState; readOnly: boolean }) {
  const draft = state.drafts[item.id];
  const rationale = draft?.rationale ?? item.rationale ?? '';
  const review = draft?.review ?? 'reviewed';
  const acknowledged = Boolean(draft?.acknowledged && draft.acknowledgedVersion === item.version);
  const disabled = Boolean(state.busy);
  return <article className="space-y-2 rounded border p-2">
    <h4 className="break-words font-semibold">{item.label} · revision {item.reference.revision} · {statusLabels[item.verification]}</h4>
    <p className="break-all">Source {item.reference.source_id} · digest {item.reference.digest} · passage {item.location.passage_id}
      {' '}· index {item.reference.passage} · excerpt digest {item.reference.excerpt_digest} · {position(item.location)}</p>
    {item.proof ? <Passage hit={item.proof} showIdentity={false} /> : <p>Original reference retained. Excerpt withheld.</p>}
    {item.rationale && <p className="whitespace-pre-wrap">Historical relevance · {item.rationale}</p>}
    <p>Review · {reviews[item.review]}{item.reviewed_by && ` · ${item.reviewed_by} · ${item.reviewed_at}`}</p>
    <button type="button" className="mr-3 underline disabled:opacity-50" disabled={disabled}
      onClick={() => void state.change(item, 'revalidate').then(saved => { if (saved) state.clearDraft(item.id); })}>Revalidate saved passage</button>
    {!readOnly && <>
      <button type="button" className="underline disabled:opacity-50" disabled={disabled}
        onClick={() => void state.change(item, 'remove').then(saved => { if (saved) state.clearDraft(item.id); })}>Remove saved association</button>
      {item.role === 'historical' && <div className="space-y-1">
        <label className="grid">Saved historical rationale<textarea value={rationale} maxLength={1000}
          onChange={event => state.draft(item.id, { rationale: event.target.value })} /></label>
        <button type="button" className="underline disabled:opacity-50" disabled={disabled || !rationale.trim() || rationale === item.rationale}
          onClick={() => void state.change(item, 'rationale', { rationale }).then(saved => { if (saved) state.clearDraft(item.id); })}>Save historical rationale</button>
      </div>}
      <div className="space-y-1">
        <label className="grid">Saved evidence review<select value={review} onChange={event => state.draft(item.id, { review: event.target.value as keyof typeof reviews })}>
          {Object.entries(reviews).filter(([key]) => key !== 'unreviewed').map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label className="block"><input type="checkbox" checked={acknowledged} onChange={event => state.draft(item.id, { acknowledged: event.target.checked, acknowledgedVersion: item.version })} />
          {' '}I reviewed this exact evidence role and its limitations.</label>
        <button type="button" className="mr-3 underline disabled:opacity-50" disabled={disabled || !acknowledged || !item.proof}
          onClick={() => void state.change(item, 'review', { review, acknowledge_limitations: true }).then(saved => { if (saved) state.clearDraft(item.id); })}>Save evidence review</button>
        {item.review !== 'unreviewed' && <button type="button" className="underline disabled:opacity-50" disabled={disabled}
          onClick={() => void state.change(item, 'review', { review: 'unreviewed' }).then(saved => { if (saved) state.clearDraft(item.id); })}>Clear evidence review</button>}
      </div>
    </>}
  </article>;
}

export function SavedEvidencePanel({ state, role, readOnly }: { state: AssociationState; role: Role; readOnly: boolean }) {
  const items = state.items?.filter(item => item.role === role);
  return <section className="space-y-2">
    <h3 className="font-semibold">{role === 'current' ? 'Saved current evidence' : 'Saved historical references'}</h3>
    <EvidenceNotice state={state} />
    {items?.length === 0 && <p>No saved associations in this role.</p>}
    {items?.map(item => <EvidenceRow key={`${item.id}:${item.version}`} item={item} state={state} readOnly={readOnly} />)}
  </section>;
}

export function SavedComparisonPanel({ state, model, readOnly }: { state: AssociationState; model?: string; readOnly: boolean }) {
  return <section className="space-y-2">
    <h3 className="font-semibold">Saved investigation comparison</h3>
    <p>Choose verified saved associations from each role. Local model · {model || 'None selected'}.</p>
    <p>Analysis is stored as a server snapshot. Suggestion review and adoption are unavailable for saved investigations.</p>
    {roles.map(role => <fieldset key={role}>
      <legend>{role === 'current' ? 'Current evidence' : 'Historical references'}</legend>
      {state.items?.filter(item => item.role === role && item.proof).map(item => <label key={item.id} className="block">
        <input type="checkbox" checked={state.selected[role].includes(item.id)}
          onChange={event => state.select(role, item.id, event.target.checked)} />
        {' '}Include saved {role} · {item.label} · revision {item.reference.revision}
      </label>)}
    </fieldset>)}
    <button type="button" className="mr-3 underline" onClick={state.clearUnavailable}>Clear unavailable selections</button>
    <button type="button" className="underline disabled:opacity-50" disabled={readOnly || !model || !state.eligible || !!state.busy}
      onClick={() => { if (model) void state.analyze(model); }}>Analyze saved investigation</button>
    {state.analysis?.suggestions.map(item => <article key={item.key} className="space-y-1 rounded border p-2">
      <h4>{labels[item.category as keyof typeof labels]} · AI suggestion</h4>
      <p>{item.summary}</p><p>{item.context}</p><p>{item.limitation}</p>
      {roles.map(role => <section key={role}><h5>{role === 'current' ? 'Current evidence' : 'Historical reference evidence'}</h5>
        {item[role].map(hit => <div key={evidenceKey(hit.reference)}>
          <p>{hit.citation.label} · revision {hit.reference.revision} · {position(hit.citation)}</p><Passage hit={hit} />
        </div>)}</section>)}
    </article>)}
  </section>;
}

export function SavedReportInputs({ state, dirty }: { state: AssociationState; dirty: boolean }) {
  return <section className="space-y-2">
    <h3 className="font-semibold">Saved report inputs</h3>
    <p>Generate a server snapshot of the saved record and its evidence identities. Report review and publication are outside this workflow.</p>
    <EvidenceNotice state={state} />
    {dirty && <p>Save investigation edits before creating a report input snapshot.</p>}
    <button type="button" className="underline disabled:opacity-50" disabled={dirty || !state.items || !!state.busy}
      onClick={() => void state.createReport()}>Generate report input snapshot</button>
    {state.report && <>
      <p className="break-all">Investigation {state.report.investigation_id} · Version {state.report.version} · Snapshot {state.report.id}</p>
      <p>{state.report.content.title} · {state.report.content.problem}</p>
      {roles.map(role => <section key={role}><h4>{role === 'current' ? 'Current evidence identities' : 'Historical reference identities'}</h4>
        {state.report?.evidence.filter(item => item.role === role).map(item => <p key={item.id}>
          {item.label} · revision {item.reference.revision} · {position(item.location)} · {statusLabels[item.verification]}
        </p>)}
      </section>)}
    </>}
  </section>;
}
