import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { actionStatuses, conclusionCategories } from './InvestigationConclusion';
import type { Association } from './InvestigationAssociations';
import { position } from './InvestigationEvidence';
import type { SavedInvestigation } from './InvestigationPersistence';

const origins = ['User-reported', 'Registered-source-supported'] as const;
const priorities = ['Low', 'Normal', 'High'] as const;
const reviews = {
  unreviewed: 'Unreviewed', accepted: 'Accepted for this investigation', rejected: 'Rejected',
  reviewed: 'Reviewed for investigation', needs_clarification: 'Needs clarification',
} as const;
const verification = { verified: 'Verified at last check', stale: 'Stale or unavailable', unconfirmed: 'Unconfirmed' };
type Review = keyof typeof reviews;
type Status = typeof actionStatuses[number];
type Link = Pick<Association, 'id' | 'version' | 'role' | 'verification' | 'label' | 'reference' | 'location'>;
type Base = { id: string; version: number; review: Review; review_note: string; reviewed_by: string | null; reviewed_at: string | null };
type Conclusion = Base & { content: { category: typeof conclusionCategories[number]; origin: typeof origins[number];
  description: string; context: string; resolution: string }; evidence: Link[] };
type Action = Base & { content: { description: string; rationale: string; priority: typeof priorities[number];
  role: string; due: string; notes: string }; conclusion_id: string | null; relationship: string; status: Status };
type Plan = { investigation_id: string; version: number; conclusions: Conclusion[]; actions: Action[] };
type DraftTarget = { id: string; version: number; group: 'conclusions' | 'actions' };
type Draft =
  | { kind: 'conclusion'; target?: DraftTarget; content: Conclusion['content']; evidence: Pick<Link, 'id' | 'version'>[] }
  | { kind: 'action'; target?: DraftTarget; content: Action['content']; conclusion: string; reassess: boolean }
  | { kind: 'review'; target: DraftTarget; review: Review; note: string; acknowledged: boolean }
  | { kind: 'status'; target: DraftTarget; status: Status }
  | { kind: 'remove'; target: DraftTarget };
const uuid = /^[a-f0-9]{32}$/;
const newConclusion: Conclusion['content'] = { category: 'Confirmed observations', origin: 'User-reported',
  description: '', context: '', resolution: '' };
const newAction: Action['content'] = { description: '', rationale: '', role: '', due: '', notes: '', priority: 'Normal' };

function message(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'PLAN_CURRENT_EVIDENCE_REQUIRED') return 'Select verified current evidence for this conclusion.';
    if (error.code === 'PLAN_EVIDENCE_INELIGIBLE') return 'Select exact current versions of the saved evidence links.';
    if (error.code === 'PLAN_REVIEW_INELIGIBLE') return 'Acceptance requires current evidence links and, for a discrepancy, an explanation and supporting passages.';
    if (error.code === 'PLAN_RECORD_LIMIT') return 'The 30-record limit for this list has been reached.';
    if (error.status === 409) return 'Conflict. Reload saved records and reconcile your unsaved edit.';
    if (error.status === 401 || error.status === 403) return 'Sign in with the authorized local account.';
    if (error.status === 404) return 'The saved record or its selected relationship is unavailable.';
    if (error.status === 422 || error.status === 413) return 'Check the required fields and review acknowledgement.';
  }
  return 'The server could not confirm the request. Reload before retrying.';
}

function mutation(draft: Draft) {
  const target = draft.target ? { id: draft.target.id, expected_record_version: draft.target.version } : {};
  if (draft.kind === 'conclusion') return { ...target, operation: draft.target ? 'edit' : 'create',
    content: draft.content, evidence: draft.evidence };
  if (draft.kind === 'action') return { ...target, operation: draft.target ? 'edit' : 'create', content: draft.content,
    conclusion_id: draft.conclusion || null, reassess_link: draft.reassess };
  if (draft.kind === 'review') return { ...target, operation: 'review', review: draft.review,
    note: draft.note, acknowledge_limitations: draft.acknowledged };
  if (draft.kind === 'status') return { ...target, operation: 'status', status: draft.status };
  return { ...target, operation: 'remove' };
}

