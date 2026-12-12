import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { base, evidenceKey, matchesPassage, passageIdentity, position, Passage, type Hit, type Selection } from './InvestigationEvidence';

const labels = {
  similarity: 'Documented similarity', difference: 'Documented difference', recurring_pattern: 'Potential recurring pattern',
  contradiction: 'Potential contradiction', historical_approach: 'Historical investigative approach',
  missing_context: 'Missing comparison context', insufficient_evidence: 'Insufficient evidence',
};
const reviewStates = ['Unreviewed AI suggestion', 'Accepted for investigation', 'Rejected', 'Needs clarification'] as const;
const MAX_SIDE = 6;
const roles = ['current', 'historical'] as const;
type Role = typeof roles[number];
type Review = typeof reviewStates[number];
type ByRole<T> = Record<Role, T>;
export type CrossSuggestion = ByRole<Hit[]> & {
  key: string; category: keyof typeof labels; summary: string; context: string; limitation: string;
};
type ComparisonContext = { title: string; problem: string; equipment: string; description: string; symptoms: string };
type Result = { version: 1; request_id: string; model: string; suggestions: CrossSuggestion[] };
type Analysis = { scope: string; result: Result; reviews: Record<string, Review>; acknowledged: Record<string, boolean> };
const keyOf = (item: Selection) => evidenceKey(item.reference);
const identityOf = (item: Selection) => passageIdentity(item.reference);

function validate(result: Result, requestId: string, model: string, selected: ByRole<Selection[]>) {
  if (result?.version !== 1 || result.request_id !== requestId || result.model !== model || !Array.isArray(result.suggestions) ||
      !result.suggestions.length || result.suggestions.length > 6 ||
      new Set(result.suggestions.map(item => item?.key)).size !== result.suggestions.length) throw new Error('Invalid comparison');
  for (const item of result.suggestions) {
    if (!item || typeof item.key !== 'string' || !/^S[1-6]$/.test(item.key) || !Object.hasOwn(labels, item.category) ||
        ![item.summary, item.context, item.limitation].every(text => typeof text === 'string' && text.length <= 300) ||
        roles.some(role => !Array.isArray(item[role]) || !item[role].length || item[role].length > 2 ||
          item[role].some(hit => !selected[role].some(record => matchesPassage(hit, record))) ||
          new Set(item[role].map(keyOf)).size !== item[role].length) ||
        item.current.some(first => item.historical.some(second => identityOf(first) === identityOf(second))) ||
        (['contradiction', 'recurring_pattern'].includes(item.category) &&
          !item.current.some(first => item.historical.some(second => first.reference.source_id !== second.reference.source_id)))) {
      throw new Error('Invalid role-scoped comparison');
    }
  }
}

function selectionPayload(items: Selection[]) {
  return {
    references: items.map(item => item.reference),
    locations: items.map(({ citation: { passage_id, line, line_end, start, end, document_locator } }) =>
      ({ passage_id, line, line_end, start, end, document_locator })),
  };
}

