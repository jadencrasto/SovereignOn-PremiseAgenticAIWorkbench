import { useState } from 'react';
import type { ChatMessage, LocalKnowledgeResult, LocalTurnState } from '../../types';
import type { LocalSubmission } from './localTurns';

export type WorkflowAttempt = { turn: string; attempt: number };
const control = 'rounded px-2 py-1 text-blue-800 underline focus-visible:outline aria-pressed:bg-blue-50';
const states: Record<LocalTurnState['state'], string> = {
  running: 'Running', waiting_clarification: 'Needs input', completed: 'Completed',
  failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted · outcome unconfirmed',
};
const checkpoints: Record<NonNullable<LocalTurnState['workflow_progress']>[number], string> = {
  retrieve: 'Source retrieval', compare: 'Evidence comparison', vision: 'Image analysis', evidence: 'Evidence preparation',
};
const coverageLabels: Record<NonNullable<LocalKnowledgeResult['coverage']>[number]['state'], string> = {
  supported: 'Supported by cited evidence', incomplete: 'Incomplete evidence',
  absent: 'No supporting evidence', conflict: 'Conflicting evidence',
};
const receiptLabels: Record<LocalKnowledgeResult['state'], string> = {
  grounded: 'Cited evidence recorded.', partial: 'Partial evidence.', insufficient: 'Insufficient evidence.',
  unavailable: 'Evidence receipt unavailable.',
};
const failureDetails: Record<string, string> = {
  OLLAMA_UNAVAILABLE: 'Local Ollama was unavailable. Check Models before starting another attempt.',
  MODEL_UNAVAILABLE: 'The selected model was unavailable. Check Models before starting another attempt.',
  LOCAL_VISION_MODEL_UNAVAILABLE: 'The selected vision model was unavailable. Check Models before starting another attempt.',
  MODEL_TIMEOUT: 'The local model timed out.',
  MODEL_INCOMPLETE: 'The local model returned incomplete output.',
  LOCAL_TOOL_FAILED: 'The tool could not produce a verified result.',
  LOCAL_DRAFT_FAILED: 'The draft could not be assembled.',
  LOCAL_KNOWLEDGE_CHANGED: 'The selected source revisions changed.',
};

const keyOf = ({ turn, attempt }: WorkflowAttempt) => JSON.stringify([turn, attempt]);

function focusResult(id: string, evidence = false) {
  const target = document.getElementById(id);
  if (!target) return;
  const details = target.tagName === 'DETAILS' ? target as HTMLDetailsElement : undefined;
  if (details) details.open = true;
  const inspect = evidence ? target.querySelector<HTMLButtonElement>('[data-evidence-inspect]') : undefined;
  if (inspect) {
    inspect.focus();
    inspect.click();
  } else {
    (details?.querySelector('summary') ?? target).focus();
  }
}

