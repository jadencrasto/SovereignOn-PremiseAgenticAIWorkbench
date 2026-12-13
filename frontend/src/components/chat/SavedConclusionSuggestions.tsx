import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import type { Association } from './InvestigationAssociations';
import { position } from './InvestigationEvidence';
import type { SavedInvestigation } from './InvestigationPersistence';

const categories = {
  observation: 'Observation candidate', finding: 'Supported finding candidate', hypothesis: 'Unresolved hypothesis',
  contradiction: 'Potential inconsistency', missing_information: 'Missing information', action: 'Investigative action candidate',
} as const;
const reviews = {
  unreviewed: 'Unreviewed AI suggestion', accepted: 'Accepted for investigation',
  rejected: 'Rejected', needs_clarification: 'Needs clarification',
} as const;
const states = {
  requested: 'Requested · Completion unconfirmed', completed: 'Current analysis', failed: 'Analysis failed',
  cancelled: 'Analysis cancelled', invalidated: 'Invalidated · Investigation or evidence changed', superseded: 'Superseded by another analysis',
} as const;

type Review = keyof typeof reviews;
type Picked = { id: string; version: number; role: 'current' };
type Evidence = Picked & Pick<Association, 'label' | 'reference' | 'location'>;
type Suggestion = {
  id: string; version: number; category: keyof typeof categories; text: string; clarification: string | null;
  context: string | null; uncertainty: 'needs_context' | 'tentative'; evidence: Picked[];
  review: Review; review_note: string; reviewed_at: string | null;
  conclusion_id: string | null; action_id: string | null;
  priority?: 'Low' | 'Normal' | 'High' | null; role?: string | null;
};
type Analysis = {
  id: string; provider: 'ollama'; model: string; selection: string; state: keyof typeof states; current_version: number;
  created_at: string; evidence: Evidence[]; suggestions: Suggestion[];
};
type History = { investigation_id: string; version: number; next_offset: number | null; analyses: Analysis[] };
type Result = {
  investigation_id: string; version: number; request_id?: string; model?: string; analysis_id?: string;
  suggestion_id?: string; suggestion_version?: number; plan_record?: { id: string; record_version: number } | null;
};
type Draft = {
  target: Suggestion; analysis: string; basis: number; kind: 'review' | 'adoption';
  review: Review; note: string; confirmed: boolean; description: string; rationale: string;
  role: string; priority: 'Low' | 'Normal' | 'High'; context: string; resolution: string; conclusion: string;
};

const validId = (id: unknown) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const validVersion = (version: number) => Number.isInteger(version) && version >= 1;

function validHistory(data: History, record: SavedInvestigation) {
  return data?.investigation_id === record.id && [record.version, record.version + 1].includes(data.version) &&
    Array.isArray(data.analyses) && data.analyses.length <= 5 &&
    data.analyses.every(analysis => validId(analysis.id) && analysis.provider === 'ollama' &&
      validVersion(analysis.current_version) && Object.hasOwn(states, analysis.state) &&
      Array.isArray(analysis.evidence) && analysis.evidence.length <= 6 &&
      analysis.evidence.every(item => validId(item.id) && validVersion(item.version) && item.role === 'current') &&
      Array.isArray(analysis.suggestions) && analysis.suggestions.length <= 6 &&
      analysis.suggestions.every(item => validId(item.id) && validVersion(item.version) &&
        Object.hasOwn(categories, item.category) && Object.hasOwn(reviews, item.review) &&
        typeof item.text === 'string' && Array.isArray(item.evidence) && item.evidence.every(link =>
          analysis.evidence.some(evidence => link.id === evidence.id && link.version === evidence.version && link.role === evidence.role))));
}

