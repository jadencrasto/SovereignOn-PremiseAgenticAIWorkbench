import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { base, evidenceKey, matchesPassage, position, type Hit, type Selection } from './InvestigationEvidence';

const labels = {
  observation: 'Observation candidate', finding: 'Possible finding', hypothesis: 'Unresolved hypothesis',
  contradiction: 'Potential inconsistency', missing_information: 'Missing information', action: 'Proposed investigative action',
};
const reviewStates = ['Unreviewed AI suggestion', 'Accepted for investigation', 'Rejected', 'Needs clarification'] as const;
const MAX_SELECTED = 6;

type Review = typeof reviewStates[number];
export type Suggestion = {
  key: string; category: keyof typeof labels; text: string; evidence: Hit[];
  context: { field: string; label: string; text: string } | null;
  origin: 'Registered-source-supported' | 'User-reported' | null;
  uncertainty: 'needs_context' | 'tentative'; clarification: string | null;
  priority: 'Low' | 'Normal' | 'High' | null; role: string | null;
};
type Result = { version: 1; request_id: string; model: string; suggestions: Suggestion[] };
type Analysis = { scope: string; result: Result; at: string; reviews: Record<string, Review> };

function validate(result: Result, requestId: string, model: string, selections: Selection[], context: Record<string, string>) {
  if (result?.version !== 1 || result.model !== model || result.request_id !== requestId ||
      !Array.isArray(result.suggestions) || !result.suggestions.length || result.suggestions.length > 6 ||
      new Set(result.suggestions.map(item => item?.key)).size !== result.suggestions.length) throw new Error('Invalid analysis');
  for (const item of result.suggestions) {
    if (!item || typeof item.key !== 'string' || !/^S[1-6]$/.test(item.key) || !Object.hasOwn(labels, item.category) ||
        typeof item.text !== 'string' || (item.clarification !== null && typeof item.clarification !== 'string') ||
        !['needs_context', 'tentative'].includes(item.uncertainty) || !Array.isArray(item.evidence) || item.evidence.length > 4 ||
        item.evidence.some(hit => !selections.some(selection => matchesPassage(hit, selection))) ||
        new Set(item.evidence.map(hit => evidenceKey(hit.reference))).size !== item.evidence.length ||
        (item.context !== null && (!item.context || typeof item.context.label !== 'string' || typeof item.context.text !== 'string' ||
          !Object.hasOwn(context, item.context.field) || context[item.context.field] !== item.context.text)) ||
        (item.category === 'action'
          ? !['Low', 'Normal', 'High'].some(priority => priority === item.priority) ||
            !['Investigator', 'Records reviewer', 'Subject matter reviewer'].some(role => role === item.role) || !item.clarification
          : item.priority !== null || item.role !== null) ||
        (item.category === 'observation' ? (item.evidence.length
          ? item.evidence.length !== 1 || item.origin !== 'Registered-source-supported' || item.context !== null
          : item.origin !== 'User-reported' || !item.context || item.context.field === 'unknowns') : item.origin !== null) ||
        (item.category === 'finding' && !item.evidence.length) ||
        (item.category === 'hypothesis' && !item.evidence.length && !item.clarification) ||
        (item.category === 'missing_information' && !item.clarification) ||
        (item.category === 'contradiction' && new Set(item.evidence.map(hit => hit.reference.source_id)).size < 2)) {
      throw new Error('Invalid suggestion');
    }
  }
}

