import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { evidenceKey, matchesPassage, type Hit, type Selection } from './InvestigationEvidence';

export type AnalysisEntry = { id: number; topic: string; category: string; question: string; interpretation: string;
  outcome: string; passages: Selection[] };

const types = ['possible_value_difference', 'possible_procedure_difference', 'possible_revision_difference',
  'possible_scope_difference', 'possible_unit_difference', 'insufficient_context', 'no_clear_inconsistency'];
type Finding = { finding_key: string; entry_id: number; finding_type: string; summary: string; statement_a: string;
  statement_b: string; evidence_keys: string[]; evidence: Hit[]; possible_difference: string;
  context_needed: string; uncertainty: string; suggested_questions: string[] };
type AnalysisState = { key: string; kind: 'pending' } | { key: string; kind: 'ready'; findings: Finding[] } |
  { key: string; kind: 'failed'; message: string } | { kind: 'invalidated' | 'cancelled' };
const reviewOptions = ['Unreviewed', 'Accepted as investigation lead', 'Rejected', 'Needs clarification'];

function validatedFindings(reply: { model: string; findings: Finding[] }, model: string, entries: AnalysisEntry[]) {
  if (reply?.model !== model || !Array.isArray(reply.findings) || reply.findings.length > 6) throw new Error('Invalid analysis response');
  const seen = new Set<string>();
  for (const finding of reply.findings) {
    const entry = entries.find(item => item.id === finding.entry_id);
    if (!entry || !/^F[1-6]$/.test(finding.finding_key) || seen.has(finding.finding_key) || !types.includes(finding.finding_type) ||
        !Array.isArray(finding.evidence) || finding.evidence.length !== 2 ||
        new Set(finding.evidence.map(item => item.reference.source_id)).size !== 2 ||
        finding.evidence.some(hit => !entry.passages.some(item => matchesPassage(hit, item))) ||
        finding.statement_a !== finding.evidence[0].citation.excerpt || finding.statement_b !== finding.evidence[1].citation.excerpt ||
        !Array.isArray(finding.evidence_keys) || finding.evidence_keys.length !== 2 || new Set(finding.evidence_keys).size !== 2 ||
        finding.evidence_keys.some(key => !/^E(?:[1-9]|1[0-2])$/.test(key)) ||
        ![finding.summary, finding.possible_difference, finding.context_needed, finding.uncertainty].every(value => typeof value === 'string') ||
        !Array.isArray(finding.suggested_questions) || finding.suggested_questions.some(question => typeof question !== 'string')) {
      throw new Error('Invalid finding evidence');
    }
    seen.add(finding.finding_key);
  }
  return reply.findings;
}

export function useConsistencyAnalysis({ entries, model, scope, sourceCount, editing, isCurrent, onEvidenceChanged }: {
  entries: AnalysisEntry[]; model?: string; scope: string; sourceCount: number; editing: boolean;
  isCurrent: (item: Selection) => boolean; onEvidenceChanged: (keys: string[]) => void;
}) {
  const [chosenIds, setChosenIds] = useState<number[]>([]);
  const [state, setState] = useState<AnalysisState>();
  const [reviews, setReviews] = useState<Record<string, { status: string; note: string }>>({});
  const request = useRef<AbortController | null>(null);
  const chosen = entries.filter(entry => chosenIds.includes(entry.id));
  const eligible = (entry: AnalysisEntry) => new Set(entry.passages.map(item => item.reference.source_id)).size >= 2 &&
    entry.passages.every(isCurrent);
  const key = JSON.stringify([scope, model, editing, chosen.map(entry => [{ ...entry, passages: entry.passages.map(item => item.reference) }, eligible(entry)])]);
  const latestKey = useRef(key);
  latestKey.current = key;
  useEffect(() => {
    setState(previous => previous && 'key' in previous && previous.key !== key ? { kind: 'invalidated' } : previous);
    setReviews({});
    return () => { request.current?.abort(); request.current = null; };
  }, [key]);

  const unavailable = editing ? 'Save or cancel the entry edit before running analysis.'
    : !model ? 'Choose an available local text model in Chat.' : sourceCount < 2
    ? 'Select two different current source documents.' : !chosen.length ? 'Select at least one eligible comparison entry.'
      : chosen.length > 3 || chosen.reduce((total, entry) => total + entry.passages.length, 0) > 12
        ? 'Select up to three entries and twelve passage references total.'
        : chosen.some(entry => !eligible(entry)) ? 'Each chosen entry needs current passages from at least two different documents.' : undefined;

  const analyze = async () => {
    if (unavailable || !model || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ key, kind: 'pending' });
    setReviews({});
    const isLatest = () => !controller.signal.aborted && latestKey.current === key;
    try {
      const reply = await apiRequest<{ model: string; findings: Finding[] }>('/api/chat/local-knowledge/consistency/analyze', {
        method: 'POST', signal: controller.signal, cache: 'no-store', body: JSON.stringify({ model, entries: chosen.map(entry => ({
          entry_id: entry.id, topic: entry.topic, category: entry.category, question: entry.question,
          interpretation: entry.interpretation, references: entry.passages.map(item => item.reference),
        })) }),
      });
      if (isLatest()) setState({ key, kind: 'ready', findings: validatedFindings(reply, model, chosen) });
    } catch (error) {
      if (!isLatest()) return;
      const status = error instanceof ApiError ? error.status : undefined;
      const code = error instanceof ApiError ? error.code : undefined;
      if (status === 409 && code !== 'CONSISTENCY_BUSY') {
        onEvidenceChanged(chosen.flatMap(entry => entry.passages.map(item => evidenceKey(item.reference))));
        setState({ kind: 'invalidated' });
        return;
      }
      const message = code === 'CONSISTENCY_BUSY' ? 'A local comparison analysis is already running.'
        : code === 'OLLAMA_UNAVAILABLE' ? 'The local Ollama service is unavailable.'
          : code === 'MODEL_UNAVAILABLE' ? 'The selected local text model is unavailable or not ready.'
            : status === 504 ? 'Local comparison analysis timed out.'
              : status === 413 || status === 422 ? 'The comparison request exceeds a limit or contains invalid inputs. Shorten the context or choose fewer or shorter passages.'
                : status === 401 || status === 403 ? 'The current session cannot analyze this evidence.'
                  : code === 'MODEL_INCOMPLETE' || code === 'CONSISTENCY_INVALID' || !(error instanceof ApiError)
                    ? 'The local response could not be verified. No candidate findings were shown.' : 'Local comparison analysis failed.';
      setState({ key, kind: 'failed', message });
    } finally {
      if (request.current === controller) request.current = null;
    }
  };

  const visible: AnalysisState | undefined = state && 'key' in state && state.key !== key ? { kind: 'invalidated' } : state;
  return { visible, chosenIds, unavailable, eligible, analyze, reviews,
    choose: (id: number, checked: boolean) => setChosenIds(previous => checked ? [...new Set([...previous, id])] : previous.filter(value => value !== id)),
    cancel: () => { request.current?.abort(); request.current = null; setState({ kind: 'cancelled' }); setReviews({}); },
    review: (id: string, update: Partial<{ status: string; note: string }>) => setReviews(previous => ({ ...previous,
      [id]: { ...(previous[id] ?? { status: 'Unreviewed', note: '' }), ...update },
    })),
  };
}

