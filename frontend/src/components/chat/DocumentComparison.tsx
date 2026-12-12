import { useEffect, useRef, useState } from 'react';
import { apiRequest, ApiError } from '../../api/client';
import type { LocalDocumentLocator } from '../../types';

type Reference = { source_id: string; revision: number; digest: string };
export type ComparisonSource = Reference & {
  label: string;
  passages: number;
  document?: { format: string; status: 'ready' | 'partial'; warnings: string[] };
};
type NativeLocator = Exclude<LocalDocumentLocator, { format: 'xlsx' }>;
type Line = { line: number; text: string; document_locator?: NativeLocator };
type Change = { id: string; kind: 'added' | 'removed' | 'modified'; first: Line[]; second: Line[] };
type Result = {
  comparison_id: string;
  first: Reference & { label: string; format: string };
  second: Reference & { label: string; format: string };
  changes: Change[];
  unchanged_lines: number;
};
type Outcome = { kind: 'loading' } | { kind: 'error'; message: string; stale?: boolean } | { kind: 'ready'; result: Result };
type Interpretation = {
  change_id: string;
  classification: 'review_recommended' | 'context_needed' | 'informational';
  change_summary: string;
  explanation: string;
  uncertainty: string;
  evidence: { side: 'first' | 'second'; line: number }[];
};
type InterpretationResult = { comparison_id: string; model: string; interpretation: Interpretation };
const reviewLabels = { review_recommended: 'Review recommended', context_needed: 'Context needed', informational: 'Informational' };

const referenceKey = (source: Reference) => `${source.source_id}:${source.revision}:${source.digest}`;
const formatOf = (source: ComparisonSource) => source.document?.format ?? (source.label.toLowerCase().endsWith('.md') ? 'md' : 'txt');
function unavailable(source?: ComparisonSource) {
  if (!source) return undefined;
  if (formatOf(source) === 'xlsx') return 'XLSX requires worksheet-aware comparison and is unavailable here.';
  if (!source.passages || (source.document && (source.document.status !== 'ready' || source.document.warnings.length))) {
    return 'This source needs usable text with complete extraction. Review its extraction details.';
  }
}

function locatorLabel(locator: NativeLocator) {
  if (locator.format === 'pdf') {
    const position = locator.table ? `, table ${locator.table}, row ${locator.row}` : locator.block ? `, block ${locator.block}` : '';
    return `page ${locator.page}${position}`;
  }
  if (locator.paragraph) return `paragraph ${locator.paragraph}`;
  return `table ${locator.table}, row ${locator.row}`;
}

function EvidenceLines({ title, lines, cited }: { title: string; lines: Line[]; cited?: number[] }) {
  return <section aria-label={title} className="min-w-0 space-y-1">
    <h4 className="font-medium">{title}</h4>
    {lines.length ? <ol className="space-y-1">
      {lines.map(line => <li key={line.line} className="rounded bg-white p-2">
        <p className="text-slate-600">Extracted line {line.line}{line.document_locator && ` · ${locatorLabel(line.document_locator)}`}
          {cited?.includes(line.line) && <strong> · Cited in interpretation</strong>}</p>
        <p className="whitespace-pre-wrap break-words">{line.text || <span className="italic text-slate-500">Blank line</span>}</p>
      </li>)}
    </ol> : <p>No changed lines on this side.</p>}
  </section>;
}

const groups = { added: 'Added', removed: 'Removed', modified: 'Modified' } as const;

