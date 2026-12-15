import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import type { ComparisonSource } from './DocumentComparison';
import { MAX_ATTACHED, Passage, evidenceKey, matchesPassage, position, revalidateEvidence, searchEvidence, sourceKey,
  type Hit, type Selection } from './InvestigationEvidence';

const dimensions = ['Historical reference only', 'Equipment identifier', 'Equipment type', 'Area or location',
  'Shared reported symptoms', 'Investigation topic', 'Documented conditions or findings', 'Important differences',
  'Insufficient information'] as const;
type Dimension = typeof dimensions[number];
type HistoricalReference = {
  passage: Selection; dimension: Dimension; rationale: string; reviewed: boolean; proof?: Hit | null;
};
type SearchResult = { hits: Hit[]; scope: string };
type RequestKind = 'search' | 'associate' | 'verify';
type Inventory = { ready: boolean; keys: Set<string> };
const keyOf = (item: Selection) => evidenceKey(item.reference);

function eligibleSources(sources: ComparisonSource[]) {
  return [...new Map(sources.filter(source => source.passages > 0).map(source => [sourceKey(source), source])).values()];
}

function referenceStatus(item: HistoricalReference, inventory: Inventory) {
  if ((inventory.ready && !inventory.keys.has(sourceKey(item.passage.reference))) || item.proof === null) return 'Stale or unavailable';
  return inventory.ready && item.proof ? 'Verified at last historical check' : 'Unconfirmed';
}

