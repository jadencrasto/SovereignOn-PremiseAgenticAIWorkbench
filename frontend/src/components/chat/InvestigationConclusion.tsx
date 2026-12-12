import type { ReactNode } from 'react';
import { evidenceKey, position, type Selection } from './InvestigationEvidence';

export const conclusionCategories = ['Confirmed observations', 'Supported findings', 'Unresolved hypotheses',
  'Contradictions and inconsistencies', 'Missing information and limitations'] as const;
const reviewStates = ['Unreviewed', 'Accepted for this investigation', 'Rejected', 'Needs clarification'] as const;
export const actionStatuses = ['Proposed', 'Accepted for investigation', 'In progress', 'Completed', 'Deferred', 'Cancelled'] as const;
const priorities = ['Low', 'Normal', 'High'] as const;
const actionReviews = ['Unreviewed', 'Reviewed for investigation', 'Needs clarification'] as const;
const origins = ['User-reported', 'Registered-source-supported'] as const;
const MAX_RECORDS = 30;
const MAX_LINKS = 4;

type Review = typeof reviewStates[number];
export type HistoricalAttribution = {
  reference: Selection['reference'];
  citation: Pick<Selection['citation'], 'label' | 'passage_id' | 'line' | 'line_end' | 'start' | 'end' | 'document_locator'>;
};
type Attribution = { historicalAttribution?: HistoricalAttribution[] };

export function historicalAttribution(items: Selection[]): HistoricalAttribution[] {
  return items.map(({ reference, citation: { label, passage_id, line, line_end, start, end, document_locator } }) =>
    ({ reference, citation: { label, passage_id, line, line_end, start, end, document_locator } }));
}
export type EntryInput = Attribution & {
  category: typeof conclusionCategories[number]; description: string; context: string; origin: typeof origins[number];
  resolution: string; evidence: Selection[]; aiAssisted?: boolean;
};
export type Entry = EntryInput & { id: number; revision: number; review: Review; reviewNote: string };
export type Action = Attribution & {
  id: number; description: string; rationale: string; entryId: number | null; entryRevision: number | null;
  priority: typeof priorities[number]; role: string; due: string; status: typeof actionStatuses[number];
  notes: string; review: typeof actionReviews[number]; aiAssisted?: boolean;
};
export type Plan = { entries: Entry[]; actions: Action[] };
export type PlanEditor =
  | { kind: 'entry'; id?: number; input: EntryInput }
  | { kind: 'review'; id: number; review: Review; note: string; acknowledged: boolean }
  | { kind: 'action'; input: Action }
  | { kind: 'remove'; target: 'entry' | 'action'; id: number };

type EvidenceView = {
  unavailable: (entry: Entry) => boolean;
  renderEvidence: (item: Selection) => ReactNode;
};

const blankEntry: EntryInput = { category: 'Confirmed observations', description: '', context: '', origin: 'User-reported',
  resolution: '', evidence: [] };
const blankAction: Action = { id: 0, description: '', rationale: '', entryId: null, entryRevision: null, priority: 'Normal',
  role: '', due: '', status: 'Proposed', notes: '', review: 'Unreviewed' };
const keyOf = (item: Selection) => evidenceKey(item.reference);
const displayReview = (entry: Entry, unavailable: boolean) =>
  unavailable && entry.review === 'Accepted for this investigation' ? 'Unreviewed' : entry.review;

export function conclusionSummary(plan: Plan, unavailable: EvidenceView['unavailable']) {
  const reviews = plan.entries.map(entry => displayReview(entry, unavailable(entry)));
  return {
    accepted: reviews.filter(review => review === 'Accepted for this investigation').length,
    rejected: reviews.filter(review => review === 'Rejected').length,
    pending: reviews.filter(review => review === 'Unreviewed' || review === 'Needs clarification').length,
    attention: plan.entries.filter(unavailable).length,
    actionCounts: actionStatuses.map(status => [status, plan.actions.filter(action => action.status === status).length] as const),
  };
}

function relationship(action: Action, entries: Entry[], unavailable: EvidenceView['unavailable']) {
  if (action.entryId === null) return '';
  const entry = entries.find(item => item.id === action.entryId);
  const label = `Conclusion ${action.entryId}`;
  if (!entry) return `${label} removed · Review this relationship`;
  if (entry.review === 'Rejected') return `${label} rejected · Review this relationship`;
  if (entry.revision !== action.entryRevision) return `${label} changed · Review this relationship`;
  if (unavailable(entry) || entry.review === 'Needs clarification' ||
      (entry.category === 'Contradictions and inconsistencies' && !entry.resolution.trim())) {
    return `${label} unresolved · Review this relationship`;
  }
  return label;
}

