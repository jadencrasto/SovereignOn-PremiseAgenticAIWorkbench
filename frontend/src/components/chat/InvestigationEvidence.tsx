import { apiRequest } from '../../api/client';
import type { ComparisonSource } from './DocumentComparison';
import type { TimelineSelection } from './MaintenanceTimeline';
import type { CitationCue } from './EvidenceInspection';

export type SourceRef = Pick<ComparisonSource, 'source_id' | 'revision' | 'digest'>;
export type Selection = TimelineSelection;
export type PassageRef = Selection['reference'];
export type Hit = Selection & { extraction: ComparisonSource['document'] | null };
export type EvidenceVerification = Record<string, Hit | null>;

export const base = '/api/chat/local-knowledge/investigation';
export const MAX_ATTACHED = 12;
export const sourceKey = (source: SourceRef) => `${source.source_id}:${source.revision}:${source.digest}`;
export const passageIdentity = (ref: PassageRef) => `${ref.source_id}:${ref.revision}:${ref.passage}`;
export const evidenceKey = (ref: PassageRef) => `${sourceKey(ref)}:${ref.passage}:${ref.excerpt_digest}`;

export async function searchEvidence(query: string, source: SourceRef | undefined, signal: AbortSignal) {
  const reply = await apiRequest<{ items: Hit[] }>(base + '/search', {
    method: 'POST', body: JSON.stringify({ query, source }), signal, cache: 'no-store',
  });
  if (!Array.isArray(reply.items)) throw new Error('Unexpected search response');
  return reply.items;
}

function locatorKey(citation: CitationCue['citation']) {
  return JSON.stringify([citation.line, citation.line_end, citation.start, citation.end,
    Object.entries(citation.document_locator ?? {}).sort()]);
}

export function matchesCitedPassage(hit: Hit, cue: CitationCue) {
  const citation = cue.citation;
  return !cue.signal.aborted && !!citation.document_locator && !!hit.citation.document_locator &&
    sourceKey(hit.reference) === sourceKey(citation) && sourceKey(hit.citation) === sourceKey(citation) &&
    Number.isSafeInteger(hit.reference.passage) && hit.reference.passage >= 0 &&
    /^[a-f0-9]{64}$/.test(hit.reference.excerpt_digest) &&
    hit.citation.passage_id === citation.passage_id &&
    hit.citation.passage_id === `${hit.reference.source_id}_chunk_${hit.reference.passage}` &&
    locatorKey(hit.citation) === locatorKey(citation);
}

export function matchesPassage(hit: Hit, selection: Selection) {
  return evidenceKey(hit.reference) === evidenceKey(selection.reference) &&
    sourceKey(hit.citation) === sourceKey(selection.reference) &&
    hit.citation.passage_id === selection.citation.passage_id && hit.citation.excerpt === selection.citation.excerpt &&
    locatorKey(hit.citation) === locatorKey(selection.citation);
}

export async function revalidateEvidence(selected: Selection[], signal: AbortSignal): Promise<EvidenceVerification> {
  const references = selected.map(item => item.reference);
  const reply = await apiRequest<{ items: (Hit | null)[] }>(base + '/evidence', {
    method: 'POST', body: JSON.stringify({ references }), signal, cache: 'no-store',
  });
  if (!Array.isArray(reply.items) || reply.items.length !== references.length) throw new Error('Unexpected evidence response');
  return Object.fromEntries(references.map((ref, index) => {
    const key = evidenceKey(ref);
    const hit = reply.items[index];
    if (hit === null) return [key, null];
    if (!matchesPassage(hit, selected[index])) {
      throw new Error('Unexpected evidence identity');
    }
    return [key, hit];
  }));
}

export function position(citation: Pick<Hit['citation'], 'line' | 'document_locator'>) {
  const loc = citation.document_locator;
  if (!loc) return `line ${citation.line}`;
  if (loc.format === 'xlsx') return `${loc.sheet}!${loc.cell ?? loc.range}`;
  const row = loc.table ? `table ${loc.table}, row ${loc.row}` : '';
  if (loc.format === 'pdf') return `page ${loc.page}${row ? `, ${row}` : loc.block ? `, block ${loc.block}` : ''}`;
  return row || `paragraph ${loc.paragraph}`;
}

export function Passage({ hit, showIdentity = true }: { hit: Hit; showIdentity?: boolean }) {
  const { citation, extraction } = hit;
  return <>
    {showIdentity && <p className="break-all">Source ID {citation.source_id} · Passage {citation.passage_id}</p>}
    <blockquote className="my-1 whitespace-pre-wrap break-words border-l-2 border-slate-300 pl-2">{citation.excerpt}</blockquote>
    {extraction?.status === 'partial' && <div className="text-amber-800">
      <p>Extraction incomplete. This passage describes only available extracted text.</p>
      <ul>{extraction.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
    </div>}
  </>;
}