export function useHistoricalInvestigations(sources: ComparisonSource[] | undefined, checking: boolean, created: boolean) {
  const [reports, setReports] = useState<ComparisonSource[]>([]);
  const [candidate, setCandidate] = useState('');
  const [selection, setSelection] = useState('');
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<SearchResult>();
  const [references, setReferences] = useState<HistoricalReference[]>([]);
  const [draft, setDraft] = useState<{ hit: Hit; dimension: Dimension; rationale: string }>();
  const [rationaleEdit, setRationaleEdit] = useState<{ key: string; text: string }>();
  const [pending, setPending] = useState<RequestKind>();
  const [notice, setNotice] = useState('');
  const [unavailableSources, setUnavailableSources] = useState<string[]>([]);
  const request = useRef<AbortController | null>(null);

  const eligible = eligibleSources(sources ?? []);
  const inventory = { ready: Boolean(sources && !checking), keys: new Set(eligible.map(sourceKey)) };
  const inventoryKey = JSON.stringify([inventory.ready, [...inventory.keys].sort()]);
  const chosen = reports.find(report => sourceKey(report) === selection);
  const canSearch = inventory.ready && inventory.keys.has(selection);
  const sourceUnavailable = unavailableSources.includes(selection) || (inventory.ready && !canSearch);
  const currentSource = canSearch && !sourceUnavailable;
  const currentCandidate = inventory.ready ? eligible.find(source => sourceKey(source) === candidate) : undefined;
  const scope = JSON.stringify([inventoryKey, selection, query]);
  const latest = useRef(scope);
  latest.current = scope;
  const readyHits = currentSource && result?.scope === scope ? result.hits : undefined;

  useEffect(() => {
    setResult(undefined);
    setDraft(undefined);
    setPending(undefined);
    setNotice('');
    setReferences(previous => previous.map(item => {
      if (!inventory.ready) return { ...item, reviewed: false, proof: item.proof === null ? null : undefined };
      if (!inventory.keys.has(sourceKey(item.passage.reference))) return { ...item, reviewed: false, proof: null };
      return item;
    }));
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [inventoryKey]);

  const cancel = (message = '') => {
    request.current?.abort();
    request.current = null;
    setPending(undefined);
    setNotice(message);
  };
  const clearDiscovery = () => {
    cancel();
    setResult(undefined);
    setDraft(undefined);
  };
  const choose = (key: string) => {
    if (!reports.some(report => sourceKey(report) === key)) return;
    clearDiscovery();
    setSelection(key);
  };
  const designate = () => {
    if (!currentCandidate || reports.length >= MAX_ATTACHED || reports.some(report => sourceKey(report) === candidate)) return;
    clearDiscovery();
    setReports(previous => previous.length >= MAX_ATTACHED || previous.some(report => sourceKey(report) === candidate)
      ? previous : [...previous, currentCandidate]);
    setSelection(candidate);
    setCandidate('');
  };
  const editQuery = (text: string) => {
    clearDiscovery();
    setQuery(text.slice(0, 600));
  };

  const perform = async (kind: RequestKind, operation: (signal: AbortSignal, isCurrent: () => boolean) => Promise<void>,
    fail: (error: unknown) => void) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const isCurrent = () => request.current === controller && !controller.signal.aborted && latest.current === scope;
    setPending(kind);
    setNotice('');
    try {
      await operation(controller.signal, isCurrent);
    } catch (error) {
      if (isCurrent()) fail(error);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(undefined);
      }
    }
  };

  const search = () => {
    if (!chosen || !canSearch || !query.trim() || request.current) return;
    setResult(undefined);
    setDraft(undefined);
    const { source_id, revision, digest } = chosen;
    void perform('search', async (signal, isCurrent) => {
      const hits = await searchEvidence(query.trim(), { source_id, revision, digest }, signal);
      if (!isCurrent()) return;
      if (hits.some(hit => sourceKey(hit.reference) !== selection || !matchesPassage(hit, hit)) ||
          new Set(hits.map(keyOf)).size !== hits.length) throw new Error('Unexpected historical search identity');
      setUnavailableSources(previous => previous.filter(key => key !== selection));
      setResult({ scope, hits });
    }, error => {
      if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
        setUnavailableSources(previous => previous.includes(selection) ? previous : [...previous, selection]);
        setReferences(previous => previous.map(item => sourceKey(item.passage.reference) === selection
          ? { ...item, reviewed: false, proof: null } : item));
        setNotice('This exact report revision is unavailable. Refresh Local Knowledge or designate another revision explicitly.');
      } else {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          setReferences(previous => previous.map(item => sourceKey(item.passage.reference) === selection
            ? { ...item, reviewed: false, proof: item.proof === null ? null : undefined } : item));
        }
        setNotice('Historical report search could not be confirmed. Check the source inventory or try again.');
      }
    });
  };
  const startAssociation = (hit: Hit) => {
    if (!created || !readyHits?.includes(hit) || references.length >= MAX_ATTACHED ||
        references.some(item => keyOf(item.passage) === keyOf(hit)) || request.current) return;
    setDraft({ hit, dimension: dimensions[0], rationale: '' });
  };
  const associate = () => {
    if (!created || !draft?.rationale.trim() || draft.rationale.length > 1000 || !readyHits?.includes(draft.hit) ||
        references.length >= MAX_ATTACHED || references.some(item => keyOf(item.passage) === keyOf(draft.hit))) return;
    const { hit, dimension, rationale } = draft;
    void perform('associate', async (signal, isCurrent) => {
      const checked = (await revalidateEvidence([hit], signal))[keyOf(hit)];
      if (!isCurrent()) return;
      if (!checked) {
        setResult(previous => previous && { ...previous, hits: previous.hits.filter(item => keyOf(item) !== keyOf(hit)) });
        setDraft(undefined);
        setNotice('The exact historical passage is unavailable. No historical reference was added.');
        return;
      }
      setReferences(previous => [...previous, { passage: hit, dimension, rationale, reviewed: false, proof: checked }]);
      setDraft(undefined);
    }, () => {
      setResult(previous => previous && { ...previous, hits: previous.hits.filter(item => keyOf(item) !== keyOf(hit)) });
      setDraft(undefined);
      setNotice('The historical passage is unconfirmed. Search again and reselect it before adding a reference.');
    });
  };
  const targets = inventory.ready ? references.filter(item => inventory.keys.has(sourceKey(item.passage.reference))) : [];
  const revalidate = () => {
    if (!targets.length || request.current) return;
    const keys = new Set(targets.map(item => keyOf(item.passage)));
    // Pending proof is unconfirmed. An explicit fresh review is required after checking.
    setReferences(previous => previous.map(item => keys.has(keyOf(item.passage))
      ? { ...item, proof: item.proof === null ? null : undefined, reviewed: false } : item));
    setResult(previous => previous?.hits.some(item => keys.has(keyOf(item))) ? undefined : previous);
    setDraft(previous => previous && !keys.has(keyOf(previous.hit)) ? previous : undefined);
    void perform('verify', async (signal, isCurrent) => {
      const checked = await revalidateEvidence(targets.map(item => item.passage), signal);
      if (!isCurrent()) return;
      setReferences(previous => previous.map(item => keys.has(keyOf(item.passage))
        ? { ...item, proof: checked[keyOf(item.passage)] } : item));
      const unusable = new Set(Object.entries(checked).filter(([, proof]) => !proof).map(([key]) => key));
      if (unusable.size) {
        setResult(previous => previous && { ...previous, hits: previous.hits.filter(item => !unusable.has(keyOf(item))) });
        setDraft(previous => previous && !unusable.has(keyOf(previous.hit)) ? previous : undefined);
        setNotice('Some exact historical references are unavailable. Review their original references below.');
      }
    }, () => setNotice('Historical verification failed. Unconfirmed excerpts are withheld.'));
  };
  const updateRationale = (key: string, rationale: string) => {
    if (!rationale.trim() || rationale.length > 1000) return;
    setReferences(previous => previous.map(item => keyOf(item.passage) === key && item.rationale !== rationale
      ? { ...item, rationale, reviewed: false } : item));
  };
  const revoke = (items: Selection[]) => {
    const keys = new Set(items.map(keyOf));
    cancel();
    setResult(undefined);
    setDraft(undefined);
    setReferences(previous => previous.map(item => keys.has(keyOf(item.passage))
      ? { ...item, reviewed: false, proof: item.proof === null ? null : undefined } : item));
  };
  const verifiedReferences = references.filter(item => referenceStatus(item, inventory) === 'Verified at last historical check')
    .map(item => item.passage);
  const referenceScope = JSON.stringify(references.map(item =>
    [keyOf(item.passage), item.dimension, item.rationale, item.reviewed, referenceStatus(item, inventory)]));
  const review = (key: string, reviewed: boolean) => setReferences(previous => previous.map(item => keyOf(item.passage) === key &&
    referenceStatus(item, inventory) === 'Verified at last historical check' ? { ...item, reviewed } : item));
  const remove = (key: string) => setReferences(previous => previous.filter(item => keyOf(item.passage) !== key));

  return {
    eligible, inventory, candidate, setCandidate, currentCandidate, reports, chosen, currentSource, sourceUnavailable, canSearch, choose, designate, selection,
    query, editQuery, search, readyHits, notice, pending, draft, setDraft, startAssociation, associate,
    references, targets, revalidate, review, remove, cancel, updateRationale, revoke, verifiedReferences, referenceScope, rationaleEdit, setRationaleEdit,
  };
}