function needsCurrentEvidence(input: EntryInput) {
  return input.category === 'Supported findings' ||
    (input.category === 'Confirmed observations' && input.origin === 'Registered-source-supported');
}

function reviewAllowed(editor: Extract<PlanEditor, { kind: 'review' }>, entry: Entry, unavailable: boolean) {
  if (editor.review === 'Needs clarification') return Boolean(editor.note.trim());
  if (editor.review !== 'Accepted for this investigation') return true;
  return editor.acknowledged && !unavailable && (!needsCurrentEvidence(entry) || entry.evidence.length > 0) &&
    (entry.category !== 'Contradictions and inconsistencies' || Boolean(entry.resolution.trim()));
}

export function applyPlanEdit(plan: Plan, editor: PlanEditor, nextId: number, choices: Selection[],
  unavailable: EvidenceView['unavailable']): Plan {
  if (editor.kind === 'remove') return editor.target === 'entry'
    ? { ...plan, entries: plan.entries.filter(entry => entry.id !== editor.id) }
    : { ...plan, actions: plan.actions.filter(action => action.id !== editor.id) };
  if (editor.kind === 'entry') {
    const previous = plan.entries.find(entry => entry.id === editor.id);
    if ((editor.id !== undefined && !previous) || (!previous && plan.entries.length >= MAX_RECORDS)) return plan;
    const { input } = editor;
    const original = new Map(previous?.evidence.map(item => [keyOf(item), item]));
    const eligible = new Map(choices.map(item => [keyOf(item), item]));
    const keys = input.evidence.map(keyOf);
    const attribution = previous?.historicalAttribution ?? input.historicalAttribution;
    if ((attribution?.length && needsCurrentEvidence(input) && !keys.length) || !input.description.trim() || input.description.length > 2000 || input.context.length > 2000 || input.resolution.length > 2000 ||
        !conclusionCategories.includes(input.category) || !origins.includes(input.origin) ||
        keys.length > MAX_LINKS || new Set(keys).size !== keys.length || keys.some(key => !original.has(key) && !eligible.has(key))) return plan;
    const evidence = keys.map(key => (original.get(key) ?? eligible.get(key))!);
    const entry: Entry = { ...input, evidence, id: previous?.id ?? nextId, revision: (previous?.revision ?? 0) + 1,
      review: 'Unreviewed', reviewNote: '', aiAssisted: previous?.aiAssisted ?? input.aiAssisted, historicalAttribution: attribution };
    return { ...plan, entries: previous ? plan.entries.map(item => item.id === entry.id ? entry : item) : [...plan.entries, entry] };
  }
  if (editor.kind === 'review') {
    const entry = plan.entries.find(item => item.id === editor.id);
    if (!entry || !reviewStates.includes(editor.review) || editor.note.length > 1000 ||
        !reviewAllowed(editor, entry, unavailable(entry))) return plan;
    if (entry.review === editor.review && entry.reviewNote === editor.note) return plan;
    return { ...plan, entries: plan.entries.map(item => item.id === editor.id
      ? { ...item, review: editor.review, reviewNote: editor.note } : item) };
  }
  const { input } = editor;
  const previous = plan.actions.find(item => item.id === input.id);
  const linked = plan.entries.find(entry => entry.id === input.entryId);
  if ((input.id && !previous) || (!previous && plan.actions.length >= MAX_RECORDS) ||
      !input.description.trim() || !input.role.trim() || (!input.rationale.trim() && input.entryId === null) ||
      (input.entryId !== null && !linked && input.entryId !== previous?.entryId) ||
      [input.description, input.rationale, input.notes].some(value => value.length > 2000) ||
      input.role.length > 120 || (input.due && !/^\d{4}-\d{2}-\d{2}$/.test(input.due)) ||
      !priorities.includes(input.priority) || !actionStatuses.includes(input.status) || !actionReviews.includes(input.review)) return plan;
  const action = { ...input, historicalAttribution: previous?.historicalAttribution ?? input.historicalAttribution, id: input.id || nextId, entryRevision: previous?.entryId === input.entryId && input.entryRevision !== null
    ? input.entryRevision : linked?.revision ?? input.entryRevision };
  return { ...plan, actions: previous ? plan.actions.map(item => item.id === action.id ? action : item) : [...plan.actions, action] };
}