export function DocumentComparison({ sources, checking, model }: {
  sources?: ComparisonSource[]; checking: boolean; model?: string;
}) {
  const [pair, setPair] = useState<[string, string]>(['', '']);
  const [outcome, setOutcome] = useState<Outcome>();
  const active = useRef<AbortController | null>(null);
  const activeInterpretation = useRef<AbortController | null>(null);
  const [interpreting, setInterpreting] = useState<string>();
  const [interpretations, setInterpretations] = useState<Record<string, InterpretationResult>>({});
  const [interpretationError, setInterpretationError] = useState<{ id: string; message: string }>();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const first = sources?.find(source => referenceKey(source) === pair[0]);
  const second = sources?.find(source => referenceKey(source) === pair[1]);
  const unverified = checking || !sources;
  const stale = !unverified && Boolean((pair[0] && !first) || (pair[1] && !second));
  const unsupported = unavailable(first) || unavailable(second);
  const same = Boolean(first && second && first.source_id === second.source_id);
  const rejected = outcome?.kind === 'error' && outcome.stale;

  const cancelInterpretation = () => {
    activeInterpretation.current?.abort();
    activeInterpretation.current = null;
    setInterpreting(undefined);
  };

  const clearReview = () => {
    cancelInterpretation();
    setInterpretations({});
    setInterpretationError(undefined);
    setNotes({});
  };

  useEffect(() => {
    if (unverified || stale) {
      active.current?.abort();
      active.current = null;
      setOutcome(current => current?.kind === 'loading' || stale && current?.kind === 'ready' ? undefined : current);
    }
    if (stale) clearReview();
    else if (unverified) cancelInterpretation();
  }, [unverified, stale]);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    cancelInterpretation();
    setInterpretations({});
    setInterpretationError(undefined);
    return () => activeInterpretation.current?.abort();
  }, [model]);

  const choose = (index: number, value: string) => {
    active.current?.abort();
    active.current = null;
    clearReview();
    setPair(index === 0 ? [value, pair[1]] : [pair[0], value]);
    setOutcome(undefined);
  };

  const sourceRef = ({ source_id, revision, digest }: Reference) => ({ source_id, revision, digest });
  const compare = async () => {
    if (!first || !second || checking || same || unsupported || rejected || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    clearReview();
    setOutcome({ kind: 'loading' });
    try {
      const result = await apiRequest<Result>('/api/chat/local-knowledge/compare', {
        method: 'POST', body: JSON.stringify({ first: sourceRef(first), second: sourceRef(second) }),
        signal: controller.signal, cache: 'no-store',
      });
      if (controller.signal.aborted) return;
      if (!result?.first || !result.second || referenceKey(result.first) !== pair[0] ||
          referenceKey(result.second) !== pair[1] || !/^[0-9a-f]{64}$/.test(result.comparison_id) ||
          !Array.isArray(result.changes) || result.changes.some((change, i) => change.id !== `change-${i + 1}`)) {
        throw new Error('Unexpected comparison response');
      }
      setOutcome({ kind: 'ready', result });
    } catch (failure) {
      if (controller.signal.aborted) return;
      const status = failure instanceof ApiError ? failure.status : undefined;
      if (status === 404 || status === 409) {
        setOutcome({ kind: 'error', stale: true, message: 'A selected source changed or is unavailable. Refresh the source list and explicitly reselect the pair.' });
      } else if (status === 401 || status === 403) {
        setOutcome({ kind: 'error', message: 'The comparison could not be authorized. Check your session and source access.' });
      } else if (status === 422) {
        setOutcome({ kind: 'error', message: 'The source pair could not be compared. Check extraction status and the 512-line limit per source.' });
      } else {
        setOutcome({ kind: 'error', message: 'The comparison could not be confirmed. Check the source list and try again.' });
      }
    } finally {
      if (active.current === controller) active.current = null;
    }
  };

  const result = !unverified && !stale && outcome?.kind === 'ready' ? outcome.result : undefined;
  const interpret = async (change: Change) => {
    if (!result || !model || activeInterpretation.current) return;
    const controller = new AbortController();
    activeInterpretation.current = controller;
    setInterpreting(change.id);
    setInterpretationError(undefined);
    try {
      const response = await apiRequest<InterpretationResult>('/api/chat/local-knowledge/compare/interpret', {
        method: 'POST', signal: controller.signal, cache: 'no-store',
        body: JSON.stringify({ first: sourceRef(result.first), second: sourceRef(result.second),
          comparison_id: result.comparison_id, change_id: change.id, model }),
      });
      if (controller.signal.aborted) return;
      const item = response?.interpretation;
      if (response?.comparison_id !== result.comparison_id || response.model !== model || item?.change_id !== change.id ||
          !Object.hasOwn(reviewLabels, item.classification) || !Array.isArray(item.evidence) ||
          !item.evidence.length || item.evidence.some(ref => (ref.side !== 'first' && ref.side !== 'second') ||
            !change[ref.side].some(line => line.line === ref.line))) {
        throw new Error('Unexpected interpretation response');
      }
      setInterpretations(current => ({ ...current, [change.id]: response }));
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && (failure.status === 409 || failure.status === 404)) {
        clearReview();
        setOutcome({ kind: 'error', stale: true, message: 'A compared source changed or is unavailable. Refresh the source list, reselect, and compare again.' });
        return;
      }
      const code = failure instanceof ApiError ? failure.code : undefined;
      setInterpretationError({ id: change.id, message: ({
        MODEL_TIMEOUT: 'The local model timed out. The extracted comparison is still available.',
        MODEL_UNAVAILABLE: 'Select an available local text model to interpret this change.',
        OLLAMA_UNAVAILABLE: 'The local model service is unavailable.',
        MODEL_INCOMPLETE: 'The local model returned an incomplete or invalid response.',
        IMPACT_INVALID: 'The model response could not be verified against the selected change.',
        IMPACT_LIMIT: 'This change exceeds the interpretation limit or has no nonblank evidence.',
      } as Record<string, string>)[code ?? ''] ?? 'The interpretation could not be confirmed. The extracted comparison is still available.' });
    } finally {
      if (activeInterpretation.current === controller) {
        activeInterpretation.current = null;
        setInterpreting(undefined);
      }
    }
  };
  return <details className="border-t pt-2">
    <summary className="cursor-pointer font-medium focus-visible:outline">Compare registered sources</summary>
    <div className="space-y-2 py-2">
      <p>Choose two current registrations in before and after order. Comparison uses extracted text; older replaced revisions are unavailable.</p>
      <div className="grid gap-2 md:grid-cols-2">
        {[first, second].map((source, index) => <label key={index} className="min-w-0 space-y-1">
          <span className="block font-medium">{index === 0 ? 'First source (before)' : 'Second source (after)'}</span>
          <select className="w-full rounded border p-1" value={pair[index]} disabled={checking} onChange={event => choose(index, event.target.value)}>
            <option value="">Choose a source</option>
            {pair[index] && !source && <option value={pair[index]} disabled>Previously selected revision unavailable</option>}
            {sources?.map(option => <option key={referenceKey(option)} value={referenceKey(option)}>
              {option.label} · {formatOf(option).toUpperCase()} · revision {option.revision}
            </option>)}
          </select>
          {source && <span className="block break-all">Source ID {source.source_id}</span>}
        </label>)}
      </div>
      {sources && sources.length < 2 && !checking && <p>Register two sources to compare them.</p>}
      {checking && <p role="status">Checking source revisions…</p>}
      {!sources && !checking && <p role="status">Source revisions could not be confirmed. Refresh the source list before comparing.</p>}
      {stale && <p role="status">A selected revision is no longer current. Select the intended revisions again.</p>}
      {same && <p>Choose two different sources.</p>}
      {unsupported && <p role="status">{unsupported}</p>}
      {outcome?.kind === 'error' && <p role="alert">{outcome.message}</p>}
      <button type="button" className="rounded border px-2 py-1 font-medium focus-visible:outline disabled:opacity-50"
        disabled={!first || !second || checking || same || Boolean(unsupported || rejected) || outcome?.kind === 'loading'}
        onClick={() => void compare()}>Compare selected revisions</button>
      {outcome?.kind === 'loading' && <p role="status">Comparing selected revisions…</p>}
      {result && <section aria-label="Comparison result" className="space-y-2">
        <h3 className="font-semibold">Extracted text comparison</h3>
        {[result.first, result.second].map((source, index) => <p key={source.source_id} className="break-all">
          {index === 0 ? 'Before' : 'After'} · {source.label} · {source.format.toUpperCase()} · revision {source.revision} · ID {source.source_id}
        </p>)}
        <p role="status">{result.changes.length === 0
          ? 'No differences in the registered extracted text.'
          : `${result.changes.length} change sections · ${result.unchanged_lines} unchanged lines`}</p>
        {result.changes.length > 0 && <p>{model ? `Interpretation model · ${model}`
          : 'Choose an available local text model to interpret changes.'} Review notes last only in this comparison workspace.</p>}
        {Object.entries(groups).map(([kind, label]) => {
          const changes = result.changes.filter(change => change.kind === kind);
          return changes.length > 0 && <section key={kind} aria-label={`${label} sections`} className="space-y-1">
            <h4 className="font-semibold">{label} ({changes.length})</h4>
            {changes.map((change, index) => {
              const interpreted = interpretations[change.id];
              const item = interpreted?.model === model ? interpreted?.interpretation : undefined;
              const cited = (side: 'first' | 'second') => item?.evidence.filter(ref => ref.side === side).map(ref => ref.line);
              return <details key={change.id} className="rounded border bg-slate-50 p-2">
              <summary className="cursor-pointer break-words">
                {label} section {index + 1} · {change.second[0]?.text.slice(0, 110) || change.first[0]?.text.slice(0, 110) || 'Blank lines'}
              </summary>
              <div className="mt-2 grid gap-2 md:grid-cols-2">
                <EvidenceLines title="Before evidence" lines={change.first} cited={cited('first')} />
                <EvidenceLines title="After evidence" lines={change.second} cited={cited('second')} />
              </div>
              <div className="mt-2 space-y-2">
                <button type="button" className="underline disabled:opacity-50" disabled={!model || Boolean(interpreting)}
                  onClick={() => void interpret(change)}>Interpret this change</button>
                {interpreting === change.id && <p role="status">Requesting local interpretation…{' '}
                  <button type="button" className="underline" onClick={cancelInterpretation}>Cancel interpretation</button></p>}
                {interpretationError?.id === change.id && <p role="alert">{interpretationError.message}</p>}
                {item && <section aria-label="AI interpretation" className="space-y-1">
                  <h5 className="font-semibold">AI-assisted interpretation · {reviewLabels[item.classification]}</h5>
                  <p>{item.change_summary}</p>
                  <p>{item.explanation}</p>
                  <p>{item.uncertainty}</p>
                </section>}
                <label className="block">Review note{' '}
                  <select value={notes[change.id] ?? ''} onChange={event => {
                    const value = event.target.value;
                    setNotes(current => ({ ...current, [change.id]: value }));
                  }}>
                    <option value="">No review note</option>
                    <option value="reviewed">Reviewed</option>
                    <option value="investigate">Needs further investigation</option>
                    <option value="not_relevant">Not relevant to this review</option>
                  </select>
                </label>
              </div>
            </details>;
            })}
          </section>;
        })}
      </section>}
    </div>
  </details>;
}