export function useSavedInvestigationPlan(record: SavedInvestigation | undefined, visible: boolean, evidenceScope: string,
  observeVersion: (id: string, expected: number, next: number) => void) {
  const [visited, setVisited] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState<{ scope: string; plan: Plan }>();
  const [editor, setEditor] = useState<{ owner: string; draft: Draft; basis: number }>();
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const request = useRef<AbortController | null>(null);
  const identity = record ? JSON.stringify([record.owner_id, record.id]) : '';
  const active = visible || visited;
  const scope = JSON.stringify([identity, record?.version, evidenceScope, refresh, active]);
  const latest = useRef(scope);
  latest.current = scope;
  const plan = page?.scope === scope ? page.plan : undefined;
  const edit = editor?.owner === identity ? editor : undefined;
  const path = record ? '/api/chat/local-investigations/' + record.id : undefined;
  const outOfDate = Boolean(edit && plan && edit.basis !== plan.version);

  useEffect(() => {
    if (visible) setVisited(true);
  }, [visible]);

  useEffect(() => {
    if (!record || !path || !active) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy('Loading saved conclusions and actions…');
    void apiRequest<Plan>(path + '/plan?expected_version=' + record.version, { signal: controller.signal, cache: 'no-store' })
      .then(data => {
        if (controller.signal.aborted || latest.current !== scope) return;
        if (data?.investigation_id !== record.id || ![record.version, record.version + 1].includes(data.version) ||
            !Array.isArray(data.conclusions) || data.conclusions.length > 30 || !Array.isArray(data.actions) || data.actions.length > 30) {
          throw new Error('Invalid saved plan');
        }
        setConflict(false);
        if (data.version === record.version) setPage({ scope, plan: data });
        else observeVersion(record.id, record.version, data.version);
      }).catch(error => {
        if (controller.signal.aborted || latest.current !== scope) return;
        if (error instanceof ApiError && error.status === 409) setConflict(true);
        setNotice(message(error));
      }).finally(() => {
        if (request.current === controller) {
          request.current = null;
          setBusy('');
        }
      });
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [scope]);

  const setDraft = (draft?: Draft) => {
    if (!draft) setEditor(undefined);
    else if (edit || plan) setEditor({ owner: identity, draft, basis: edit?.basis ?? plan!.version });
  };
  const reconcile = () => {
    if (!edit || !plan) return;
    const target = edit.draft.target;
    const current = target ? plan[target.group].find(row => row.id === target.id) : undefined;
    if (target && !current) return;
    const rebased = current && target ? { ...edit.draft, target: { ...target, version: current.version } } : edit.draft;
    setEditor({ ...edit, basis: plan.version, draft: rebased.kind === 'review' ? { ...rebased, acknowledged: false } : rebased });
    setNotice('Draft kept. Compare it with the saved record before submitting.');
  };
  const save = async () => {
    if (!record || !path || !plan || !edit || outOfDate || conflict || request.current ||
        !['draft', 'active'].includes(record.lifecycle)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy('Saving…');
    setNotice('');
    const target = edit.draft.target;
    const group = target?.group ?? (edit.draft.kind === 'conclusion' ? 'conclusions' : 'actions');
    try {
      const data = await apiRequest<{ investigation_id: string; version: number; id: string; record_version: number }>(
        path + '/' + group, { method: 'POST', signal: controller.signal, cache: 'no-store',
          body: JSON.stringify({ expected_version: plan.version, ...mutation(edit.draft) }) });
      if (controller.signal.aborted || latest.current !== scope) return;
      if (data?.investigation_id !== record.id || data.version !== plan.version + 1 || !uuid.test(data.id) ||
          (target && data.id !== target.id) || data.record_version !== (target?.version ?? 0) + 1) {
        throw new Error('Unexpected saved record identity');
      }
      setEditor(undefined);
      setNotice('Saved to SQLite.');
      observeVersion(record.id, plan.version, data.version);
    } catch (error) {
      if (controller.signal.aborted || latest.current !== scope) return;
      if (!(error instanceof ApiError) || error.status === 408 || error.status >= 500 ||
          (error.status === 409 && !error.code?.startsWith('PLAN_'))) {
        setPage(undefined);
        setConflict(true);
      } else if (error.status === 409 && error.code === 'PLAN_RECORD_VERSION_CONFLICT') {
        setPage(undefined);
        setConflict(true);
      }
      setNotice(message(error));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy('');
      }
    }
  };
  return { plan, draft: edit?.draft, busy, notice, conflict, outOfDate, setDraft, reconcile, save,
    reload: () => { setNotice(''); setRefresh(value => value + 1); } };
}

function Text({ label, value, update, max = 2000, type }: {
  label: string; value: string; update: (value: string) => void; max?: number; type?: 'date' | 'text';
}) {
  return <label className="block">{label}{type
    ? <input className="block max-w-full border rounded p-1" type={type} value={value} maxLength={max}
      onChange={event => update(event.target.value)} />
    : <textarea className="block w-full border rounded p-1" value={value} maxLength={max}
      onChange={event => update(event.target.value)} />}</label>;
}

function Choice<T extends string>({ label, value, options, update, caption = option => option }: {
  label: string; value: T; options: readonly T[]; update: (value: T) => void; caption?: (option: T) => string;
}) {
  return <label className="block">{label}
    <select className="block max-w-full border rounded p-1" value={value} onChange={event => update(event.target.value as T)}>
      {options.map(option => <option key={option} value={option}>{caption(option)}</option>)}
    </select>
  </label>;
}

export function SavedInvestigationPlan({ state, associations, readOnly, reloadInvestigation }: {
  state: ReturnType<typeof useSavedInvestigationPlan>; associations?: Association[]; readOnly: boolean;
  reloadInvestigation: () => void;
}) {
  const { plan, draft, setDraft, busy, notice, conflict, outOfDate } = state;
  const evidence = associations ?? [];
  const disabled = readOnly || Boolean(busy);
  const evidenceLabel = (item: Pick<Association, 'role' | 'label' | 'location' | 'reference'>) =>
    (item.role === 'current' ? 'Current evidence' : 'Historical reference') +
    ' · ' + item.label + ' · Revision ' + item.reference.revision + ' · ' + position(item.location);
  const target = (row: Base, group: DraftTarget['group']): DraftTarget => ({ id: row.id, version: row.version, group });
  const controls = (row: Base, group: DraftTarget['group'], edit: Draft) => readOnly ? null : <div className="flex flex-wrap gap-2">
    <button type="button" onClick={() => setDraft(edit)}>Edit {group === 'actions' ? 'action' : 'conclusion'}</button>
    <button type="button" onClick={() => setDraft({ kind: 'review', target: target(row, group), review: 'unreviewed', note: '', acknowledged: false })}>Review</button>
    <button type="button" onClick={() => setDraft({ kind: 'remove', target: target(row, group) })}>Remove</button>
  </div>;
  const entryChange = (change: Partial<Conclusion['content']>) => {
    if (draft?.kind === 'conclusion') setDraft({ ...draft, content: { ...draft.content, ...change } });
  };
  const actionChange = (change: Partial<Action['content']>) => {
    if (draft?.kind === 'action') setDraft({ ...draft, content: { ...draft.content, ...change } });
  };
  const actionLinks = plan?.conclusions.map(item => item.id) ?? [];
  const reviewOptions: Review[] = draft?.target?.group === 'actions'
    ? ['unreviewed', 'reviewed', 'needs_clarification'] : ['unreviewed', 'accepted', 'rejected', 'needs_clarification'];
  const reviewedConclusion = draft?.kind === 'review' && draft.target.group === 'conclusions'
    ? plan?.conclusions.find(row => row.id === draft.target.id) : undefined;
  const acceptanceBlocked = reviewedConclusion && (
    reviewedConclusion.evidence.some(link => link.verification !== 'verified') ||
    ((reviewedConclusion.content.category === 'Supported findings' || reviewedConclusion.content.origin === 'Registered-source-supported') &&
      !reviewedConclusion.evidence.some(link => link.role === 'current')) ||
    (reviewedConclusion.content.category === 'Contradictions and inconsistencies' &&
      (!reviewedConclusion.content.resolution.trim() || !reviewedConclusion.evidence.length)));
  const validReview = draft?.kind !== 'review' ||
    ((draft.review !== 'needs_clarification' || Boolean(draft.note.trim())) &&
      (!['accepted', 'reviewed'].includes(draft.review) || draft.acknowledged) &&
      (draft.review !== 'accepted' || !acceptanceBlocked));
  return <section className="space-y-3 break-words">
    <h4 className="font-semibold">Saved conclusions and investigative actions</h4>
    <p>Record investigator interpretations and follow-up steps. Acceptance applies to this investigation. Completion records the investigator’s stated action status.</p>
    <div role="status">{busy || notice}</div>
    {conflict ? <div className="flex flex-wrap gap-3">
      <button type="button" onClick={reloadInvestigation}>Reload investigation version</button>
      <button type="button" onClick={state.reload}>Reload saved plan</button>
    </div> : !plan && !busy ? <button type="button" onClick={state.reload}>Reload saved plan</button> : null}
    {plan && <>
      <fieldset className="space-y-3" disabled={disabled || Boolean(draft)}>
        {!readOnly && <div className="flex flex-wrap gap-3">
          <button type="button" disabled={plan.conclusions.length >= 30}
            onClick={() => setDraft({ kind: 'conclusion', content: newConclusion, evidence: [] })}>Add saved conclusion</button>
          <button type="button" disabled={plan.actions.length >= 30}
            onClick={() => setDraft({ kind: 'action', content: newAction, conclusion: '', reassess: false })}>Add saved action</button>
        </div>}
        {conclusionCategories.map(category => {
          const rows = plan.conclusions.filter(row => row.content.category === category);
          return rows.length > 0 && <div className="space-y-2" key={category}>
            <h5 className="font-semibold">{category}</h5>
            {rows.map(row => <article key={row.id} className="space-y-1 rounded border p-2">
              <p className="whitespace-pre-wrap">{row.content.description}</p>
              {category === 'Confirmed observations' && <p>{row.content.origin}</p>}
              {row.content.context && <p className="whitespace-pre-wrap">{row.content.context}</p>}
              {row.content.resolution && <p className="whitespace-pre-wrap">Discrepancy explanation · {row.content.resolution}</p>}
              <p>{reviews[row.review]} {row.reviewed_at && <time dateTime={row.reviewed_at}>{row.reviewed_at}</time>}</p>
              {row.review_note && <p className="whitespace-pre-wrap">{row.review_note}</p>}
              {row.evidence.map(link => <p key={link.id}>{evidenceLabel(link)}
                {' · '}{verification[link.verification]}{link.verification !== 'verified' && ' · Reselect exact evidence before acceptance.'}</p>)}
              {controls(row, 'conclusions', { kind: 'conclusion', target: target(row, 'conclusions'), content: row.content,
                evidence: row.evidence.map(({ id, version }) => ({ id, version })) })}
            </article>)}
          </div>;
        })}
        <h5 className="font-semibold">Follow-up investigative actions</h5>
        {plan.actions.map(row => <article key={row.id} className="space-y-1 rounded border p-2">
          <p className="whitespace-pre-wrap">{row.content.description}</p>
          {row.content.rationale && <p className="whitespace-pre-wrap">{row.content.rationale}</p>}
          <p>{row.content.priority} priority · {row.content.role}{row.content.due && ' · Due ' + row.content.due}</p>
          <p>{row.status === 'Completed' ? 'Investigator marked completed' : row.status} · {reviews[row.review]}
            {row.reviewed_at && <> · <time dateTime={row.reviewed_at}>{row.reviewed_at}</time></>}</p>
          {row.review_note && <p className="whitespace-pre-wrap">{row.review_note}</p>}
          {row.content.notes && <p className="whitespace-pre-wrap">{row.content.notes}</p>}
          {row.conclusion_id && <p>Linked conclusion · {plan.conclusions.find(item => item.id === row.conclusion_id)?.content.description ?? row.conclusion_id}
            {row.relationship !== 'linked' && ' · Relationship ' + row.relationship + '. Reassessment needed.'}</p>}
          {controls(row, 'actions', { kind: 'action', target: target(row, 'actions'), content: row.content,
            conclusion: row.conclusion_id ?? '', reassess: false })}
          {!readOnly && <button type="button" onClick={() => setDraft({ kind: 'status', target: target(row, 'actions'), status: row.status })}>Change action status</button>}
        </article>)}
        {!plan.conclusions.length && !plan.actions.length && <p>No saved conclusions or actions.</p>}
      </fieldset>
    </>}
    {draft && <fieldset className="space-y-2 rounded border p-2" disabled={disabled}>
      <legend className="font-semibold">Unsaved {draft.kind === 'remove' ? 'removal' : draft.kind} draft</legend>
      {outOfDate && <div><p>The server version changed. Compare the saved record with your draft.</p>
        <button type="button" onClick={state.reconcile}>Keep draft and use loaded version</button></div>}
      {draft.kind === 'conclusion' && <>
        <Choice label="Conclusion category" value={draft.content.category} options={conclusionCategories}
          update={category => entryChange({ category, origin: 'User-reported', resolution: '' })} />
        <Text label="Investigator description" value={draft.content.description} update={description => entryChange({ description })} />
        <Text label="Context and limitations" value={draft.content.context} update={context => entryChange({ context })} />
        {draft.content.category === 'Confirmed observations' && <Choice label="Observation origin" value={draft.content.origin}
          options={origins} update={origin => entryChange({ origin })} />}
        {draft.content.category === 'Contradictions and inconsistencies' && <Text label="Discrepancy explanation"
          value={draft.content.resolution} update={resolution => entryChange({ resolution })} />}
        <fieldset><legend>Saved evidence links (up to four)</legend>
          {draft.evidence.filter(link => !evidence.some(item => item.id === link.id && item.version === link.version && item.proof))
            .map(link => <p key={link.id}>Unavailable association {link.id}{' '}
              <button type="button" onClick={() => setDraft({ ...draft, evidence: draft.evidence.filter(item => item.id !== link.id) })}>Remove link</button></p>)}
          {evidence.filter(item => item.proof && item.verification === 'verified').map(item => {
            const selected = draft.evidence.some(link => link.id === item.id && link.version === item.version);
            const other = draft.evidence.filter(link => link.id !== item.id);
            return <label className="block" key={item.id}><input type="checkbox" checked={selected}
              disabled={!selected && other.length >= 4} onChange={event => setDraft({ ...draft, evidence: event.target.checked
                ? [...other, { id: item.id, version: item.version }] : other })} /> {evidenceLabel(item)}</label>;
          })}
        </fieldset>
      </>}
      {draft.kind === 'action' && <>
        <Text label="Action description" value={draft.content.description} update={description => actionChange({ description })} />
        <Text label="Rationale" value={draft.content.rationale} update={rationale => actionChange({ rationale })} />
        <Choice label="Linked conclusion" value={draft.conclusion}
          options={['', ...actionLinks, ...(draft.conclusion && !actionLinks.includes(draft.conclusion) ? [draft.conclusion] : [])]}
          caption={id => plan?.conclusions.find(item => item.id === id)?.content.description ?? (id ? 'Unavailable conclusion' : 'No linked conclusion')}
          update={conclusion => setDraft({ ...draft, conclusion, reassess: false })} />
        {draft.target && actionLinks.includes(draft.conclusion) && <label className="block"><input type="checkbox" checked={draft.reassess}
          onChange={event => setDraft({ ...draft, reassess: event.target.checked })} /> Reassess and link the current conclusion revision</label>}
        <Choice label="Priority" value={draft.content.priority} options={priorities} update={priority => actionChange({ priority })} />
        <Text label="Responsible role" type="text" max={120} value={draft.content.role} update={role => actionChange({ role })} />
        <Text label="Optional due date" type="date" value={draft.content.due} update={due => actionChange({ due })} />
        <Text label="Investigator notes" value={draft.content.notes} update={notes => actionChange({ notes })} />
      </>}
      {draft.kind === 'review' && <>
        {draft.review === 'accepted' && acceptanceBlocked &&
          <p>Acceptance requires verified evidence links and a documented explanation for any discrepancy.</p>}
        <Choice label="Review decision" value={draft.review} options={reviewOptions} caption={option => reviews[option]}
          update={review => setDraft({ ...draft, review, note: review === 'unreviewed' ? '' : draft.note, acknowledged: false })} />
        {draft.review !== 'unreviewed' && <Text label={draft.review === 'needs_clarification' ? 'Clarification required' : 'Review note'}
          value={draft.note} max={1000} update={note => setDraft({ ...draft, note })} />}
        {['accepted', 'reviewed'].includes(draft.review) && <label className="block"><input type="checkbox" checked={draft.acknowledged}
          onChange={event => setDraft({ ...draft, acknowledged: event.target.checked })} /> I acknowledge the relevant limitations and evidence status.</label>}
      </>}
      {draft.kind === 'status' && <Choice label="Action status" value={draft.status} options={actionStatuses}
        caption={status => status === 'Completed' ? 'Investigator marked completed' : status}
        update={status => setDraft({ ...draft, status })} />}
      {draft.kind === 'remove' && <p>Remove this record from the active plan? Linked actions and the event history will be retained.</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={!plan || outOfDate || !validReview} onClick={() => void state.save()}>
          {draft.kind === 'remove' ? 'Confirm removal' : 'Save to investigation'}
        </button>
        <button type="button" onClick={() => setDraft(undefined)}>Discard draft</button>
      </div>
    </fieldset>}
  </section>;
}