function TextField({ label, value, onChange, maxLength = 2000 }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number;
}) {
  return <label className="grid gap-1">{label}<textarea className="rounded border p-1" maxLength={maxLength}
    value={value} onChange={event => onChange(event.target.value)} /></label>;
}

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly T[]; onChange: (value: T) => void;
}) {
  return <label className="grid gap-1">{label}<select className="rounded border p-1" value={value}
    onChange={event => onChange(event.target.value as T)}>{options.map(option => <option key={option}>{option}</option>)}</select></label>;
}

function HistoricalSources({ items }: { items?: HistoricalAttribution[] }) {
  if (!items?.length) return null;
  return <div className="space-y-1">
    <p className="font-medium">Historical attribution · Reference identity only</p>
    {items.map(({ reference, citation }) => <p key={evidenceKey(reference)} className="break-all">
      {citation.label} · revision {reference.revision} · {position(citation)} · source {reference.source_id} · passage {citation.passage_id}
      {' '}· index {reference.passage} · source digest {reference.digest} · excerpt digest {reference.excerpt_digest}
    </p>)}
  </div>;
}

export function ConclusionRecords({ plan, unavailable, renderEvidence, onEdit }: EvidenceView & {
  plan: Plan; onEdit?: (editor: PlanEditor) => void;
}) {
  return <>
    <p className="text-sm">Investigator-authored records for this investigation. Acceptance grants no operational authority. Evidence links record relevance only.</p>
    {!plan.entries.length && <p>No conclusion entries recorded.</p>}
    {conclusionCategories.map(category => {
      const entries = plan.entries.filter(entry => entry.category === category);
      return entries.length > 0 && <section key={category} className="space-y-2">
        <h4 className="font-semibold">{category}</h4>
        {entries.map(entry => {
          const needsEvidence = unavailable(entry);
          return <article key={entry.id} className="space-y-1 break-words rounded border p-2">
            <p className="font-medium">Conclusion {entry.id} · {displayReview(entry, needsEvidence)}</p>
            {category === 'Confirmed observations' && <p>{entry.origin} observation · Investigator record</p>}
            {category === 'Unresolved hypotheses' && <p>Unverified hypothesis</p>}
            {entry.aiAssisted && <p>Adapted from AI assistance</p>}
            <HistoricalSources items={entry.historicalAttribution} />
            <p className="whitespace-pre-wrap">{entry.description}</p>
            {entry.context && <p className="whitespace-pre-wrap">Context and limitations · {entry.context}</p>}
            {category === 'Contradictions and inconsistencies' && <p className="whitespace-pre-wrap">
              {entry.resolution.trim() ? `Investigator explanation · ${entry.resolution}` : 'Discrepancy unresolved'}
            </p>}
            {entry.reviewNote && <p className="whitespace-pre-wrap">Review note · {entry.reviewNote}</p>}
            {!entry.evidence.length && <p>No registered-source evidence associated.</p>}
            {needsEvidence && <p role="status">Evidence needs attention. Revalidate in Evidence or correct the association.</p>}
            {entry.evidence.map(item => <div key={keyOf(item)}>{renderEvidence(item)}</div>)}
            {onEdit && <div className="flex flex-wrap gap-3">
              <button type="button" className="underline" onClick={() => onEdit({ kind: 'entry', id: entry.id, input: {
                category: entry.category, description: entry.description, context: entry.context, origin: entry.origin,
                resolution: entry.resolution, evidence: entry.evidence,
              } })}>Edit conclusion {entry.id}</button>
              <button type="button" className="underline" onClick={() => onEdit({ kind: 'review', id: entry.id,
                review: displayReview(entry, needsEvidence), note: entry.reviewNote, acknowledged: false })}>Review conclusion {entry.id}</button>
              <button type="button" className="underline" onClick={() => onEdit({ kind: 'remove', target: 'entry', id: entry.id })}>Remove conclusion {entry.id}</button>
            </div>}
          </article>;
        })}
      </section>;
    })}
    <section className="space-y-2">
      <h4 className="font-semibold">Follow-up investigative actions</h4>
      <p className="text-sm">These entries record investigative intent and progress. Due dates are informational.</p>
      {!plan.actions.length && <p>No investigative actions recorded.</p>}
      {plan.actions.map(action => <article key={action.id} className="space-y-1 break-words rounded border p-2">
        <p className="font-medium">Action {action.id} · {action.status === 'Completed' ? 'Investigator marked completed' : action.status} · {action.priority} priority</p>
        {action.aiAssisted && <p>Adapted from AI assistance</p>}
        <HistoricalSources items={action.historicalAttribution} />
        <p className="whitespace-pre-wrap">{action.description}</p>
        <p className="whitespace-pre-wrap">Responsible role · {action.role}{action.due && ` · Due ${action.due}`}</p>
        <p>Action review · {action.review}</p>
        {action.entryId !== null && <p>{relationship(action, plan.entries, unavailable)}</p>}
        {action.rationale && <p className="whitespace-pre-wrap">Rationale · {action.rationale}</p>}
        {action.notes && <p className="whitespace-pre-wrap">Investigator notes · {action.notes}</p>}
        {onEdit && <div className="flex flex-wrap gap-3">
          <button type="button" className="underline" onClick={() => onEdit({ kind: 'action', input: action })}>Edit action {action.id}</button>
          <button type="button" className="underline" onClick={() => onEdit({ kind: 'remove', target: 'action', id: action.id })}>Remove action {action.id}</button>
        </div>}
      </article>)}
    </section>
  </>;
}

