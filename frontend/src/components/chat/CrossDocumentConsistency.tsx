import { useEffect, useRef, useState } from 'react';
import type { ComparisonSource } from './DocumentComparison';
import { MAX_ATTACHED, Passage, evidenceKey, matchesPassage, position, revalidateEvidence, searchEvidence, sourceKey,
  type EvidenceVerification, type Hit, type Selection } from './InvestigationEvidence';
import type { EventReviewStatus as ReviewStatus } from './MaintenanceTimeline';
import { ConsistencyAnalysisPanel, useConsistencyAnalysis, type AnalysisEntry } from './ConsistencyAnalysis';

const detailFields = ['Comparison title', 'Equipment identifier', 'Equipment type', 'Area or system', 'Comparison objective', 'Workspace notes'] as const;
const categories = ['Equipment identification', 'Specification', 'Operating parameter', 'Maintenance interval', 'Inspection requirement',
  'Procedure or sequence', 'Safety-related statement', 'Document revision difference', 'Other'];
const outcomes = ['Not assessed', 'Difference observed', 'Potential inconsistency', 'No difference identified', 'Insufficient evidence', 'Needs clarification'];
type Entry = AnalysisEntry;
type Review = { status: ReviewStatus; checks: Record<string, boolean> };
type Collected = { hit: Hit; note: string };
const emptyReview: Review = { status: 'Unreviewed', checks: {} };
const emptyEntry: Entry = { id: 0, topic: '', category: 'Other', question: '', interpretation: '', outcome: '', passages: [] };
const passageKey = (item: Selection) => evidenceKey(item.reference);
const documentLabel = (source: ComparisonSource) => `${source.label} · revision ${source.revision}`;

export type ComparisonProgress = { documents: number; revisions: number; passages: number; entries: number };