export function LocalWorkflowActivity({ sessionId, messages, pending, selectedByHistory, onReview, onOpenInvestigations }: {
  sessionId: string;
  messages: ChatMessage[];
  pending?: Pick<LocalSubmission, 'session_id' | 'turn_id' | 'attempt' | 'message'> | null;
  selectedByHistory?: WorkflowAttempt;
  onReview: (attempt: WorkflowAttempt) => void;
  onOpenInvestigations?: () => void;
}) {
  const [selected, setSelected] = useState<WorkflowAttempt | undefined>(selectedByHistory);
  const [area, setArea] = useState<'Activity' | 'Outcome' | 'Inspection' | 'Review'>('Activity');
  const runs = messages.flatMap(message => message.role === 'user' && !message.withheld && message.localTurn
    ? [{ turn: message.id, attempt: message.localTurn.attempt, title: message.content, saved: message.localTurn }] : []);
  const inFlight = pending?.session_id === sessionId
    ? { turn: pending.turn_id, attempt: pending.attempt, title: pending.message } : undefined;
  const current = selected ?? inFlight ?? runs.at(-1);
  if (!current) return null;
  const key = keyOf(current);
  const savedRun = runs.find(run => keyOf(run) === key);
  const saved = savedRun?.saved;
  const isLive = !saved && inFlight && keyOf(inFlight) === key;
  const preview = isLive ? messages.find(message => message.role === 'assistant' && message.localPreview &&
    !message.withheld && message.id === 'preview-' + current.turn && message.localPreviewAttempt === current.attempt) : undefined;
  const reply = saved?.assistant_id ? messages.find(message => message.role === 'assistant' &&
    !message.localPreview && message.id === saved.assistant_id) : undefined;
  const result = reply && !reply.withheld && !reply.isStreaming && !saved?.knowledge_scope_stale &&
    reply.localKnowledge?.state !== 'unavailable' ? reply : undefined;
  const steps = saved?.workflow_progress ?? [];
  const partial = steps.length > 0 && saved?.state !== 'completed' && saved?.state !== 'running' &&
    saved?.state !== 'waiting_clarification';
  const retained = saved && states[saved.state];
  const status = retained
    ? reply?.withheld ? retained + ' · response withheld' : partial ? retained + ' · partial work recorded' : retained
    : preview?.checkingLocalOutcome ? 'Checking saved outcome' : preview?.isStreaming
      ? preview.localActivity?.length ? 'Receiving activity' : 'Waiting for acknowledgement'
      : isLive ? 'Submission outcome unconfirmed' : 'Attempt unavailable in current history';
  const failure = saved?.error_code && Object.hasOwn(failureDetails, saved.error_code)
    ? failureDetails[saved.error_code] : undefined;
  const receipt = result?.localKnowledge;
  const citations = receipt?.state === 'grounded' || receipt?.state === 'partial' ? receipt.citations : [];
  const selectedSources = saved?.knowledge_scope?.mode === 'selected' ? saved.knowledge_scope.sources : undefined;
  const evidenceStatus = reply?.withheld ? 'Evidence or output withheld.'
    : saved?.knowledge_scope_stale ? 'Selected source revisions are stale or unavailable.'
    : reply?.localKnowledge?.state === 'unavailable' ? receiptLabels.unavailable
    : receipt ? receiptLabels[receipt.state] : 'Evidence coverage is unconfirmed.';
  const hasToolActivity = Boolean(result?.toolEvents?.length || preview);
  const options = inFlight && !runs.some(run => keyOf(run) === keyOf(inFlight)) ? [...runs, inFlight] : runs;
  const unavailable = selected && !options.some(run => keyOf(run) === key);

  return <section aria-label="Local workflow activity" className="max-h-[32dvh] shrink-0 overflow-y-auto border-b border-slate-200 px-4 py-2 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex min-w-0 items-center gap-2">Attempt
        <select className="min-w-0 max-w-[58vw] rounded border px-2 py-1 focus-visible:outline" value={selected ? key : ''}
          onChange={event => setSelected(options.find(run => keyOf(run) === event.target.value))}>
          <option value="">Follow latest attempt</option>
          {options.map(run => <option key={keyOf(run)} value={keyOf(run)}>
            Attempt {run.attempt} · {run.title.trim().slice(0, 72) || 'Local task'}
          </option>)}
          {unavailable && <option value={key}>Attempt {selected.attempt} · unavailable</option>}
        </select>
      </label>
      <p role="status" className="text-xs text-slate-700">Attempt {current.attempt} · {status}</p>
      {saved?.template && <p className="text-xs text-slate-700 break-all">{saved.template.id} · Version {saved.template.version}</p>}
    </div>
    <nav aria-label="Workflow result views" className="my-1 flex flex-wrap gap-1">
      {(['Activity', 'Outcome', 'Inspection', 'Review'] as const).map(view => <button key={view} type="button" className={control}
        id={view === 'Activity' ? 'local-workflow-activity' : undefined} aria-pressed={area === view}
        aria-controls="local-workflow-result" onClick={() => setArea(view)}>{view}</button>)}
    </nav>
    <div id="local-workflow-result" role="region" aria-label={area} className="space-y-1 text-xs">
      {area === 'Activity' && <>
        {!!steps.length && <ol aria-label="Saved workflow checkpoints" className="list-decimal space-y-1 pl-5">
          {steps.map(step => <li key={step}>
            {checkpoints[step]} · Recorded checkpoint
            {step === 'vision' && ' · Image outcome may be unavailable'}
            {step === 'retrieve' && citations.length > 0 && <button type="button" className={control} onClick={() => setArea('Inspection')}>
              Inspect cited sources
            </button>}
          </li>)}
        </ol>}
        {failure && <p>{failure}</p>}
        {saved?.clarification && <p>{saved.clarification.question} Use the clarification controls below.</p>}
        {!steps.length && !hasToolActivity && <p>No step results are recorded for this attempt.</p>}
        {hasToolActivity && <button className={control} type="button"
          onClick={() => focusResult('workflow-tools-' + (preview ?? result)?.id)}>
          {preview ? 'Open reported stream activity' : 'Open saved tool activity'}
        </button>}
        {preview && <p>Stream events show reported progress. The owned conversation confirms the final outcome.</p>}
        {partial && <p>Only these checkpoints were confirmed. Later steps may be unrecorded.</p>}
      </>}
      {area === 'Outcome' && <>
        <h3 className="break-words font-semibold">{savedRun?.title ?? 'Saved objective unavailable'}</h3>
        <details className="break-all">
          <summary className="cursor-pointer focus-visible:outline">Run identifiers</summary>
          <dl>
            <div><dt className="inline font-medium">Session </dt><dd className="inline">{sessionId}</dd></div>
            <div><dt className="inline font-medium">Turn </dt><dd className="inline">{current.turn}</dd></div>
            <div><dt className="inline font-medium">Attempt </dt><dd className="inline">{current.attempt}</dd></div>
          </dl>
        </details>
        {!!steps.length && <>
          <h4 className="font-semibold">Recorded checkpoints</h4>
          <ol aria-label="Recorded checkpoints" className="list-decimal pl-5">
            {steps.map(step => <li key={step}>{checkpoints[step]}</li>)}
          </ol>
        </>}
        {failure && <p>{failure}</p>}
        {saved?.clarification && <p>{saved.clarification.question} Use the clarification controls below.</p>}
        {!result && <p>No saved response is available to inspect for this attempt.</p>}
        <section aria-label="Evidence coverage" className="space-y-1 border-t border-slate-200 pt-2">
          <h4 className="font-semibold">Evidence coverage</h4>
          <p>{evidenceStatus}</p>
          {reply?.withheld && saved?.knowledge_scope_stale && <p>A selected source revision is stale or unavailable.</p>}
          {selectedSources?.length ? <>
            <p className="font-medium">Selected source revisions</p>
            <ul className="list-disc pl-5">
              {selectedSources.map(source => <li key={source.source_id} className="break-words">
                {source.label} · Revision {source.revision}
              </li>)}
            </ul>
          </> : saved?.knowledge_scope?.mode === 'all' ? <p>Source scope · All registered sources at execution</p> : null}
          {saved?.knowledge_scope && !saved.knowledge_scope_stale && (receipt
            ? <p>Saved source eligibility was verified at the last history check.</p>
            : <p>Current source eligibility is unconfirmed.</p>)}
          {receipt?.coverage?.length ? <ul aria-label="Evidence by question part" className="list-disc pl-5">
            {receipt.coverage.map((part, index) => <li key={index} className="break-words">
              <strong>{coverageLabels[part.state]}</strong> · {part.question}
            </li>)}
          </ul> : receipt?.state === 'grounded' && <p>Per-question coverage is unavailable.</p>}
        </section>
        <div className="flex flex-wrap gap-1">
          {result && <button type="button" className={control} onClick={() => focusResult('workflow-reply-' + result.id)}>
            Open saved response
          </button>}
          {citations.length > 0 && <button type="button" className={control} onClick={() => setArea('Inspection')}>
            Inspect cited passages
          </button>}
          {saved?.state === 'completed' && result && <button type="button" className={control} onClick={() => onReview(current)}>
            Check drafts for this turn
          </button>}
          {saved && onOpenInvestigations && <button type="button" className={control} onClick={onOpenInvestigations}>
            Open saved investigations
          </button>}
        </div>
      </>}
      {area === 'Inspection' && <>
        {reply?.withheld || reply?.localKnowledge?.state === 'unavailable' ?
          <p>Evidence or output was withheld. Check the registered source revisions before starting new work.</p> : null}
        {saved?.knowledge_scope_stale && <p>A selected source revision is unavailable.</p>}
        {result && <button className={control} type="button" onClick={() => focusResult('workflow-reply-' + result.id)}>Open saved response</button>}
        {result?.toolEvents?.length ? <button className={control} type="button"
          onClick={() => focusResult('workflow-tools-' + result.id)}>Inspect reported tool results</button> : null}
        {citations.length > 0 ? <ul aria-label="Registered source citations" className="space-y-1">
          {citations.map(citation => <li key={citation.passage_id}>
            <button className={control} type="button" onClick={() => focusResult('evidence-' + result?.id + '-' + citation.number, true)}>
              Inspect citation {citation.number} · {citation.label} · Revision {citation.revision}
            </button>
          </li>)}
        </ul> : <p>No inspectable source citations are available for this attempt.</p>}
        {!result && <p>No saved response is available to inspect. Check conversation history for the outcome.</p>}
      </>}
      {area === 'Review' && <>
        {saved?.state === 'completed' && result ? <button type="button" className={control} onClick={() => onReview(current)}>
          Check drafts for this turn
        </button> : <p>Review is available for a turn with a confirmed saved response.</p>}
        <p>Draft approval applies to an exact revision. Saved investigation reports have their own review checklist.</p>
      </>}
    </div>
  </section>;
}
