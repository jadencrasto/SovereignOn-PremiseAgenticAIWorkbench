import type { ReactNode } from 'react';
import type { LocalKnowledgeResult } from '../../types';
import type { ComparisonSource } from './DocumentComparison';

export type TimelineSelection = {
  reference: Pick<ComparisonSource, 'source_id' | 'revision' | 'digest'> & { passage: number; excerpt_digest: string };
  citation: LocalKnowledgeResult['citations'][number];
};

const categories = ['Observation', 'Measurement', 'Maintenance event', 'Other'] as const;
export type MaintenanceEvent = {
  id: number;
  description: string;
  category: typeof categories[number];
  time: string;
  approximate: boolean;
  measurement: string;
  unit: string;
  context: string;
  annotation: string;
  conflicting: boolean;
  orderingUncertain: boolean;
  evidence?: TimelineSelection;
};

export type EventReviewStatus = 'Unreviewed' | 'Reviewed' | 'Needs clarification';
type EventCheck = 'description' | 'time' | 'measurement' | 'evidence' | 'conflict';
export type EventReview = { status: EventReviewStatus; checks: Partial<Record<EventCheck, boolean>> };
export type TimelineEvidenceStatus = 'Verified at last check' | 'Stale or unavailable' | 'Unconfirmed';

const emptyReview: EventReview = { status: 'Unreviewed', checks: {} };

export function applicableEventChecks(event: MaintenanceEvent): [EventCheck, string][] {
  const checks: [EventCheck, string][] = [
    ['description', 'Event description reviewed'], ['time', 'Timestamp precision and uncertainty reviewed'],
  ];
  if (event.measurement.trim() || event.unit.trim()) checks.push(['measurement', 'Measurement and units reviewed']);
  if (event.evidence) checks.push(['evidence', 'Evidence association inspected']);
  if (event.conflicting || event.orderingUncertain) checks.push(['conflict', 'Conflicting or unresolved information acknowledged']);
  return checks;
}

export function EventReviewControls({ event, review = emptyReview, evidenceCurrent, onReview }: {
  event: MaintenanceEvent; review?: EventReview; evidenceCurrent: boolean; onReview: (review: EventReview) => void;
}) {
  const checks = applicableEventChecks(event);
  const ready = evidenceCurrent && checks.every(([key]) => review.checks[key]);
  return <details className="space-y-1 border-t pt-1">
    <summary className="cursor-pointer">Review event</summary>
    {!evidenceCurrent && <p>Revalidate the linked passage before marking this event Reviewed.</p>}
    {checks.map(([key, label]) => <label key={key} className="block">
      <input type="checkbox" disabled={key === 'evidence' && !evidenceCurrent} checked={Boolean(review.checks[key])}
        onChange={change => onReview({ status: review.status === 'Reviewed' ? 'Unreviewed' : review.status,
          checks: { ...review.checks, [key]: change.target.checked } })} /> {label}
    </label>)}
    <div className="flex flex-wrap gap-3">
      <button type="button" className="underline disabled:opacity-50" disabled={!ready || review.status === 'Reviewed'}
        onClick={() => onReview({ ...review, status: 'Reviewed' })}>Mark event reviewed</button>
      <button type="button" className="underline" onClick={() => onReview({ ...review, status: 'Needs clarification' })}>Flag for clarification</button>
      <button type="button" className="underline" onClick={() => onReview(emptyReview)}>Clear event review</button>
    </div>
  </details>;
}

export function newMaintenanceEvent(id: number): MaintenanceEvent {
  return { id, description: '', category: 'Observation', time: '', approximate: false,
    measurement: '', unit: '', context: '', annotation: '', conflicting: false, orderingUncertain: false };
}