const profileFields = [
  ['Equipment identifier', /^(equipment (?:id|identifier|tag))\s*:\s*\S/i],
  ['Equipment type', /^equipment type\s*:\s*\S/i],
  ['Area or location', /^(area|location|plant area)\s*:\s*\S/i],
  ['Reported problem and symptoms', /^(reported problem|reported symptoms|symptoms)\s*:\s*\S/i],
  ['Documented observations and findings', /^(observations?|findings?)\s*:\s*\S/i],
  ['Unresolved hypotheses', /^(unresolved hypotheses?|hypotheses?)\s*:\s*\S/i],
  ['Missing information and limitations', /^(missing information|limitations?)\s*:\s*\S/i],
  ['Follow-up and recorded status', /^(follow-up actions?|action status|recorded outcome)\s*:\s*\S/i],
] as const;

function ReportProfile({ source, hits, current, unavailable }: {
  source: ComparisonSource; hits?: Hit[]; current: boolean; unavailable: boolean;
}) {
  return <section aria-label="Historical report profile" className="space-y-2 rounded border p-2">
    <h4 className="break-words font-semibold">Historical report · {source.label}</h4>
    <p className="break-all">Source ID {source.source_id} · Revision {source.revision} · Digest {source.digest}</p>
    <p>{source.passages} indexed passages · {source.document?.format.toUpperCase() ?? 'Registered text'}</p>
    {!current && <p role="status">{unavailable ? 'This exact report revision is stale or unavailable.' : 'This report revision is unconfirmed.'}{' '}
      Retry this exact revision after refreshing Local Knowledge, or designate a replacement explicitly.</p>}
    {source.document?.status === 'partial' && <p>Extraction is partial. Search covers available indexed text.</p>}
    {current && <details>
      <summary className="cursor-pointer">Documented fields in matching passages</summary>
      <p>Only explicitly labelled lines in the current lexical results are shown. The document may contain additional information.</p>
      {!hits?.length ? <p>Search the selected revision to inspect documented fields.</p> :
        <dl className="space-y-2">{profileFields.map(([label, pattern]) => {
          const rows = hits.flatMap(hit => hit.citation.excerpt.split('\n')
            .filter(line => pattern.test(line.trimStart())).map(line => ({ line, hit })));
          return <div key={label} className="break-words">
            <dt className="font-medium">{label}</dt>
            {rows.length ? rows.map(({ line, hit }, index) => <dd key={`${keyOf(hit)}:${index}`} className="whitespace-pre-wrap">
              {line} · {position(hit.citation)}</dd>) : <dd>Not documented in matching passages</dd>}
          </div>;
        })}</dl>}
    </details>}
  </section>;
}