function failure(error: unknown) {
  if (error instanceof ApiError) {
    const messages: Record<string, string> = {
      SUGGESTION_BUSY: 'A local investigation analysis is already running.',
      SUGGESTION_EVIDENCE_INELIGIBLE: 'Choose current saved evidence with exact verified versions.',
      SUGGESTION_EVIDENCE_CHANGED: 'Evidence changed. Reload the investigation and recheck the evidence.',
      SUGGESTION_MODEL_CHANGED: 'The local model identity changed. Reload the investigation and request a fresh analysis.',
      SUGGESTION_WORDING_REQUIRED: 'Write or adapt the investigator wording before confirming.',
      SUGGESTION_CONCLUSION_INELIGIBLE: 'Choose an eligible saved conclusion or leave the action unlinked.',
      MODEL_TIMEOUT: 'The local model timed out.',
      MODEL_UNAVAILABLE: 'Select an available local Ollama text model.',
      OLLAMA_UNAVAILABLE: 'The local model service is unavailable.',
      CONCLUSION_INVALID: 'The model response could not be grounded in the selected evidence.',
      CONCLUSION_LIMIT: 'Choose fewer or shorter passages, or shorten the saved investigation context.',
    };
    if (error.code && messages[error.code]) return messages[error.code];
    if (error.status === 409) return 'Conflict. Reload the saved investigation and reconcile the draft before retrying.';
    if ([401, 403].includes(error.status)) return 'Sign in with the authorized local account.';
    if (error.status === 422) return 'The request fields or confirmation are invalid.';
    if (error.status === 499) return 'Analysis cancelled.';
  }
  return 'The server could not confirm the request. Reload the saved history before retrying.';
}

export function useSavedConclusionSuggestions(record: SavedInvestigation | undefined, model: string | undefined,
  inventory: string, observeVersion: (id: string, expected: number, next: number) => void) {
  const [opened, setOpened] = useState(false);
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState<{ scope: string; data: History }>();
  const [selected, setSelected] = useState<{ identity: string; ids: string[] }>();
  const [editor, setEditor] = useState<{ identity: string; draft: Draft }>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(false);
  const [conflict, setConflict] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const identity = JSON.stringify([record?.owner_id, record?.id]);
  const scope = JSON.stringify([identity, record?.version, inventory, model]);
  const historyScope = JSON.stringify([scope, offset, refresh]);
  const latest = useRef(scope);
  latest.current = scope;
  const path = record ? '/api/chat/local-investigations/' + record.id + '/suggestions' : undefined;
  const history = page?.scope === historyScope ? page.data : undefined;
  const picks = selected?.identity === identity ? selected.ids : [];
  const draft = editor?.identity === identity ? editor.draft : undefined;

  useEffect(() => {
    setBusy('');
    return () => { pending.current?.abort(); pending.current = null; };
  }, [scope]);

  useEffect(() => {
    if (!opened || !path || !record) return;
    const controller = new AbortController();
    setLoading(true);
    void apiRequest<History>(path + '?expected_version=' + record.version + '&offset=' + offset,
      { signal: controller.signal, cache: 'no-store' }).then(data => {
      if (controller.signal.aborted || latest.current !== scope) return;
      if (!validHistory(data, record)) throw new Error('Unexpected saved analysis history');
      setConflict(false);
      if (data.version !== record.version) observeVersion(record.id, record.version, data.version);
      else setPage({ scope: historyScope, data });
    }).catch(error => {
      if (controller.signal.aborted || latest.current !== scope) return;
      if (error instanceof ApiError && error.status === 409) setConflict(true);
      setNotice(failure(error));
    }).finally(() => {
      if (!controller.signal.aborted && latest.current === scope) setLoading(false);
    });
    return () => controller.abort();
  }, [historyScope, opened]);

  const updateDraft = (value?: Draft) => setEditor(value ? { identity, draft: value } : undefined);
  const setPick = (id: string, checked: boolean) =>
    setSelected({ identity, ids: checked ? [...picks, id].slice(0, 6) : picks.filter(item => item !== id) });
  const reload = () => { setOpened(true); setOffset(0); setRefresh(value => value + 1); };

  const post = async (suffix: string, fields: object, status: string, validate: (result: Result) => boolean,
    success: (result: Result) => void) => {
    if (!record || !path || !model?.startsWith('ollama/') || pending.current || loading ||
        !['draft', 'active'].includes(record.lifecycle)) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(status);
    setNotice('');
    try {
      const result = await apiRequest<Result>(path + suffix, { method: 'POST', signal: controller.signal, cache: 'no-store',
        body: JSON.stringify({ expected_version: record.version, model, ...fields }) });
      if (controller.signal.aborted || latest.current !== scope) return;
      if (result?.investigation_id !== record.id || result.version !== record.version + 1 || !validate(result)) {
        throw new Error('Unexpected mutation response');
      }
      setConflict(false);
      success(result);
      observeVersion(record.id, record.version, result.version);
    } catch (error) {
      if (controller.signal.aborted || latest.current !== scope) return;
      const locked = error instanceof ApiError && error.code === 'SUGGESTION_BUSY';
      if (!locked && (!(error instanceof ApiError) || error.status === 408 || error.status === 409 || error.status >= 500)) {
        setConflict(true);
        setPage(undefined);
      }
      if (!locked && suffix === '/analyze') {
        setPage(undefined);
        reload();
      }
      setNotice(failure(error));
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(''); }
    }
  };

  const analyze = (evidence: Association[]) => {
    const byId = new Map(evidence.filter(item => item.role === 'current' && item.proof && item.verification === 'verified')
      .map(item => [item.id, item]));
    if (!picks.length || picks.some(id => !byId.has(id)) || draft || conflict ||
        history?.analyses.some(analysis => analysis.state === 'requested')) return;
    const request_id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const current = picks.map(id => ({ id, version: byId.get(id)!.version }));
    void post('/analyze', { request_id, current }, 'Analyzing with local Ollama…',
      result => result.request_id === request_id && result.model === model && validId(result.analysis_id),
      () => { setNotice('Saved local AI suggestions.'); reload(); });
  };

  const save = (value: Draft) => {
    if (!history || value.basis !== history.version || conflict) return;
    const { target } = value;
    const action = target.category === 'action';
    const operation = value.kind === 'review' ? 'review' : action ? 'adopt-action' : 'adopt-conclusion';
    const body = value.kind === 'review'
      ? { review: value.review, note: value.note, acknowledge_limitations: value.confirmed }
      : action ? { confirmed: value.confirmed, conclusion_id: value.conclusion || null, content: {
        description: value.description, rationale: value.rationale, role: value.role, priority: value.priority } }
        : { confirmed: value.confirmed, description: value.description, context: value.context, resolution: value.resolution };
    void post('/' + target.id + '/' + operation, { ...body, expected_suggestion_version: target.version }, 'Saving investigator decision…',
      result => result.suggestion_id === target.id && result.suggestion_version === target.version + 1 &&
        (value.kind === 'review' ? !result.plan_record : validId(result.plan_record?.id) && result.plan_record?.record_version === 1),
      result => {
        updateDraft();
        setNotice(result.plan_record
          ? 'Created ' + (action ? 'Proposed · Unreviewed action ' : 'Unreviewed conclusion ') + result.plan_record.id
          : 'Suggestion review saved.');
        reload();
      });
  };

  return { history, opened, offset, setOffset, loading, notice, busy, conflict, picks, draft, setPick, updateDraft, reload,
    analyze, save, cancel: () => {
      pending.current?.abort();
      pending.current = null;
      setBusy('');
      setNotice('Analysis cancelled in this workspace. Reload to check server history.');
      reload();
    } };
}