function timestamp(event: MaintenanceEvent) {
  const value = event.time.trim();
  if (!value) return { kind: 'uncertain', label: 'Time unknown' } as const;
  if (event.approximate) return { kind: 'uncertain', label: 'Approximate time' } as const;
  const parsed = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?)?$/.exec(value);
  if (!parsed) return { kind: 'uncertain', label: 'Unrecognized or ambiguous time' } as const;
  const [, y, m, d, hour, minute, second, offset] = parsed;
  const year = Number(y), month = Number(m), day = Number(d);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (!year || month < 1 || month > 12 || day < 1 || day > days[month - 1] || Number(hour) > 23 ||
      Number(minute) > 59 || Number(second) > 59 || (offset && offset !== 'Z' && !/^[+-](?:[01]\d|2[0-3]):[0-5]\d$/.test(offset))) {
    return { kind: 'uncertain', label: 'Invalid calendar date, clock time or offset' } as const;
  }
  if (!hour) return { kind: 'date', label: 'Date only', value } as const;
  if (!offset || offset === '-00:00') return { kind: 'uncertain', label: 'Timezone unknown' } as const;
  return { kind: 'exact', label: second ? 'Second precision' : 'Minute precision', value: Date.parse(value) } as const;
}

const sectionLabels = { exact: 'Events with explicit offsets', date: 'Date-only events', uncertain: 'Undated or uncertain-time events' };

export function TimelineEvents({ events, evidence, evidenceStatus, reviewStatus, actions }: {
  events: readonly MaintenanceEvent[];
  evidence: (selection: TimelineSelection) => ReactNode;
  evidenceStatus: (selection: TimelineSelection) => TimelineEvidenceStatus;
  reviewStatus: (event: MaintenanceEvent) => EventReviewStatus;
  actions?: (event: MaintenanceEvent) => ReactNode;
}) {
  const entries = events.map(event => ({ event, time: timestamp(event) }));
  const documented = events.flatMap(event => event.evidence ? [event.evidence] : []);
  const reviewed = events.filter(event => reviewStatus(event) === 'Reviewed').length;
  const clarification = events.filter(event => reviewStatus(event) === 'Needs clarification').length;
  const stale = documented.filter(selection => evidenceStatus(selection) === 'Stale or unavailable').length;
  const unconfirmed = documented.filter(selection => evidenceStatus(selection) === 'Unconfirmed').length;
  const uncertain = entries.filter(({ event, time }) => time.kind !== 'exact' || event.orderingUncertain).length;
  return <>
    <p>Timeline entries are investigator records. Review confirms the checklist was considered. It does not establish equipment history, causation or permission to operate or maintain equipment.</p>
    {events.some(event => event.evidence) && <p>Event descriptions and times are entered by the investigator. Linked excerpts show what the source states.</p>}
    {!events.length && <p>No maintenance events recorded.</p>}
    {events.length > 0 && <div aria-label="Timeline summary">
      <p>{events.length} total events · {events.length - documented.length} user-reported · {documented.length} source-documented</p>
      <p>{reviewed} reviewed · {events.length - reviewed - clarification} unreviewed · {clarification} need clarification</p>
      <p>{stale} stale or unavailable associations · {unconfirmed} unconfirmed associations · {uncertain} with uncertain time or ordering</p>
    </div>}
    {(['exact', 'date', 'uncertain'] as const).map(kind => {
      const group = entries.filter(entry => entry.time.kind === kind).sort((a, b) => {
        if (a.time.kind === 'exact' && b.time.kind === 'exact') return a.time.value - b.time.value || a.event.id - b.event.id;
        if (a.time.kind === 'date' && b.time.kind === 'date') {
          return (a.time.value < b.time.value ? -1 : a.time.value > b.time.value ? 1 : 0) || a.event.id - b.event.id;
        }
        return a.event.id - b.event.id;
      });
      return group.length > 0 && <div key={kind}>
        <p className="font-medium">{sectionLabels[kind]}</p>
        <ul className="space-y-2">
          {group.map(({ event, time }) => <li key={event.id} className="space-y-1 break-words rounded border p-2">
            <p className="font-medium whitespace-pre-wrap">{event.description}</p>
            <p>{event.category} · {event.evidence ? 'Source-documented · investigator linked' : 'User-reported · unverified'}</p>
            <p className="whitespace-pre-wrap">{time.label}{event.time.trim() && ` · ${event.time}`}</p>
            {event.conflicting && <p>Conflicting or unresolved information</p>}
            {event.orderingUncertain && <p>Ordering uncertain or timestamp conflicts with another flagged event</p>}
            {event.measurement.trim() && <p className="whitespace-pre-wrap">Entered measurement · {event.measurement}{event.unit && ` ${event.unit}`}</p>}
            {event.context.trim() && <p className="whitespace-pre-wrap">Entered context · {event.context}</p>}
            {event.annotation.trim() && <p className="whitespace-pre-wrap">Investigator annotation · {event.annotation}</p>}
            {event.evidence && evidence(event.evidence)}
            <p>Event review · {reviewStatus(event)}</p>
            {actions?.(event)}
          </li>)}
        </ul>
      </div>;
    })}
  </>;
}