function PassageIdentity({ item }: { item: Selection }) {
  const { reference, citation } = item;
  return <div className="break-all text-sm">
    <p>Source ID {reference.source_id} · Revision {reference.revision} · Source digest {reference.digest}</p>
    <p>Passage {citation.passage_id} · Index {reference.passage} · Excerpt digest {reference.excerpt_digest}</p>
    <p>{position(citation)} · line {citation.line}{citation.line_end !== undefined ? `–${citation.line_end}` : ''}
      {citation.start !== undefined && citation.end !== undefined && ` · offsets ${citation.start}–${citation.end}`}</p>
  </div>;
}

export function HistoricalInvestigations({ library, created, equipment, symptoms, savedLink }: {
  library: ReturnType<typeof useHistoricalInvestigations>; created: boolean; equipment?: string; symptoms?: string;
  savedLink?: { busy: boolean; add: (hit: Hit, rationale: string) => Promise<boolean> };
}) {
  const { eligible, inventory, selection, candidate, currentCandidate, reports, chosen, readyHits, draft, pending, references } = library;
  return <div className="space-y-3">
    <p>Historical reports describe past observations and conditions. Compare applicability before using a passage as a reference.</p>
    <section className="space-y-2 rounded border p-2" aria-label="Registered report selection">
      <p>Designate an exact registered revision as a historical report for this investigation. Registered documents start unclassified.</p>
      <p>Designations stay in this workspace. Explicitly attaching a passage to a saved investigation records it as historical evidence.</p>
      {!inventory.ready && <p role="status">The Local Knowledge inventory is unavailable or being refreshed.</p>}
      {inventory.ready && !eligible.length && <p>No registered sources with indexed passages are available.</p>}
      <label className="grid gap-1">Registered revision to designate
        <select className="max-w-full rounded border p-1" value={currentCandidate ? candidate : ''} disabled={!inventory.ready}
          onChange={event => library.setCandidate(event.target.value)}>
          <option value="">Choose a registered source</option>
          {eligible.filter(source => !reports.some(report => sourceKey(report) === sourceKey(source))).map(source =>
            <option key={sourceKey(source)} value={sourceKey(source)}>{source.label} · revision {source.revision}</option>)}
        </select>
      </label>
      <button type="button" className="underline disabled:opacity-50" disabled={!currentCandidate || reports.length >= MAX_ATTACHED}
        onClick={library.designate}>Designate as historical report</button>
      {!reports.length && <p>No historical reports have been designated in this investigation.</p>}
      {reports.length >= MAX_ATTACHED && <p>The limit of {MAX_ATTACHED} designated revisions has been reached.</p>}
      {!!reports.length && <label className="grid gap-1">Historical report revision
        <select className="max-w-full rounded border p-1" value={selection} onChange={event => library.choose(event.target.value)}>
          {reports.map(report => <option key={sourceKey(report)} value={sourceKey(report)}>
            {report.label} · revision {report.revision}{!inventory.keys.has(sourceKey(report)) ? ' · unavailable' : ''}
          </option>)}
        </select>
      </label>}
    </section>
    {chosen && <>
      <ReportProfile source={chosen} current={library.currentSource} unavailable={library.sourceUnavailable} hits={readyHits} />
      <section className="space-y-2 rounded border p-2" aria-label="Historical lexical search">
        <p>Search exact words or identifiers for equipment, area, symptoms, topics or documented findings in this revision.</p>
        <label className="grid gap-1">Historical search terms<input className="rounded border p-1" maxLength={600}
          value={library.query} onChange={event => library.editQuery(event.target.value)} /></label>
        <div className="flex flex-wrap gap-3">
          {!!equipment?.trim() && <button type="button" className="underline" onClick={() => library.editQuery(equipment)}>Use reported equipment ID</button>}
          {!!symptoms?.trim() && <button type="button" className="underline" onClick={() => library.editQuery(symptoms)}>Use reported symptoms</button>}
          <button type="button" className="underline disabled:opacity-50" disabled={!library.canSearch || !library.query.trim() || Boolean(pending)}
            onClick={library.search}>Search historical report</button>
        </div>
        {readyHits?.length === 0 && !library.notice && <p>No matching passages in the selected report revision.</p>}
        {readyHits?.map(hit => <details key={keyOf(hit)} className="rounded border p-2">
          <summary className="cursor-pointer break-words">Inspect historical passage · {position(hit.citation)}</summary>
          <PassageIdentity item={hit} />
          <Passage hit={hit} showIdentity={false} />
          <button type="button" className="underline disabled:opacity-50" disabled={!created || Boolean(pending) ||
            references.length >= MAX_ATTACHED || references.some(item => keyOf(item.passage) === keyOf(hit))}
            onClick={() => library.startAssociation(hit)}>Link as historical reference</button>
        </details>)}
        {!created && <p>Create a Maintenance Investigation to link historical references.</p>}
      </section>
    </>}
    {draft && <fieldset className="grid gap-2 rounded border p-2">
      <legend>Historical relevance · {position(draft.hit.citation)}</legend>
      {!savedLink && <label className="grid gap-1">Relevance dimension<select className="rounded border p-1" value={draft.dimension} disabled={Boolean(pending)}
        onChange={event => library.setDraft({ ...draft, dimension: event.target.value as Dimension })}>
        {dimensions.map(dimension => <option key={dimension}>{dimension}</option>)}
      </select></label>}
      <label className="grid gap-1">Historical relevance rationale (required)<textarea className="rounded border p-1" maxLength={1000}
        value={draft.rationale} disabled={Boolean(pending || savedLink?.busy)} onChange={event => library.setDraft({ ...draft, rationale: event.target.value })} /></label>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="underline disabled:opacity-50" disabled={!draft.rationale.trim() || Boolean(pending || savedLink?.busy)}
          onClick={() => {
            if (!savedLink) library.associate();
            else void savedLink.add(draft.hit, draft.rationale).then(saved => { if (saved) library.setDraft(current => current === draft ? undefined : current); });
          }}>Verify and add historical reference</button>
        <button type="button" className="underline" onClick={() => { library.cancel(); library.setDraft(undefined); }}>Dismiss historical link</button>
      </div>
    </fieldset>}
    {pending && <p role="status">{pending === 'search' ? 'Searching the selected historical revision…' : 'Checking exact historical evidence…'}{' '}
      <button type="button" className="underline" onClick={() => library.cancel('Historical request cancelled.')}>Cancel historical request</button></p>}
    {library.notice && <p role="status">{library.notice}</p>}
    {!savedLink && <section aria-label="Historical references" className="space-y-2 border-t pt-2">
      <h4 className="font-semibold">Historical references</h4>
      <p>These links record investigator relevance. They stay separate from current evidence, conclusions and actions.</p>
      {!references.length && <p>No historical passages have been linked.</p>}
      {references.length >= MAX_ATTACHED && <p>The limit of {MAX_ATTACHED} historical passage links has been reached.</p>}
      {!!references.length && <button type="button" className="underline disabled:opacity-50" disabled={!library.targets.length || Boolean(pending)}
        onClick={library.revalidate}>Revalidate historical references</button>}
      {references.map(item => {
        const key = keyOf(item.passage);
        const status = referenceStatus(item, inventory);
        const verified = status === 'Verified at last historical check';
        return <article key={key} className="space-y-1 break-words rounded border p-2">
          <p className="font-medium">{item.passage.citation.label} · {status}</p>
          <PassageIdentity item={item.passage} />
          {verified && item.proof ? <Passage hit={item.proof} showIdentity={false} /> : <p>Original reference retained. Excerpt withheld.</p>}
          <p>Investigator relevance · {item.dimension}</p>
          <p className="whitespace-pre-wrap">{item.rationale}</p>
          <p>Relevance review · {verified && item.reviewed ? 'Reviewed' : 'Unreviewed'}</p>
          <button type="button" className="mr-3 underline disabled:opacity-50" disabled={!verified || Boolean(pending)}
            onClick={() => library.review(key, !item.reviewed)}>{verified && item.reviewed ? 'Clear relevance review' : 'Mark relevance reviewed'}</button>
          {library.rationaleEdit?.key === key ? <div className="space-y-1">
            <label className="grid">Revised historical rationale<textarea maxLength={1000} value={library.rationaleEdit.text}
              onChange={event => library.setRationaleEdit({ key, text: event.target.value })} /></label>
            <button type="button" className="mr-3 underline disabled:opacity-50" disabled={!library.rationaleEdit.text.trim()}
              onClick={() => {
                if (library.rationaleEdit?.key === key) library.updateRationale(key, library.rationaleEdit.text);
                library.setRationaleEdit(undefined);
              }}>Save historical rationale</button>
            <button type="button" className="underline" onClick={() => library.setRationaleEdit(undefined)}>Cancel rationale edit</button>
          </div> : <button type="button" className="mr-3 underline" onClick={() => library.setRationaleEdit({ key, text: item.rationale })}>
            Edit historical rationale
          </button>}
          <button type="button" className="underline disabled:opacity-50" disabled={Boolean(pending)}
            onClick={() => { library.setRationaleEdit(undefined); library.remove(key); }}>Remove historical reference</button>
        </article>;
      })}
    </section>}
  </div>;
}