export function useConclusionSuggestions(model: string | undefined, context: Record<string, string>, choices: Selection[]) {
  const [keys, setKeys] = useState<string[]>([]);
  const [analysis, setAnalysis] = useState<Analysis>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const hadAnalysis = useRef(false);
  const selected = keys.flatMap(key => {
    const choice = choices.find(item => evidenceKey(item.reference) === key);
    return choice ? [choice] : [];
  });
  const scope = JSON.stringify([model, context, keys, selected]);
  const latest = useRef(scope);
  latest.current = scope;
  const current = analysis?.scope === scope ? analysis : undefined;
  useEffect(() => {
    setAnalysis(undefined);
    setBusy(false);
    setNotice(hadAnalysis.current ? 'The prior suggestion analysis was invalidated. Analyze again when the selected inputs are current.' : '');
    hadAnalysis.current = false;
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [scope]);

  const eligible = Boolean(model && context.title && context.problem && keys.length && selected.length === keys.length);
  const run = async () => {
    if (!eligible || !model || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    hadAnalysis.current = true;
    setAnalysis(undefined);
    setNotice('');
    setBusy(true);
    try {
      const result = await apiRequest<Result>(base + '/conclusions/analyze', {
        method: 'POST', signal: controller.signal, cache: 'no-store',
        body: JSON.stringify({
          request_id: requestId, model, context, references: selected.map(item => item.reference),
          locations: selected.map(({ citation: { passage_id, line, line_end, start, end, document_locator } }) =>
            ({ passage_id, line, line_end, start, end, document_locator })),
        }),
      });
      if (controller.signal.aborted || latest.current !== scope) return;
      validate(result, requestId, model, selected, context);
      setAnalysis({ scope, result, at: new Date().toISOString(), reviews: {} });
    } catch (error) {
      if (controller.signal.aborted || latest.current !== scope) return;
      const code = error instanceof ApiError ? error.code : undefined;
      const messages: Record<string, string> = {
        MODEL_UNAVAILABLE: 'Select an available local text model.',
        OLLAMA_UNAVAILABLE: 'The local model service is unavailable.',
        MODEL_TIMEOUT: 'Local analysis timed out.',
        CONCLUSION_LIMIT: 'Shorten the reported context or select fewer passages.',
        CONCLUSION_BUSY: 'A local suggestion request is already running.',
      };
      setNotice(code && Object.hasOwn(messages, code) ? messages[code] :
        error instanceof ApiError && error.status === 409 ? 'Selected evidence changed. Revalidate or reselect passages before analyzing.' :
          'The response could not be verified. No suggestions are available to adopt.');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  return {
    keys, setKeys, selected, eligible, busy, run, notice, current,
    cancel: () => {
      request.current?.abort();
      request.current = null;
      setBusy(false);
      setNotice('Suggestion analysis cancelled.');
    },
    review: (key: string, state: Review) => {
      setAnalysis(previous => previous === current && current
        ? { ...current, reviews: { ...current.reviews, [key]: state } } : previous);
    },
  };
}

export function ConclusionSuggestionPanel({ state, model, choices, disabled, onAdapt, renderEvidence }: {
  state: ReturnType<typeof useConclusionSuggestions>; model?: string; choices: Selection[]; disabled: boolean;
  onAdapt: (item: Suggestion, requestId: string) => void; renderEvidence: (item: Hit) => ReactNode;
}) {
  const { keys, setKeys, selected, current } = state;
  return <section className="space-y-2 rounded border p-3" aria-label="AI-assisted conclusions and action proposals">
    <h4 className="font-semibold">AI-assisted suggestions</h4>
    <p>Local model · {model || 'Select an available local text model'}</p>
    <p>Analysis uses the reported problem and equipment context, symptoms, recorded measurements, operating context, recorded unknowns, and the passages you select below.</p>
    <p>Suggestions are available only for the inputs used at the time of analysis. A change to those inputs requires a new analysis.</p>
    <fieldset className="space-y-1">
      <legend>Suggestion evidence scope · {selected.length} confirmed of {keys.length} selected</legend>
      {!choices.length && <p>Verify collected passages in Evidence before selecting an analysis scope.</p>}
      {choices.map(item => {
        const key = evidenceKey(item.reference);
        return <label key={key} className="block break-words"><input type="checkbox" checked={keys.includes(key)}
          disabled={!keys.includes(key) && keys.length >= MAX_SELECTED}
          onChange={event => {
            const checked = event.target.checked;
            setKeys(previous => checked
              ? previous.includes(key) || previous.length >= MAX_SELECTED ? previous : [...previous, key]
              : previous.filter(value => value !== key));
          }} /> Include for AI · {item.citation.label} · revision {item.reference.revision} · {position(item.citation)}</label>;
      })}
      {selected.length !== keys.length && <p role="status">Selected passages are stale or unconfirmed. Revalidate the exact references or remove unavailable selections.{' '}
        <button type="button" className="underline" onClick={() => setKeys(selected.map(item => evidenceKey(item.reference)))}>Remove unavailable selections</button></p>}
    </fieldset>
    <div className="flex flex-wrap gap-3">
      <button type="button" className="underline disabled:opacity-50" disabled={!state.eligible || state.busy || disabled}
        onClick={() => void state.run()}>Analyze investigation with local AI</button>
      {state.busy && <button type="button" className="underline" onClick={state.cancel}>Cancel suggestion analysis</button>}
    </div>
    {state.busy && <p role="status">Local suggestion analysis is running.</p>}
    {state.notice && <p role="status">{state.notice}</p>}
    {current && <div className="space-y-2">
      <p>Current analysis · <time dateTime={current.at}>{new Date(current.at).toLocaleString()}</time> · {selected.length} selected passages</p>
      {current.result.suggestions.map(item => {
        const review = current.reviews[item.key] ?? reviewStates[0];
        return <article key={item.key} className="space-y-1 break-words rounded border p-2">
          <h5 className="font-semibold">{labels[item.category]} · {review}</h5>
          <p>{item.text}</p>
          <p>Uncertainty · {item.uncertainty === 'needs_context' ? 'Needs more context' : 'Tentative'}</p>
          {item.context && <p className="whitespace-pre-wrap">{item.context.label} · {item.context.text}</p>}
          {item.origin && <p>Origin · {item.origin}</p>}
          {item.clarification && item.category !== 'action' && <p>{item.clarification}</p>}
          {item.priority && <p>{item.priority} priority · {item.role}</p>}
          {item.evidence.map(evidence => <div key={evidenceKey(evidence.reference)}>{renderEvidence(evidence)}</div>)}
          <label className="block">AI suggestion review {item.key}{' '}
            <select value={review} onChange={event => state.review(item.key, event.target.value as Review)}>
              {reviewStates.map(option => <option key={option}>{option}</option>)}
            </select>
          </label>
          <button type="button" className="underline disabled:opacity-50"
            disabled={disabled || review !== 'Accepted for investigation'}
            onClick={() => onAdapt(item, current.result.request_id)}>Adapt suggestion {item.key}</button>
        </article>;
      })}
    </div>}
  </section>;
}