export function ConclusionWorkspace({ plan, editor, choices, unavailable, renderEvidence, onEdit, onSave, adopting }: EvidenceView & {
  plan: Plan; editor?: PlanEditor; choices: Selection[]; adopting?: boolean; onEdit: (editor?: PlanEditor) => void; onSave: () => void;
}) {
  const reviewed = editor?.kind === 'review' ? plan.entries.find(entry => entry.id === editor.id) : undefined;
  const canSave = editor && applyPlanEdit(plan, editor, 0, choices, unavailable) !== plan;
  const updateEntry = (change: Partial<EntryInput>) => {
    if (editor?.kind === 'entry') onEdit({ ...editor, input: { ...editor.input, ...change } });
  };
  const updateAction = (change: Partial<Action>) => {
    if (editor?.kind === 'action') onEdit({ ...editor, input: { ...editor.input, ...change } });
  };
  const saveLabel = editor?.kind === 'remove' ? 'Confirm removal' : editor?.kind === 'review' ? 'Save conclusion review' :
    editor?.kind === 'action' ? (adopting ? 'Confirm and create investigative action' : 'Save investigative action') :
      (adopting ? 'Confirm and create conclusion' : 'Save conclusion');
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-3">
      <button type="button" className="underline" disabled={plan.entries.length >= MAX_RECORDS || !!editor}
        onClick={() => onEdit({ kind: 'entry', input: blankEntry })}>Add conclusion</button>
      <button type="button" className="underline" disabled={plan.actions.length >= MAX_RECORDS || !!editor}
        onClick={() => onEdit({ kind: 'action', input: blankAction })}>Add investigative action</button>
    </div>
    {(plan.entries.length >= MAX_RECORDS || plan.actions.length >= MAX_RECORDS) &&
      <p>Up to {MAX_RECORDS} conclusions and {MAX_RECORDS} actions can be recorded per investigation.</p>}
    {editor && <fieldset className="grid gap-2 rounded border p-2">
      <legend className="font-semibold">{editor.kind === 'action' ? 'Investigative action' : editor.kind === 'review' ? 'Conclusion review' :
        editor.kind === 'remove' ? 'Confirm removal of ' + editor.target : 'Investigator conclusion'}</legend>
      {adopting && <p>Review and adapt this draft before confirming creation. The new record requires its own investigator review.</p>}
      {(editor.kind === 'entry' || editor.kind === 'action') && <HistoricalSources items={editor.input.historicalAttribution} />}
      {editor.kind === 'entry' && <>
        <Choice label="Conclusion category" value={editor.input.category} options={conclusionCategories}
          onChange={category => updateEntry({ category })} />
        {editor.input.category === 'Confirmed observations' && <Choice label="Observation origin" value={editor.input.origin} options={origins}
          onChange={origin => updateEntry({ origin })} />}
        <TextField label="Conclusion description (required)" value={editor.input.description} onChange={description => updateEntry({ description })} />
        <TextField label="Context, uncertainty or information needed" value={editor.input.context} onChange={context => updateEntry({ context })} />
        {editor.input.category === 'Contradictions and inconsistencies' && <TextField label="Explanation of discrepancy (if resolved)"
          value={editor.input.resolution} onChange={resolution => updateEntry({ resolution })} />}
        {editor.input.historicalAttribution?.length && needsCurrentEvidence(editor.input) && !editor.input.evidence.length
          ? <p role="status">Select current evidence to support this conclusion category.</p> : null}
        <fieldset className="grid gap-1">
          <legend>Evidence associations (up to {MAX_LINKS})</legend>
          {!choices.length && <p>Verify collected passages in Evidence to add links here.</p>}
          {[...new Map([...editor.input.evidence, ...choices].map(item => [keyOf(item), item])).values()].map(item => {
            const checked = editor.input.evidence.some(link => keyOf(link) === keyOf(item));
            const eligible = choices.some(choice => keyOf(choice) === keyOf(item));
            return <label key={keyOf(item)} className="break-words"><input type="checkbox" checked={checked}
              disabled={!checked && (!eligible || editor.input.evidence.length >= MAX_LINKS)} onChange={event => {
                updateEntry({ evidence: event.target.checked && eligible
                  ? [...editor.input.evidence, item] : editor.input.evidence.filter(link => keyOf(link) !== keyOf(item)) });
              }} /> Link {item.citation.label} · revision {item.reference.revision} · {position(item.citation)}
              {!eligible && ' · unavailable or unconfirmed'}</label>;
          })}
        </fieldset>
      </>}
      {editor.kind === 'review' && reviewed && <>
        <Choice label="Conclusion review state" value={editor.review} options={reviewStates} onChange={review => onEdit({ ...editor, review, acknowledged: false })} />
        <TextField label="Review note (required for clarification)" value={editor.note} maxLength={1000} onChange={note => onEdit({ ...editor, note })} />
        {editor.review === 'Accepted for this investigation' && <>
          <label><input type="checkbox" checked={editor.acknowledged && !unavailable(reviewed)} disabled={unavailable(reviewed)} onChange={event => onEdit({ ...editor, acknowledged: event.target.checked })} />
            {' '}I reviewed the entry, its limitations and the status of its evidence.</label>
          {!reviewAllowed({ ...editor, acknowledged: true }, reviewed, unavailable(reviewed)) &&
            <p role="status">Acceptance requires current linked evidence, evidence for evidence-supported conclusions, and an explanation for a discrepancy.</p>}
        </>}
      </>}
      {editor.kind === 'action' && <>
        <TextField label="Action description (required)" value={editor.input.description} onChange={description => updateAction({ description })} />
        <TextField label="Rationale (required without a linked conclusion)" value={editor.input.rationale} onChange={rationale => updateAction({ rationale })} />
        <label className="grid gap-1">Related conclusion<select className="rounded border p-1" value={editor.input.entryId ?? ''}
          onChange={event => updateAction({ entryId: event.target.value ? Number(event.target.value) : null, entryRevision: null })}>
          <option value="">None</option>
          {editor.input.entryId !== null && !plan.entries.some(entry => entry.id === editor.input.entryId) &&
            <option value={editor.input.entryId}>Conclusion {editor.input.entryId} (removed)</option>}
          {plan.entries.map(entry => <option value={entry.id} key={entry.id}>Conclusion {entry.id} · {entry.description.slice(0, 90)}</option>)}
        </select></label>
        {editor.input.entryId !== null && plan.entries.some(entry => entry.id === editor.input.entryId &&
          entry.revision !== editor.input.entryRevision) && <button type="button" className="justify-self-start underline"
          onClick={() => updateAction({ entryRevision: null })}>Use current version of linked conclusion</button>}
        <Choice label="Action priority" value={editor.input.priority} options={priorities} onChange={priority => updateAction({ priority })} />
        <label className="grid gap-1">Responsible role (required)<input className="rounded border p-1" maxLength={120} value={editor.input.role}
          onChange={event => updateAction({ role: event.target.value })} /></label>
        <label className="grid gap-1">Due date (optional)<input className="rounded border p-1" type="date" value={editor.input.due}
          onChange={event => updateAction({ due: event.target.value })} /></label>
        {!adopting && <><Choice label="Action status" value={editor.input.status} options={actionStatuses} onChange={status => updateAction({ status })} />
        <Choice label="Independent action review" value={editor.input.review} options={actionReviews} onChange={review => updateAction({ review })} /></>}
        <TextField label="Action notes" value={editor.input.notes} onChange={notes => updateAction({ notes })} />
      </>}
      {editor.kind === 'remove' && editor.target === 'entry' && <p>Linked actions will be kept and flagged for review.</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="underline" disabled={!canSave} onClick={onSave}>{saveLabel}</button>
        <button type="button" className="underline" onClick={() => onEdit()}>Cancel conclusion or action edit</button>
      </div>
    </fieldset>}
    <ConclusionRecords plan={plan} unavailable={unavailable} renderEvidence={renderEvidence} onEdit={editor ? undefined : onEdit} />
  </div>;
}