function startDraft(target: Suggestion, analysis: Analysis, basis: number, kind: Draft['kind']): Draft {
  return { target, analysis: analysis.id, basis, kind, review: 'unreviewed', note: '', confirmed: false,
    description: '', rationale: '', context: '', resolution: '', role: '', priority: target.priority ?? 'Normal', conclusion: '' };
}

export function SavedConclusionSuggestions({ state, model, associations, readOnly, reloadInvestigation, conclusions }: {
  state: ReturnType<typeof useSavedConclusionSuggestions>; model?: string; associations?: Association[];
  readOnly: boolean; reloadInvestigation: () => void; conclusions?: { id: string; content: { description: string } }[];
}) {
  const { history, draft } = state;
  const choices = (associations ?? []).filter(item => item.role === 'current' && item.proof && item.verification === 'verified');
  const unavailable = state.picks.some(id => !choices.some(item => item.id === id));
  const editable = !readOnly && !state.busy && !state.conflict;
  const scopeMatches = (analysis: Analysis) => analysis.selection === model &&
    (!state.picks.length || (analysis.evidence.length === state.picks.length && analysis.evidence.every(item => state.picks.includes(item.id))));
  const eligible = (analysis: Analysis) => Boolean(history && analysis.state === 'completed' &&
    analysis.current_version === history.version && scopeMatches(analysis) &&
    analysis.evidence.every(item => choices.some(choice => choice.id === item.id && choice.version === item.version)));
  const activeAnalysis = history?.analyses.find(analysis => analysis.id === draft?.analysis && eligible(analysis));
  const target = activeAnalysis?.suggestions.find(item => item.id === draft?.target.id && !item.action_id && !item.conclusion_id);
  const stale = !!draft && (!history || history.version !== draft.basis || target?.version !== draft.target.version);
  const change = (fields: Partial<Draft>) => { if (draft) state.updateDraft({ ...draft, ...fields }); };
  const saveDisabled = !editable || stale || !draft || (draft.kind === 'adoption'
    ? !draft.confirmed || !draft.description.trim() || (draft.target.category === 'action' && (!draft.role.trim() ||
      (!draft.rationale.trim() && !draft.conclusion)))
    : (draft.review === 'accepted' && !draft.confirmed) || (draft.review === 'needs_clarification' && !draft.note.trim()));

  return <section className="space-y-2 border rounded p-2 break-words" aria-label="Saved AI suggestions">
    <h4 className="font-semibold">Saved AI suggestions</h4>
    <p>Local model · {model?.startsWith('ollama/') ? model : 'Select an Ollama text model'}</p>
    <p>Analysis uses the saved investigation and selected current evidence. Inspect source passages in Evidence. Acceptance records usefulness for investigation.</p>
    <div role="status">{state.busy || (state.loading ? 'Loading saved suggestion history…' : state.notice)}</div>
    {history?.analyses.some(analysis => analysis.state === 'requested') &&
      <p role="status">An analysis is still recorded as requested. Refresh saved suggestion history before starting another.</p>}
    <fieldset disabled={!editable || Boolean(draft)} className="space-y-1">
      <legend>Current evidence for saved AI analysis (up to six)</legend>
      {!choices.length && <p>Collect and verify current evidence before analysis.</p>}
      {choices.map(item => <label key={item.id} className="block"><input type="checkbox" checked={state.picks.includes(item.id)}
        disabled={state.picks.length >= 6 && !state.picks.includes(item.id)}
        onChange={event => state.setPick(item.id, event.target.checked)} /> {item.label} · Revision {item.reference.revision} · {position(item.location)}</label>)}
      {unavailable && <button type="button" onClick={() => state.picks.filter(id => !choices.some(item => item.id === id))
        .slice(0, 1).forEach(id => state.setPick(id, false))}>Remove unavailable selection</button>}
      <button type="button" disabled={!model?.startsWith('ollama/') || !state.picks.length || unavailable ||
        history?.analyses.some(analysis => analysis.state === 'requested')}
        onClick={() => state.analyze(choices)}>Analyze saved evidence with local AI</button>
    </fieldset>
    {state.busy.startsWith('Analyzing') && <button type="button" onClick={state.cancel}>Cancel saved AI analysis</button>}
    <div className="flex flex-wrap gap-3">
      <button type="button" disabled={Boolean(state.busy)} onClick={state.reload}>{state.opened ? 'Reload saved suggestion history' : 'Load saved suggestion history'}</button>
      {state.conflict && <button type="button" onClick={reloadInvestigation}>Reload investigation for suggestions</button>}
    </div>
    {history && <>
      {history.analyses.length === 0 && <p>No saved analysis history.</p>}
      {history.analyses.map(analysis => <details key={analysis.id} open={analysis.state === 'completed'}>
        <summary>{analysis.model} · {analysis.created_at} · {analysis.state === 'completed' && !scopeMatches(analysis)
          ? 'Different model or selection · Historical review only' : states[analysis.state]}</summary>
        {analysis.suggestions.map(item => <article key={item.id} className="rounded border p-2 space-y-1">
          <h5 className="font-semibold">{categories[item.category]}</h5>
          <p>{item.text}</p>
          {item.category === 'action' && item.priority && item.role && <p>Candidate priority {item.priority} · Role {item.role}</p>}
          {item.clarification && item.category !== 'action' && <p>{item.clarification}</p>}
          <p>{item.uncertainty === 'tentative' ? 'Tentative' : 'Needs context'}{item.context && ' · Saved reported field: ' + item.context}</p>
          {item.evidence.map(link => {
            const proof = analysis.evidence.find(entry => entry.id === link.id && entry.version === link.version);
            const current = choices.some(entry => entry.id === link.id && entry.version === link.version);
            return proof && <p key={link.id}>Current evidence reference · {proof.label} · Revision {proof.reference.revision} · {position(proof.location)}
              {' · '}{current ? 'Verified at last check' : 'Exact association version unavailable or unconfirmed'}</p>;
          })}
          <p>{!eligible(analysis) && item.review !== 'unreviewed' ? 'Historical review · ' : ''}{reviews[item.review]}
            {item.reviewed_at && <> · <time dateTime={item.reviewed_at}>{item.reviewed_at}</time></>}</p>
          {item.review_note && <p className="whitespace-pre-wrap">{item.review_note}</p>}
          {item.conclusion_id || item.action_id ? <p>Adopted · {item.conclusion_id ? 'Conclusion ' : 'Action '}{item.conclusion_id || item.action_id}</p> :
            eligible(analysis) && !readOnly && <div className="flex flex-wrap gap-3">
              <button type="button" disabled={Boolean(draft) || !editable}
                onClick={() => state.updateDraft(startDraft(item, analysis, history.version, 'review'))}>Review AI suggestion</button>
              {item.review === 'accepted' && <button type="button" disabled={Boolean(draft) || !editable}
                onClick={() => state.updateDraft(startDraft(item, analysis, history.version, 'adoption'))}>Adapt as {item.category === 'action' ? 'action' : 'conclusion'}</button>}
            </div>}
        </article>)}
      </details>)}
      <div className="flex flex-wrap gap-3">
        {state.offset > 0 && <button type="button" onClick={() => state.setOffset(state.offset - 5)}>Newer analyses</button>}
        {history.next_offset !== null && <button type="button" onClick={() => state.setOffset(history.next_offset ?? 0)}>Older analyses</button>}
      </div>
    </>}
    {draft && <><fieldset disabled={readOnly || !!state.busy} className="space-y-2">
      <legend>{draft.kind === 'review' ? 'Unsaved AI suggestion review' : 'Unsaved investigator adoption'}</legend>
      {stale && <div>
        <p>Review the reloaded server state before applying this draft. An obsolete suggestion requires a fresh analysis.</p>
        {target && history && <button type="button" onClick={() => change({ target, basis: history.version, confirmed: false })}>Keep suggestion draft and use loaded version</button>}
      </div>}
      {draft.kind === 'review' ? <>
        <label className="block">AI suggestion decision <select value={draft.review} onChange={event =>
          change({ review: event.target.value as Review, confirmed: false, note: '' })}>
          {Object.entries(reviews).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        {draft.review !== 'unreviewed' && <label className="block">Review note <textarea maxLength={1000} value={draft.note}
          onChange={event => change({ note: event.target.value })} /></label>}
      </> : <>
        <label className="block">Investigator wording <textarea maxLength={2000} value={draft.description}
          onChange={event => change({ description: event.target.value })} /></label>
        {draft.target.category === 'action' ? <>
          <label className="block">Action rationale <textarea maxLength={2000} value={draft.rationale}
            onChange={event => change({ rationale: event.target.value })} /></label>
          <label className="block">Responsible role <input maxLength={120} value={draft.role}
            onChange={event => change({ role: event.target.value })} /></label>
          <label className="block">Priority <select value={draft.priority} onChange={event =>
            change({ priority: event.target.value as Draft['priority'] })}>
            {['Low', 'Normal', 'High'].map(priority => <option key={priority}>{priority}</option>)}</select></label>
          <label className="block">Link conclusion <select value={draft.conclusion} onChange={event => change({ conclusion: event.target.value })}>
            <option value="">No linked conclusion</option>
            {conclusions?.map(item => <option key={item.id} value={item.id}>{item.content.description}</option>)}</select></label>
        </> : <>
          <label className="block">Context and limitations <textarea maxLength={2000} value={draft.context}
            onChange={event => change({ context: event.target.value })} /></label>
          {draft.target.category === 'contradiction' && <label className="block">Discrepancy explanation <textarea maxLength={2000}
            value={draft.resolution} onChange={event => change({ resolution: event.target.value })} /></label>}
        </>}
      </>}
      {(draft.kind === 'adoption' || draft.review === 'accepted') && <label className="block"><input type="checkbox" checked={draft.confirmed}
        onChange={event => change({ confirmed: event.target.checked })} /> {draft.kind === 'adoption'
          ? 'Confirm creation of a new investigator record in its initial review state.'
          : 'Acknowledge the limitations and evidence status.'}</label>}
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={saveDisabled} onClick={() => state.save(draft)}>
          {draft.kind === 'review' ? 'Save AI suggestion review' : 'Create new investigator record'}</button>
      </div>
    </fieldset><button type="button" disabled={!!state.busy} onClick={() => state.updateDraft()}>Discard suggestion draft</button></>}
  </section>;
}