export function TimelineEditor({ draft, editing, choices, selectedKey, onSelect, onChange, onSave, onCancel }: {
  draft: MaintenanceEvent;
  editing: boolean;
  choices: { key: string; label: string }[];
  selectedKey: string;
  onSelect: (key: string) => void;
  onChange: (draft: MaintenanceEvent) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const fields = [
    ['description', 'Event description', 500], ['time', 'Event date or time as supplied', 120],
    ['measurement', 'Event measurement', 120], ['unit', 'Measurement unit', 60],
    ['context', 'Event context', 500], ['annotation', 'Event annotation', 500],
  ] as const;
  return <fieldset className="space-y-2 rounded border p-2">
    <legend className="font-medium">{editing ? 'Edit event' : 'New event'}</legend>
    <div className="grid gap-2 sm:grid-cols-2">
      {fields.map(([key, label, maxLength]) => <label key={key} className="grid gap-1">
        <span>{label}</span>
        <input className="min-w-0 rounded border p-1" maxLength={maxLength} value={draft[key]}
          onChange={event => onChange({ ...draft, [key]: event.target.value })} />
      </label>)}
      <label className="grid gap-1">Event category
        <select className="rounded border p-1" value={draft.category} onChange={event =>
          onChange({ ...draft, category: event.target.value as MaintenanceEvent['category'] })}>
          {categories.map(category => <option key={category}>{category}</option>)}
        </select>
      </label>
      <label className="grid gap-1">Supporting passage
        <select className="min-w-0 rounded border p-1" value={selectedKey} onChange={event => onSelect(event.target.value)}>
          <option value="">None · user-reported</option>
          {choices.map(choice => <option key={choice.key} value={choice.key}>{choice.label}</option>)}
        </select>
      </label>
    </div>
    <p>Use YYYY-MM-DD for a date, or YYYY-MM-DDTHH:mm with an offset such as Z for a known moment. Other entered text is retained under uncertain time.</p>
    <label className="block"><input type="checkbox" checked={draft.approximate}
      onChange={event => onChange({ ...draft, approximate: event.target.checked })} /> Approximate time</label>
    <label className="block"><input type="checkbox" checked={draft.conflicting}
      onChange={event => onChange({ ...draft, conflicting: event.target.checked })} /> Conflicting or unresolved</label>
    <label className="block"><input type="checkbox" checked={draft.orderingUncertain}
      onChange={event => onChange({ ...draft, orderingUncertain: event.target.checked })} /> Ordering uncertain or time conflict</label>
    <p>Flag each event involved in an ordering conflict. The entered times and their display order stay unchanged.</p>
    <div className="flex flex-wrap gap-3">
      <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
        disabled={!draft.description.trim()} onClick={onSave}>Save event</button>
      <button type="button" className="underline" onClick={onCancel}>Cancel event edit</button>
    </div>
  </fieldset>;
}