export function CrossDocumentConsistency({ sources, checking, model, onProgress }: {
  sources?: ComparisonSource[]; checking: boolean; model?: string; onProgress?: (progress: ComparisonProgress) => void;
}) {
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<Partial<Record<typeof detailFields[number], string>>>({});
  const [selected, setSelected] = useState<ComparisonSource[]>([]);
  const [sourceChoice, setSourceChoice] = useState('');
  const [searchSource, setSearchSource] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Hit[]>();
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const searchRequest = useRef<AbortController | null>(null);
  const checkRequest = useRef<AbortController | null>(null);
  const [collected, setCollected] = useState<Collected[]>([]);
  const [proof, setProof] = useState<EvidenceVerification>({});
  const [pending, setPending] = useState<string[]>([]);
  const [checkError, setCheckError] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState<Entry>();
  const [reviews, setReviews] = useState<Record<number, Review>>({});
  const nextId = useRef(1);
  const ready = Boolean(sources && !checking);
  const inventory = new Set(ready ? sources?.map(sourceKey) : []);
  const selectedKeys = new Set(selected.map(sourceKey));
  const eligible = new Set([...selectedKeys].filter(key => inventory.has(key)));
  const collectedKeys = new Set(collected.map(item => passageKey(item.hit)));
  const sourceScope = JSON.stringify([ready, [...selectedKeys].map(key => [key, eligible.has(key)])]);
  const selectedDocuments = new Set(selected.map(source => source.source_id)).size;

  useEffect(() => {
    onProgress?.({ documents: selectedDocuments, revisions: selected.length, passages: collected.length, entries: entries.length });
  }, [onProgress, selectedDocuments, selected.length, collected.length, entries.length]);

  const clearReviews = (ids: number[]) => setReviews(previous => {
    if (!ids.some(id => previous[id])) return previous;
    const next = { ...previous };
    for (const id of ids) delete next[id];
    return next;
  });
  const invalidate = (affected: (item: Selection) => boolean) =>
    clearReviews(entries.filter(entry => entry.passages.some(affected)).map(entry => entry.id));

  useEffect(() => {
    setResults(undefined);
    setSearching(false);
    setSearchError(false);
    setPending([]);
    setCheckError(false);
    const allowed = new Set(collected.filter(({ hit }) => eligible.has(sourceKey(hit.reference))).map(({ hit }) => passageKey(hit)));
    setProof(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => allowed.has(key))));
    invalidate(item => !eligible.has(sourceKey(item.reference)) || !collectedKeys.has(passageKey(item)));
    return () => {
      searchRequest.current?.abort();
      checkRequest.current?.abort();
      searchRequest.current = null;
      checkRequest.current = null;
    };
  }, [sourceScope]);

  const resetSearch = () => {
    searchRequest.current?.abort();
    searchRequest.current = null;
    setResults(undefined);
    setSearching(false);
    setSearchError(false);
  };

  const search = async () => {
    const chosen = selected.find(source => sourceKey(source) === searchSource);
    if (!chosen || !eligible.has(searchSource) || !query.trim() || searchRequest.current || checkRequest.current) return;
    const controller = new AbortController();
    searchRequest.current = controller;
    setSearching(true);
    setResults(undefined);
    setSearchError(false);
    try {
      const { source_id, revision, digest } = chosen;
      const hits = await searchEvidence(query.trim(), { source_id, revision, digest }, controller.signal);
      if (hits.some(hit => sourceKey(hit.reference) !== searchSource || !matchesPassage(hit, hit))) throw new Error('Unexpected search identity');
      if (!controller.signal.aborted) setResults([...new Map(hits.map(hit => [passageKey(hit), hit])).values()]);
    } catch {
      if (!controller.signal.aborted) setSearchError(true);
    } finally {
      if (searchRequest.current === controller) {
        searchRequest.current = null;
        setSearching(false);
      }
    }
  };

  const recheck = async () => {
    const targets = collected.map(item => item.hit).filter(hit => eligible.has(sourceKey(hit.reference)));
    if (!targets.length || checkRequest.current) return;
    const keys = targets.map(passageKey);
    const controller = new AbortController();
    checkRequest.current = controller;
    resetSearch();
    setPending(keys);
    setCheckError(false);
    try {
      const result = await revalidateEvidence(targets, controller.signal);
      if (controller.signal.aborted) return;
      setProof(previous => ({ ...previous, ...result }));
      invalidate(item => keys.includes(passageKey(item)) && !result[passageKey(item)]);
    } catch {
      if (controller.signal.aborted) return;
      setCheckError(true);
      setProof(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !keys.includes(key))));
      invalidate(item => keys.includes(passageKey(item)));
    } finally {
      if (checkRequest.current === controller) {
        checkRequest.current = null;
        setPending([]);
      }
    }
  };

  const attach = (hit: Hit) => {
    if (!eligible.has(sourceKey(hit.reference)) || !results?.includes(hit) || collectedKeys.has(passageKey(hit)) || collected.length >= MAX_ATTACHED) return;
    setCollected(previous => previous.length >= MAX_ATTACHED || previous.some(item => passageKey(item.hit) === passageKey(hit))
      ? previous : [...previous, { hit, note: '' }]);
    setProof(previous => ({ ...previous, [passageKey(hit)]: hit }));
  };

  const detach = (key: string) => {
    checkRequest.current?.abort();
    checkRequest.current = null;
    setProof(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== key)));
    invalidate(item => passageKey(item) === key);
    setPending([]);
    setCollected(previous => previous.filter(item => passageKey(item.hit) !== key));
    resetSearch();
  };

  const evidenceStatus = (item: Selection) => {
    const key = passageKey(item);
    const source = sourceKey(item.reference);
    if (!selectedKeys.has(source) || !collectedKeys.has(key) || (ready && !inventory.has(source))) return 'Stale or unavailable';
    if (!ready || pending.includes(key)) return 'Unconfirmed';
    const match = proof[key];
    if (match === null) return 'Stale or unavailable';
    return match && matchesPassage(match, item) ? 'Current' : 'Unconfirmed';
  };

  const analysis = useConsistencyAnalysis({ entries, model, editing: Boolean(draft),
    scope: JSON.stringify([sourceScope, details, collected.map(({ hit, note }) => [hit.reference, note])]),
    sourceCount: new Set(selected.filter(source => eligible.has(sourceKey(source))).map(source => source.source_id)).size,
    isCurrent: item => evidenceStatus(item) === 'Current',
    onEvidenceChanged: keys => {
      setProof(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !keys.includes(key))));
      invalidate(item => keys.includes(passageKey(item)));
      resetSearch();
    },
  });

  const passage = (item: Selection) => {
    const { reference, citation } = item;
    const state = evidenceStatus(item);
    const verified = state === 'Current' ? proof[passageKey(item)] : undefined;
    return <div className="space-y-1 break-words rounded border p-2">
      <p className="font-medium">{citation.label} · revision {reference.revision} · {position(citation)} · {state}</p>
      <p className="break-all">Source ID {reference.source_id} · Passage {citation.passage_id} · Index {reference.passage}</p>
      <p className="break-all">Source digest {reference.digest} · Excerpt digest {reference.excerpt_digest}</p>
      {verified ? <Passage hit={verified} showIdentity={false} /> : <p>Original reference retained. Excerpt withheld.</p>}
    </div>;
  };

  const saveEntry = () => {
    if (!draft?.topic.trim()) return;
    if (draft.id) {
      clearReviews([draft.id]);
      setEntries(previous => previous.map(entry => entry.id === draft.id ? draft : entry));
    } else {
      const entry = { ...draft, id: nextId.current++ };
      setEntries(previous => [...previous, entry]);
    }
    setDraft(undefined);
  };

  const reviewStatus = (entry: Entry) => {
    const status = reviews[entry.id]?.status ?? 'Unreviewed';
    return status === 'Reviewed' && entry.passages.some(item => evidenceStatus(item) !== 'Current') ? 'Unreviewed' : status;
  };
  const updateReview = (id: number, value: Review) => setReviews(previous => ({ ...previous, [id]: value }));
  const alreadySelected = (source: ComparisonSource) => selected.some(item => item.source_id === source.source_id && item.revision === source.revision);
  const inventoryChoice = ready ? sources?.find(source => sourceKey(source) === sourceChoice && !alreadySelected(source)) : undefined;
  const visibleResults = eligible.has(searchSource) ? results : undefined;
  const currentCount = collected.filter(({ hit }) => evidenceStatus(hit) === 'Current').length;
  const staleCount = collected.filter(({ hit }) => evidenceStatus(hit) === 'Stale or unavailable').length;

  if (!open) return <button type="button" className="rounded border px-2 py-1" onClick={() => setOpen(true)}>Open Cross-Document Comparison</button>;
  return <section aria-label="Cross-Document Comparison" className="space-y-3 border-t pt-2">
    <h3 className="text-base font-semibold">Cross-Document Comparison</h3>
    <p>Differences can reflect scope, equipment variants or operating conditions. Conclusions and outcomes are recorded by the investigator.</p>
    <fieldset className="grid gap-2 sm:grid-cols-2"><legend className="font-medium">Comparison details</legend>
      {detailFields.map(label => <label key={label} className="grid gap-1">{label}
        <textarea rows={label === 'Comparison objective' || label === 'Workspace notes' ? 2 : 1} className="min-w-0 rounded border p-1"
          maxLength={label === 'Comparison objective' || label === 'Workspace notes' ? 1500 : 240}
          value={details[label] ?? ''} onChange={event => setDetails({ ...details, [label]: event.target.value })} />
      </label>)}
    </fieldset>
    <section className="space-y-2 border-t pt-2"><h4 className="font-semibold">Selected documents</h4>
      <p>Only registered revisions are available. A replacement revision must be selected explicitly.</p>
      {!ready && <p role="status">{checking ? 'Checking source inventory…' : 'Source inventory unavailable.'}</p>}
      {eligible.size < 2 && <p>Select at least two distinct current documents or registered revisions for cross-document comparison.</p>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid">Registered source<select className="max-w-full rounded border p-1" value={inventoryChoice ? sourceChoice : ''}
          disabled={!ready} onChange={event => setSourceChoice(event.target.value)}>
          <option value="">Choose a registered revision</option>
          {ready && sources?.filter(source => !alreadySelected(source)).map(source =>
            <option key={sourceKey(source)} value={sourceKey(source)}>{documentLabel(source)} · {source.source_id}</option>)}
        </select></label>
        <button type="button" disabled={!inventoryChoice} className="rounded border px-2 py-1 disabled:opacity-50" onClick={() => {
          if (inventoryChoice) setSelected(previous => previous.some(source => source.source_id === inventoryChoice.source_id &&
            source.revision === inventoryChoice.revision) ? previous : [...previous, inventoryChoice]);
          setSourceChoice('');
        }}>Select source revision</button>
      </div>
      <ul className="space-y-1">{selected.map(source => <li key={sourceKey(source)} className="break-all rounded border p-2">
        <p>{documentLabel(source)} · {source.source_id} · {source.passages} registered passages{source.document && ` · ${source.document.format.toUpperCase()} · extraction ${source.document.status}`}</p>
        {selected.some(other => other.source_id === source.source_id && other.revision !== source.revision) && <p>Same source ID, different revision.</p>}
        {!eligible.has(sourceKey(source)) && <p>{ready ? 'Selected revision unavailable.' : 'Selected revision unconfirmed.'}</p>}
        <button type="button" className="underline" aria-label={`Remove source ${documentLabel(source)}`}
          onClick={() => setSelected(previous => previous.filter(item => sourceKey(item) !== sourceKey(source)))}>Remove source</button>
      </li>)}</ul>
    </section>
    <section className="space-y-2 border-t pt-2"><h4 className="font-semibold">Comparison evidence</h4>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid">Passage search source<select className="rounded border p-1" value={eligible.has(searchSource) ? searchSource : ''}
          onChange={event => { resetSearch(); setSearchSource(event.target.value); }}>
          <option value="">Choose a selected revision</option>{selected.filter(source => eligible.has(sourceKey(source))).map(source =>
            <option key={sourceKey(source)} value={sourceKey(source)}>{documentLabel(source)}</option>)}
        </select></label>
        <label className="grid">Passage search terms<input className="rounded border p-1" maxLength={600} value={query}
          onChange={event => { resetSearch(); setQuery(event.target.value); }} /></label>
        <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
          disabled={!eligible.has(searchSource) || !query.trim() || searching || pending.length > 0} onClick={() => void search()}>Search selected document</button>
      </div>
      {searching && <p role="status">Searching selected revision…</p>}
      {searchError && <p role="alert">Search could not confirm matches. Check the selected revision and retry.</p>}
      {visibleResults?.length === 0 && <p>No matching passages in the selected revision.</p>}
      {visibleResults?.map(hit => <details key={passageKey(hit)} className="rounded border p-2">
        <summary className="cursor-pointer">Inspect {hit.citation.label} · revision {hit.reference.revision} · {position(hit.citation)}</summary>
        {collectedKeys.has(passageKey(hit)) ? passage(hit) : <Passage hit={hit} />}
        <button type="button" className="underline disabled:opacity-50" disabled={collectedKeys.has(passageKey(hit)) || collected.length >= MAX_ATTACHED}
          onClick={() => attach(hit)}>{collectedKeys.has(passageKey(hit)) ? 'Passage collected' : 'Attach passage'}</button>
      </details>)}
      {collected.length >= MAX_ATTACHED && <p>Maximum of {MAX_ATTACHED} collected passages reached.</p>}
      <p>Current excerpts were verified at the last check.</p>
      {collected.length > 0 && <button type="button" className="underline disabled:opacity-50"
        disabled={Boolean(pending.length) || !collected.some(({ hit }) => eligible.has(sourceKey(hit.reference)))}
        onClick={() => void recheck()}>Revalidate comparison evidence</button>}
      {pending.length > 0 && <p role="status">Checking exact passage references…</p>}
      {checkError && <p role="alert">Evidence verification failed. Unconfirmed excerpts are withheld.</p>}
      {collected.map(({ hit, note }) => <div className="space-y-1" key={passageKey(hit)}>
        {passage(hit)}
        <label className="grid">Passage relevance note<textarea className="rounded border p-1" rows={1} maxLength={1000} value={note}
          onChange={event => {
            const value = event.target.value;
            setCollected(previous => previous.map(item => passageKey(item.hit) === passageKey(hit) ? { ...item, note: value } : item));
            invalidate(item => passageKey(item) === passageKey(hit));
          }} /></label>
        <button type="button" className="underline" onClick={() => detach(passageKey(hit))}>Detach passage</button>
      </div>)}
    </section>
    <section className="space-y-2 border-t pt-2"><h4 className="font-semibold">Comparison entries</h4>
      {entries.map(entry => {
        const review = reviews[entry.id] ?? emptyReview;
        const supported = entry.passages.every(item => evidenceStatus(item) === 'Current');
        const checks = ['Topic is correctly described', 'Differences and scope considered',
          ...(entry.passages.length ? ['Documents and revisions inspected', 'Excerpts and locators checked'] : []),
          ...(entry.interpretation.trim() ? ['Interpretation avoids unsupported authority or causation'] : [])];
        const sourceGroups = [...new Set(entry.passages.map(item => sourceKey(item.reference)))];
        return <article className="space-y-2 rounded border p-2" key={entry.id}>
          <h5 className="font-semibold break-words">{entry.topic}</h5>
          <p>{entry.category} · Investigator outcome {entry.outcome || 'not selected'} · Review {reviewStatus(entry)}</p>
          {entry.question.trim() && <p className="whitespace-pre-wrap break-words">Comparison question · {entry.question}</p>}
          {entry.interpretation.trim() && <p className="whitespace-pre-wrap break-words">Investigator interpretation · {entry.interpretation}</p>}
          {!entry.passages.length && <p>Investigator commentary without source evidence.</p>}
          <div className="grid gap-2 md:grid-cols-2">{sourceGroups.map(key => <div className="min-w-0 space-y-2" key={key}>
            {entry.passages.filter(item => sourceKey(item.reference) === key).map(item => {
              const note = collected.find(row => passageKey(row.hit) === passageKey(item))?.note;
              return <div key={passageKey(item)}>{passage(item)}
                {note?.trim() && <p className="whitespace-pre-wrap break-words">Investigator relevance note · {note}</p>}
              </div>;
            })}
          </div>)}</div>
          <details><summary className="cursor-pointer">Review comparison entry</summary>
            <p>Review records human inspection only and grants no operational authority.</p>
            {!supported && <p>Revalidate or replace unavailable evidence before marking this entry Reviewed.</p>}
            {checks.map(label => <label key={label} className="block"><input type="checkbox" checked={Boolean(review.checks[label])}
              onChange={event => updateReview(entry.id, { status: review.status === 'Reviewed' ? 'Unreviewed' : review.status,
                checks: { ...review.checks, [label]: event.target.checked } })} /> {label}</label>)}
            <div className="flex flex-wrap gap-3">
              <button type="button" className="underline disabled:opacity-50" disabled={!supported || !checks.every(label => review.checks[label]) || review.status === 'Reviewed'}
                onClick={() => { if (supported && checks.every(label => review.checks[label])) updateReview(entry.id, { ...review, status: 'Reviewed' }); }}>Mark reviewed</button>
              <button type="button" className="underline" onClick={() => updateReview(entry.id, { ...review, status: 'Needs clarification' })}>Flag for clarification</button>
              <button type="button" className="underline" onClick={() => clearReviews([entry.id])}>Clear review</button>
            </div>
          </details>
          <div className="flex gap-3">
            <button type="button" className="underline" aria-label={`Edit entry ${entry.topic}`} onClick={() => setDraft(entry)}>Edit entry</button>
            <button type="button" className="underline" aria-label={`Remove entry ${entry.topic}`} onClick={() => {
              setEntries(previous => previous.filter(item => item.id !== entry.id));
              clearReviews([entry.id]);
              if (draft?.id === entry.id) setDraft(undefined);
            }}>Remove entry</button>
          </div>
        </article>;
      })}
      {draft ? <fieldset className="space-y-2 rounded border p-2"><legend>{draft.id ? 'Edit comparison entry' : 'New comparison entry'}</legend>
        <label className="grid">Comparison topic<input className="rounded border p-1" maxLength={240} value={draft.topic}
          onChange={event => setDraft({ ...draft, topic: event.target.value })} /></label>
        <label className="grid">Entry category<select value={draft.category} onChange={event => setDraft({ ...draft, category: event.target.value })}>
          {categories.map(category => <option key={category}>{category}</option>)}
        </select></label>
        <label className="grid">Entry outcome<select value={draft.outcome} onChange={event => setDraft({ ...draft, outcome: event.target.value })}>
          <option value="">Choose an outcome</option>{outcomes.map(outcome => <option key={outcome}>{outcome}</option>)}
        </select></label>
        <label className="grid">Entry comparison question<textarea className="rounded border p-1" rows={2} maxLength={1500} value={draft.question}
          onChange={event => setDraft({ ...draft, question: event.target.value })} /></label>
        <label className="grid">Entry interpretation<textarea className="rounded border p-1" rows={2} maxLength={1500} value={draft.interpretation}
          onChange={event => setDraft({ ...draft, interpretation: event.target.value })} /></label>
        <fieldset><legend>Supporting passages</legend>
          {[...new Map([...draft.passages, ...collected.map(({ hit }) => hit)].map(item => [passageKey(item), item])).values()].map(item => {
            const checked = draft.passages.some(linked => passageKey(linked) === passageKey(item));
            return <label className="block" key={passageKey(item)}><input type="checkbox" checked={checked}
              disabled={!checked && evidenceStatus(item) !== 'Current'} onChange={event => setDraft({ ...draft, passages: event.target.checked
                ? [...draft.passages, item] : draft.passages.filter(linked => passageKey(linked) !== passageKey(item)) })} />
              {' '}{item.citation.label} · revision {item.reference.revision} · {position(item.citation)} · {evidenceStatus(item)}</label>;
          })}
        </fieldset>
        <div className="flex gap-3"><button type="button" className="underline disabled:opacity-50" disabled={!draft.topic.trim()} onClick={saveEntry}>Save comparison entry</button>
          <button type="button" className="underline" onClick={() => setDraft(undefined)}>Cancel entry edit</button></div>
      </fieldset> : <button type="button" className="rounded border px-2 py-1" onClick={() => setDraft(emptyEntry)}>Add comparison entry</button>}
    </section>
    <ConsistencyAnalysisPanel entries={entries} model={model} analysis={analysis} passage={passage} />
    <section className="space-y-1 border-t pt-2" aria-label="Comparison summary"><h4 className="font-semibold">Comparison summary</h4>
      <p>{selected.length} selected revisions · {collected.length} passages · {currentCount} current · {staleCount} stale or unavailable · {collected.length - currentCount - staleCount} unconfirmed</p>
      <p>{entries.length} entries · {entries.filter(entry => reviewStatus(entry) === 'Reviewed').length} reviewed · {entries.filter(entry => reviewStatus(entry) === 'Unreviewed').length} unreviewed · {entries.filter(entry => reviewStatus(entry) === 'Needs clarification').length} flagged for clarification</p>
      <ul aria-label="Investigator outcomes">{outcomes.map(outcome => <li key={outcome}>{outcome} · {entries.filter(entry => entry.outcome === outcome).length}</li>)}</ul>
    </section>
  </section>;
}