export function ConsistencyAnalysisPanel({ entries, model, analysis, passage }: {
  entries: AnalysisEntry[]; model?: string; analysis: ReturnType<typeof useConsistencyAnalysis>;
  passage: (item: Selection) => ReactNode;
}) {
  const state = analysis.visible;
  return <section aria-label="Local AI comparison analysis" className="space-y-2 border-t pt-2">
    <h4 className="font-semibold">Local AI comparison analysis</h4>
    <p>{model ? `Selected local text model · ${model}` : 'Local text model unavailable or unselected.'}</p>
    <p>Candidate findings are investigation leads. Review does not establish a contradiction or grant operational authority.</p>
    {entries.map(entry => <label className="block" key={entry.id}>
      <input type="checkbox" checked={analysis.chosenIds.includes(entry.id)}
        disabled={!analysis.chosenIds.includes(entry.id) && !analysis.eligible(entry)}
        onChange={event => analysis.choose(entry.id, event.target.checked)} /> Analyze entry {entry.topic}
      {!analysis.eligible(entry) && ' · requires current passages from two different documents'}
    </label>)}
    {analysis.unavailable && <p>{analysis.unavailable}</p>}
    <div className="flex flex-wrap gap-3">
      <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
        disabled={Boolean(analysis.unavailable) || state?.kind === 'pending'} onClick={() => void analysis.analyze()}>
        Analyze comparison with local AI
      </button>
      {state?.kind === 'pending' && <button type="button" className="underline" onClick={analysis.cancel}>Cancel comparison analysis</button>}
    </div>
    {state?.kind === 'pending' && <p role="status">Checking evidence and generating candidate findings…</p>}
    {state?.kind === 'cancelled' && <p role="status">Comparison analysis cancelled.</p>}
    {state?.kind === 'invalidated' && <p role="status">Comparison context or evidence changed. Check the selected evidence and run a new analysis.</p>}
    {state?.kind === 'failed' && <p role="alert">{state.message}</p>}
    {state?.kind === 'ready' && (state.findings.length ? <div className="space-y-2">
      <p>{state.findings.length} AI candidate findings</p>
      {state.findings.map(finding => {
        const note = analysis.reviews[finding.finding_key];
        const topic = entries.find(entry => entry.id === finding.entry_id)?.topic;
        return <details key={finding.finding_key} className="space-y-2 rounded border p-2">
          <summary className="cursor-pointer font-medium">{finding.summary} · {topic} · {note?.status && note.status !== 'Unreviewed'
            ? note.status : 'Unreviewed AI suggestion'}</summary>
          <p>{finding.possible_difference}</p><p>{finding.context_needed}</p><p>{finding.uncertainty}</p>
          <ul className="list-disc pl-4">{finding.suggested_questions.map((question, i) => <li key={i}>{question}</li>)}</ul>
          <div className="grid gap-2 md:grid-cols-2">{finding.evidence.map(item => <div className="min-w-0" key={evidenceKey(item.reference)}>
            {passage(item)}
          </div>)}</div>
          <label className="grid">AI suggestion review<select value={note?.status ?? 'Unreviewed'}
            onChange={event => analysis.review(finding.finding_key, { status: event.target.value })}>
            {reviewOptions.map(option => <option key={option}>{option}</option>)}
          </select></label>
          <label className="grid">Investigator finding note<textarea className="rounded border p-1" maxLength={1000} value={note?.note ?? ''}
            onChange={event => analysis.review(finding.finding_key, { note: event.target.value })} /></label>
        </details>;
      })}
    </div> : <p role="status">Analysis completed with no candidate findings. The selected evidence may still need human review.</p>)}
  </section>;
}