export function useHistoricalComparison({ model, context, choices, investigationScope, enabled, onEvidenceChanged }: {
  model?: string; context: ComparisonContext; choices: ByRole<Selection[]>; investigationScope: string; enabled: boolean;
  onEvidenceChanged: (current: Selection[], historical: Selection[], origin: AbortController) => void;
}) {
  const [keys, setKeys] = useState<ByRole<string[]>>({ current: [], historical: [] });
  const [analysis, setAnalysis] = useState<Analysis>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const controller = useRef<AbortController | null>(null);
  const hadAnalysis = useRef(false);
  const invalidationNotice = useRef<string | undefined>(undefined);
  const resolve = (role: Role) => keys[role].flatMap(key => choices[role].filter(item => keyOf(item) === key));
  const selected = { current: resolve('current'), historical: resolve('historical') };
  const scope = JSON.stringify([enabled, model, context, investigationScope, keys, selected]);
  const latest = useRef(scope);
  latest.current = scope;
  const current = analysis?.scope === scope ? analysis : undefined;

  useEffect(() => {
    setAnalysis(undefined);
    setBusy(false);
    setNotice(invalidationNotice.current ?? (hadAnalysis.current ? 'The prior comparison was invalidated. Verify the selected inputs and start a new analysis.' : ''));
    invalidationNotice.current = undefined;
    hadAnalysis.current = false;
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [scope]);

  const missing = [
    !enabled || !context.title || !context.problem ? 'Create an investigation with a title and reported problem.' : '',
    !model ? 'Select an available local text model.' : '',
    ...roles.map(role => selected[role].length !== keys[role].length
      ? `Revalidate or clear unconfirmed or unavailable ${role} selections.`
      : !keys[role].length ? `Select at least one verified ${role} passage.` : ''),
    selected.current.length && selected.historical.length &&
      !selected.current.some(first => selected.historical.some(second => identityOf(first) !== identityOf(second)))
      ? 'Choose different passages for these evidence roles.' : '',
  ].filter(Boolean);
  const run = async () => {
    if (missing.length || !model || controller.current) return;
    const request = new AbortController();
    controller.current = request;
    const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    hadAnalysis.current = true;
    setBusy(true);
    setNotice('');
    setAnalysis(undefined);
    try {
      const result = await apiRequest<Result>(base + '/historical-comparison/analyze', {
        method: 'POST', signal: request.signal, cache: 'no-store',
        body: JSON.stringify({ request_id: requestId, model, context,
          current: selectionPayload(selected.current), historical: selectionPayload(selected.historical) }),
      });
      if (request.signal.aborted || latest.current !== scope) return;
      validate(result, requestId, model, selected);
      setAnalysis({ scope, result, reviews: {}, acknowledged: {} });
    } catch (error) {
      if (request.signal.aborted || latest.current !== scope) return;
      const code = error instanceof ApiError ? error.code : undefined;
      const messages: Record<string, string> = {
        HISTORICAL_BUSY: 'A historical comparison is already running.',
        HISTORICAL_LIMIT: 'Shorten the reported context or select fewer or shorter excerpts.',
        MODEL_UNAVAILABLE: 'Select an available local text model.',
        OLLAMA_UNAVAILABLE: 'The local model service is unavailable.',
        MODEL_TIMEOUT: 'Local comparison timed out.',
      };
      if (code === 'HISTORICAL_EVIDENCE_CHANGED') {
        invalidationNotice.current = 'Evidence changed during comparison. Revalidate both evidence roles before running a new analysis.';
        onEvidenceChanged(selected.current, selected.historical, request);
        setNotice(invalidationNotice.current);
      } else {
        setNotice(code && Object.hasOwn(messages, code) ? messages[code] : 'The comparison could not be verified. No suggestions were shown.');
      }
    } finally {
      if (controller.current === request) {
        controller.current = null;
        setBusy(false);
      }
    }
  };

  return {
    keys, selected, missing, current, busy, notice, run,
    select: (role: Role, key: string, checked: boolean) => setKeys(previous => ({
      ...previous, [role]: checked ? previous[role].includes(key) || previous[role].length >= MAX_SIDE
        ? previous[role] : [...previous[role], key] : previous[role].filter(value => value !== key),
    })),
    clearUnavailable: (role: Role) => setKeys(previous => ({ ...previous, [role]: selected[role].map(keyOf) })),
    cancel: () => {
      controller.current?.abort();
      controller.current = null;
      setBusy(false);
      setNotice('Historical comparison cancelled.');
    },
    acknowledge: (key: string, checked: boolean) => setAnalysis(previous => previous && previous.scope === scope
      ? { ...previous, acknowledged: { ...previous.acknowledged, [key]: checked },
        reviews: checked ? previous.reviews : { ...previous.reviews, [key]: reviewStates[0] } } : previous),
    review: (key: string, review: Review) => setAnalysis(previous => previous?.scope === scope && previous.acknowledged[key]
      ? { ...previous, reviews: { ...previous.reviews, [key]: review } } : previous),
  };
}

export function HistoricalComparisonPanel({ state, model, title, choices, editorOpen, onAdapt }: {
  state: ReturnType<typeof useHistoricalComparison>; model?: string; title: string; choices: ByRole<Selection[]>; editorOpen: boolean;
  onAdapt: (suggestion: CrossSuggestion, requestId: string, kind: 'entry' | 'action') => void;
}) {
  return <section aria-label="AI comparison with historical references" className="space-y-3 rounded border p-3">
    <h4 className="font-semibold">Compare with historical references</h4>
    <p className="break-words">Current investigation · {title || 'Untitled'} · Local model · {model || 'None selected'}</p>
    <p>Choose passages from both evidence roles. Historical relevance and current evidence remain separate.</p>
    {roles.map(role => <fieldset key={role} className="space-y-1">
      <legend>{role === 'current' ? 'Current evidence' : 'Historical references'} · {state.selected[role].length} verified of {state.keys[role].length} selected</legend>
      {!choices[role].length && <p>No verified {role} passages are available to select.</p>}
      {choices[role].map(item => {
        const key = keyOf(item), checked = state.keys[role].includes(key);
        return <label key={key} className="block break-words">
          <input type="checkbox" checked={checked} disabled={!checked && state.keys[role].length >= MAX_SIDE}
            onChange={event => state.select(role, key, event.target.checked)} />
          {' '}Include {role} · {item.citation.label} · revision {item.reference.revision} · {position(item.citation)}
          {checked && <span className="block break-all text-xs">Source ID {item.reference.source_id} · digest {item.reference.digest}</span>}
        </label>;
      })}
      {state.keys[role].length !== state.selected[role].length &&
        <button type="button" className="underline" onClick={() => state.clearUnavailable(role)}>Clear unavailable {role} selections</button>}
    </fieldset>)}
    {!!state.missing.length && <ul className="list-disc pl-5">{state.missing.map(message => <li key={message}>{message}</li>)}</ul>}
    <button type="button" className="underline disabled:opacity-50" disabled={Boolean(state.missing.length) || state.busy || editorOpen}
      onClick={() => void state.run()}>Analyze current investigation against historical references</button>
    {state.busy && <p role="status">Comparing the selected evidence roles…{' '}
      <button type="button" className="underline" onClick={state.cancel}>Cancel historical comparison</button></p>}
    {state.notice && <p role="status">{state.notice}</p>}
    {state.current?.result.suggestions.map(item => {
      const current = state.current!;
      const review = current.reviews[item.key] ?? reviewStates[0];
      return <article key={item.key} className="space-y-2 rounded border p-2">
        <h5 className="font-semibold">{labels[item.category]} · {review}</h5>
        <p>{item.summary}</p>
        <p>{item.context}</p>
        <p>{item.limitation}</p>
        {roles.map(role => <section key={role} aria-label={role === 'current' ? 'Current comparison evidence' : 'Historical comparison evidence'}>
          <h6 className="font-medium">{role === 'current' ? 'Current evidence' : 'Historical reference evidence'}</h6>
          {item[role].map(hit => <div key={keyOf(hit)} className="break-words rounded border p-2">
            <p>{hit.citation.label} · revision {hit.reference.revision} · {position(hit.citation)}</p>
            <Passage hit={hit} />
          </div>)}
        </section>)}
        <label className="block"><input type="checkbox" checked={Boolean(current.acknowledged[item.key])}
          onChange={event => state.acknowledge(item.key, event.target.checked)} />
          {' '}I reviewed both evidence roles for suggestion {item.key}</label>
        <label className="block">Historical suggestion review {item.key}{' '}
          <select value={review} disabled={!current.acknowledged[item.key]}
            onChange={event => state.review(item.key, event.target.value as Review)}>
            {reviewStates.map(option => <option key={option}>{option}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-3">
          <button type="button" className="underline disabled:opacity-50" disabled={editorOpen || review !== 'Accepted for investigation'}
            onClick={() => onAdapt(item, current.result.request_id, 'entry')}>Adapt as conclusion {item.key}</button>
          <button type="button" className="underline disabled:opacity-50" disabled={editorOpen || review !== 'Accepted for investigation'}
            onClick={() => onAdapt(item, current.result.request_id, 'action')}>Adapt as investigative action {item.key}</button>
        </div>
      </article>;
    })}
    <p>Acceptance records usefulness for this investigation. New conclusions and actions require separate confirmation.</p>
  </section>;
}
