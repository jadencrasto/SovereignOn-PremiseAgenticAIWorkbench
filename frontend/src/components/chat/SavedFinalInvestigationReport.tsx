import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import type { Association } from './InvestigationAssociations';
import { conclusionCategories } from './InvestigationConclusion';
import { position } from './InvestigationEvidence';
import { recordFields, type SavedInvestigation } from './InvestigationPersistence';

const checks = {
  investigation: 'Investigation identity and saved details checked',
  current_evidence: 'Current evidence identities checked',
  historical_evidence: 'Historical references are separately labelled',
  conclusions: 'Saved conclusions and their review states checked',
  actions: 'Actions and linked conclusion relationships checked',
  limitations: 'Missing information and limitations disclosed',
  adoption_provenance: 'Adoption provenance checked and unadopted suggestions excluded',
  stale_evidence: 'Stale or unconfirmed evidence is identified',
} as const;
type Check = keyof typeof checks;
type Checklist = Partial<Record<Check, boolean>>;
type Decision = 'acknowledged' | 'rejected';
type Summary = {
  id: string; revision: number; version: number; snapshot_id: string; investigation_version: number;
  state: 'generated' | Decision; currentness: 'current' | 'stale' | 'superseded'; current: boolean;
  generated_at: string; reviewed_at: string | null;
};
type Evidence = Pick<Association, 'id' | 'version' | 'role' | 'label' | 'reference' | 'location' | 'verification' | 'rationale'>;
type PlanRecord = { id: string; version: number; review: string; review_note: string };
type Conclusion = PlanRecord & { content: { category: string; description: string; origin: string; context: string; resolution: string }; evidence: Evidence[] };
type Action = PlanRecord & {
  content: { description: string; rationale: string; priority: string; role: string; due: string; notes: string };
  conclusion_id: string | null; relationship: string; status: string;
};
type Attribution = {
  id: string; analysis_id: string; action_id: string | null; conclusion_id: string | null;
  provider: string; model: string; model_digest: string | null; adopted_at: string; actor: string;
};
type Report = Summary & {
  investigation_id: string; current_investigation_version: number;
  input: { lifecycle: string; content: SavedInvestigation['content']; evidence: Evidence[] };
  content: { schema_version: 1; conclusions: Conclusion[]; actions: Action[]; adoption: Attribution[]; limitations: string[] };
  reviewed_by: string | null; reviewed_version: number | null; checklist: Checklist | null; review_note: string | null;
};
type Page = { investigation_id: string; version: number; current_id: string | null; items: Summary[]; next_before: number | null };
type Draft = { identity: string; reportId: string; version: number; checks: Checklist; note: string };

const reviewLabels = { generated: 'Generated · Review required', acknowledged: 'Acknowledged', rejected: 'Rejected · Regenerate before review' };
const stateLabels = { current: 'Current', stale: 'Stale · Investigation has changed', superseded: 'Superseded' };
const proofLabels = { verified: 'Verified at generation', stale: 'Stale or unavailable at generation', unconfirmed: 'Unconfirmed at generation' };
const recordReviews: Record<string, string> = {
  unreviewed: 'Unreviewed', accepted: 'Accepted for this investigation', rejected: 'Rejected',
  needs_clarification: 'Needs clarification', reviewed: 'Reviewed for investigation',
};

const validId = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);

function failure(error: unknown): { message: string; conflict: boolean } {
  if (error instanceof ApiError) {
    if (error.code === 'REPORT_SIZE_LIMIT') return { message: 'The saved report exceeds its storage limit.', conflict: false };
    if (error.status === 409) return { message: 'The saved investigation or report changed. Reload before retrying. Your review draft is kept.', conflict: true };
    if ([401, 403].includes(error.status)) return { message: 'Sign in with the authorized local account.', conflict: false };
    if (error.status === 404) return { message: 'This report is unavailable.', conflict: false };
    if (error.status === 422) return { message: 'Complete the checklist or provide a rejection note.', conflict: false };
  }
  return { message: 'The report request could not be confirmed. Reload report history before retrying.', conflict: true };
}

function validateReport(data: Report, record: SavedInvestigation, expectedId?: string) {
  if (data?.investigation_id !== record.id || !validId(data.id) || !validId(data.snapshot_id) ||
      (expectedId && data.id !== expectedId) || ![record.version, record.version + 1].includes(data.current_investigation_version) ||
      !Object.hasOwn(reviewLabels, data.state) || !Object.hasOwn(stateLabels, data.currentness) ||
      data.content?.schema_version !== 1 || typeof data.input?.content?.title !== 'string' ||
      !Array.isArray(data.input?.evidence) || !Array.isArray(data.content.conclusions) ||
      !Array.isArray(data.content.actions) || !Array.isArray(data.content.adoption) || !Array.isArray(data.content.limitations)) {
    throw new Error('Unexpected saved report response');
  }
  return data;
}

export function useFinalInvestigationReport(record: SavedInvestigation | undefined, visible: boolean, evidenceInventory: string,
  observeVersion: (id: string, expected: number, next: number) => void) {
  const [visited, setVisited] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [before, setBefore] = useState<number>();
  const [history, setHistory] = useState<{ scope: string; page: Page }>();
  const [selected, setSelected] = useState<{ identity: string; id: string }>();
  const [preview, setPreview] = useState<{ identity: string; scope: string; report: Report }>();
  const [editor, setEditor] = useState<Draft>();
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const request = useRef<AbortController | null>(null);
  const identity = JSON.stringify([record?.owner_id, record?.id]);
  const scope = JSON.stringify([identity, record?.version, evidenceInventory]);
  const historyScope = JSON.stringify([scope, refresh, before]);
  const latest = useRef(scope);
  latest.current = scope;
  const path = record ? '/api/chat/local-investigations/' + record.id + '/reports' : undefined;
  const active = visible || visited;
  const page = history?.scope === historyScope ? history.page : undefined;
  const activeId = (selected?.identity === identity ? selected.id : undefined) ?? page?.items[0]?.id;
  const previous = preview?.identity === identity && preview.report.id === activeId ? preview.report : undefined;
  const report: Report | undefined = previous && record && previous.investigation_version !== record.version
    ? { ...previous, currentness: 'stale', current: false } : previous;
  const draft = editor?.identity === identity ? editor : undefined;

  useEffect(() => { if (visible) setVisited(true); }, [visible]);

  useEffect(() => {
    setBusy('');
    return () => { request.current?.abort(); request.current = null; };
  }, [scope]);

  useEffect(() => {
    if (!path || !record || !active) return;
    const pending = new AbortController();
    setLoading(true);
    const params = '?expected_version=' + record.version + (before ? '&before=' + before : '');
    void apiRequest<Page>(path + params, { signal: pending.signal, cache: 'no-store' }).then(data => {
      if (pending.signal.aborted || latest.current !== scope) return;
      if (data?.investigation_id !== record.id || ![record.version, record.version + 1].includes(data.version) ||
          !Array.isArray(data.items) || data.items.length > 10 || data.items.some(item => !validId(item.id))) {
        throw new Error('Unexpected report history');
      }
      if (data.version !== record.version) observeVersion(record.id, record.version, data.version);
      else { setHistory({ scope: historyScope, page: data }); setConflict(false); }
    }).catch(error => {
      if (pending.signal.aborted || latest.current !== scope) return;
      const result = failure(error);
      setNotice(result.message);
      if (result.conflict) setConflict(true);
    }).finally(() => { if (!pending.signal.aborted && latest.current === scope) setLoading(false); });
    return () => pending.abort();
  }, [historyScope, active]);

  useEffect(() => {
    if (!path || !record || !activeId || !page) return;
    const pending = new AbortController();
    void apiRequest<Report>(path + '/' + activeId + '?expected_version=' + record.version,
      { signal: pending.signal, cache: 'no-store' }).then(data => {
      if (pending.signal.aborted || latest.current !== scope) return;
      const item = validateReport(data, record, activeId);
      if (item.current_investigation_version !== record.version) observeVersion(record.id, record.version, item.current_investigation_version);
      else setPreview(current => current?.scope === scope && current.report.id === item.id && current.report.version > item.version
        ? current : { identity, scope, report: item });
    }).catch(error => {
      if (pending.signal.aborted || latest.current !== scope) return;
      const result = failure(error);
      setNotice(result.message);
      if (result.conflict) setConflict(true);
    });
    return () => pending.abort();
  }, [historyScope, activeId, page]);

  const listed = page?.items.find(item => item.id === report?.id);
  const current = Boolean(report?.current && preview?.scope === scope && page?.current_id === report.id &&
    listed?.version === report.version);
  const reload = () => { setBefore(undefined); setRefresh(value => value + 1); };
  const post = async (suffix: string, fields: object, text: string, decision?: Decision) => {
    if (!path || !record || request.current || loading || record.lifecycle === 'archived' || conflict) return;
    const pending = new AbortController();
    request.current = pending;
    setBusy(text);
    setNotice('');
    try {
      const item = validateReport(await apiRequest<Report>(path + suffix, {
        method: 'POST', signal: pending.signal, cache: 'no-store',
        body: JSON.stringify({ expected_version: record.version, ...fields }),
      }), record, decision ? report?.id : undefined);
      if (pending.signal.aborted || latest.current !== scope) return;
      if (item.investigation_version !== record.version || item.current_investigation_version !== record.version ||
          !item.current || (decision && (item.state !== decision || item.version !== 2))) {
        throw new Error('Unexpected report acknowledgement');
      }
      setPreview({ identity, scope, report: item });
      setSelected({ identity, id: item.id });
      if (decision) setEditor(undefined);
      setNotice(decision === 'acknowledged' ? 'Report acknowledgement saved.'
        : decision === 'rejected' ? 'Report rejection saved.' : 'Final report loaded from the server.');
      reload();
    } catch (error) {
      if (pending.signal.aborted || latest.current !== scope) return;
      const result = failure(error);
      setNotice(result.message);
      setConflict(result.conflict);
      if (result.conflict) setHistory(undefined);
    } finally {
      if (request.current === pending) { request.current = null; setBusy(''); }
    }
  };

  const editableDraft = report && draft?.reportId === report.id && draft.version === report.version ? draft : undefined;
  const updateDraft = (fields: Partial<Pick<Draft, 'checks' | 'note'>>) => {
    if (report && current && report.state === 'generated' && (!draft || editableDraft)) {
      setEditor({ identity, reportId: report.id, version: report.version, checks: editableDraft?.checks ?? {},
        note: editableDraft?.note ?? '', ...fields });
    }
  };
  const decide = (decision: Decision) => {
    if (!report || !current || !editableDraft || report.state !== 'generated') return;
    if (decision === 'acknowledged' && !Object.keys(checks).every(key => editableDraft.checks[key as Check])) return;
    if (decision === 'rejected' && !editableDraft.note.trim()) return;
    void post('/' + report.id + '/review', { expected_report_version: report.version, decision,
      checklist: editableDraft.checks, note: editableDraft.note }, 'Saving report review…', decision);
  };

  return { page, report, current, notice, conflict, busy, loading, before, setBefore, reload, draft, editableDraft,
    obsoleteDraft: Boolean(draft && !editableDraft), updateDraft, discard: () => setEditor(undefined), decide,
    open: (id: string) => setSelected({ identity, id }),
    generate: () => void post('', {}, 'Generating final report from saved inputs…') };
}

function EvidenceRegister({ title, rows }: { title: string; rows: Evidence[] }) {
  return <section className="space-y-2" aria-label={title}><h5 className="font-semibold">{title}</h5>
    {!rows.length && <p>No saved references in this section.</p>}
    {rows.map(item => <details className="break-words rounded border p-2" key={item.id}>
      <summary>{item.label} · Revision {item.reference.revision} · {position(item.location)} · {proofLabels[item.verification]}</summary>
      <dl className="break-all">
        <dt>Association</dt><dd>{item.id} · Version {item.version}</dd>
        <dt>Source identifier and digest</dt><dd>{item.reference.source_id} · {item.reference.digest}</dd>
        <dt>Passage and excerpt digest</dt><dd>{item.location.passage_id} · Index {item.reference.passage} · {item.reference.excerpt_digest}</dd>
        <dt>Recorded lines</dt><dd>{item.location.line}{item.location.line_end != null && '–' + item.location.line_end}</dd>
        {item.location.end != null && <><dt>Offsets</dt><dd>{item.location.start}–{item.location.end}</dd></>}
        {item.location.document_locator && <><dt>Original document locator</dt>
          <dd>{Object.entries(item.location.document_locator).map(([key, value]) => key + ' ' + value).join(' · ')}</dd></>}
      </dl>
      {item.rationale && <p className="whitespace-pre-wrap">Relevance rationale · {item.rationale}</p>}
    </details>)}
  </section>;
}

function SavedReportPreview({ report, current }: { report: Report; current: boolean }) {
  return <article className="space-y-3 break-words rounded border p-3" aria-label="Saved final report preview">
    <header className="space-y-1">
      <h4 className="font-semibold">{report.input.content.title} · Report revision {report.revision}</h4>
      <p>Generated <time dateTime={report.generated_at}>{new Date(report.generated_at).toLocaleString()}</time>
        {' · '}Investigation version {report.investigation_version} · Review version {report.version}</p>
      <p>{current ? stateLabels.current : report.currentness === 'current' ? 'Currentness unconfirmed' : stateLabels[report.currentness]}
        {' · '}{reviewLabels[report.state]}</p>
      <p className="break-all">Report {report.id} · Snapshot {report.snapshot_id}</p>
      <p className="break-all">Investigation {report.investigation_id} · {report.input.lifecycle} at generation</p>
    </header>
    <section className="space-y-2">
      <h5 className="font-semibold">Saved investigation details</h5>
      <dl className="grid gap-2 sm:grid-cols-2">
        {recordFields.map(([key, label]) => <div key={key}><dt className="font-medium">{label}</dt>
          <dd className="whitespace-pre-wrap">{report.input.content[key]?.trim() ? report.input.content[key] : 'Unspecified'}</dd></div>)}
      </dl>
      {report.input.content.template && <p>Saved template identity · {report.input.content.template.id} · Version {report.input.content.template.version}</p>}
    </section>
    <EvidenceRegister title="Current evidence register" rows={report.input.evidence.filter(item => item.role === 'current')} />
    <EvidenceRegister title="Historical evidence references" rows={report.input.evidence.filter(item => item.role === 'historical')} />
    <section className="space-y-2"><h5 className="font-semibold">Investigator conclusions</h5>
      {!report.content.conclusions.length && <p>No saved conclusions.</p>}
      {conclusionCategories.map(category => {
        const rows = report.content.conclusions.filter(row => row.content.category === category);
        return rows.length > 0 && <div key={category}><h6 className="font-medium">{category}</h6>
          {rows.map(row => <div key={row.id} className="rounded border p-2">
            <p className="whitespace-pre-wrap">{row.content.description}</p>
            <p>{recordReviews[row.review]}{category === 'Confirmed observations' && ' · ' + row.content.origin}</p>
            {row.content.context && <p className="whitespace-pre-wrap">{row.content.context}</p>}
            {row.content.resolution && <p className="whitespace-pre-wrap">Discrepancy explanation · {row.content.resolution}</p>}
            {row.review_note && <p className="whitespace-pre-wrap">Investigator review note · {row.review_note}</p>}
            {row.evidence.map(link => <p key={link.id}>{link.role === 'current' ? 'Current evidence link' : 'Historical reference link'}
              {' · '}{link.label} · Revision {link.reference.revision} · {position(link.location)} · {proofLabels[link.verification]}
              {' · '}Association {link.id} · Version {link.version}</p>)}
            <p>Conclusion {row.id} · Version {row.version}</p>
          </div>)}
        </div>;
      })}
    </section>
    <section className="space-y-2"><h5 className="font-semibold">Investigative actions</h5>
      {!report.content.actions.length && <p>No saved actions.</p>}
      {report.content.actions.map(row => <div className="rounded border p-2" key={row.id}>
        <p className="whitespace-pre-wrap">{row.content.description}</p>
        {row.content.rationale && <p className="whitespace-pre-wrap">Rationale · {row.content.rationale}</p>}
        <p>{row.content.priority} priority · {row.content.role} · {row.status === 'Completed' ? 'Investigator marked completed' : row.status}
          {' · '}{recordReviews[row.review]}{row.content.due && ' · Due ' + row.content.due}</p>
        {row.content.notes && <p className="whitespace-pre-wrap">Notes · {row.content.notes}</p>}
        {row.review_note && <p className="whitespace-pre-wrap">Investigator review note · {row.review_note}</p>}
        {row.conclusion_id && <p>Linked conclusion {row.conclusion_id} · Relationship {row.relationship}</p>}
        <p>Action {row.id} · Version {row.version}</p>
      </div>)}
    </section>
    <section className="space-y-2"><h5 className="font-semibold">AI adoption provenance</h5>
      {!report.content.adoption.length && <p>No saved AI adoptions in this report.</p>}
      {report.content.adoption.map(item => <div className="break-all" key={item.id}>
        <p>{item.conclusion_id ? 'Adopted conclusion ' + item.conclusion_id : 'Adopted action ' + item.action_id}</p>
        <p>Suggestion {item.id} · Analysis {item.analysis_id} · {item.provider}/{item.model}</p>
        <p>Adopted by {item.actor} · <time dateTime={item.adopted_at}>{new Date(item.adopted_at).toLocaleString()}</time></p>
        {item.model_digest && <p>Model digest {item.model_digest}</p>}
      </div>)}
    </section>
    <section className="space-y-2"><h5 className="font-semibold">Limitations and unavailable data</h5>
      <ul className="list-disc pl-5">{report.content.limitations.map(line => <li key={line}>{line}</li>)}</ul>
    </section>
    {report.reviewed_at && <section aria-label="Recorded report review">
      <h5 className="font-semibold">Recorded review</h5>
      <p>{reviewLabels[report.state]} · Reviewer {report.reviewed_by} · Reviewed revision version {report.reviewed_version}
        {' · '}<time dateTime={report.reviewed_at}>{new Date(report.reviewed_at).toLocaleString()}</time></p>
      {report.review_note && <p className="whitespace-pre-wrap">{report.review_note}</p>}
      <ul className="list-disc pl-5">{Object.entries(checks).map(([key, label]) => <li key={key}>
        {label} · {report.checklist?.[key as Check] ? 'Checked' : 'Unchecked'}</li>)}</ul>
    </section>}
  </article>;
}

export function SavedFinalInvestigationReport({ state, readOnly, dirty, reloadInvestigation }: {
  state: ReturnType<typeof useFinalInvestigationReport>; readOnly: boolean; dirty: boolean; reloadInvestigation: () => void;
}) {
  const { report, current, draft, editableDraft } = state;
  const editable = !readOnly && !dirty && !state.busy && !state.conflict && !state.loading;
  const reviewable = current && report?.state === 'generated' && !state.obsoleteDraft;
  return <section className="space-y-3" aria-label="Final saved investigation report">
    <h3 className="font-semibold">Final saved investigation report</h3>
    {dirty && <p>Save investigation details before generating or reviewing a report.</p>}
    {readOnly && <p>Report history is available for inspection. Report mutations are unavailable in the current lifecycle.</p>}
    <div role="status">{state.busy || state.notice || (state.loading ? 'Loading report history…' : '')}</div>
    <div className="flex flex-wrap gap-3">
      {!readOnly && <button type="button" disabled={!editable} onClick={state.generate}
        className="rounded border px-2 py-1 disabled:opacity-50">{state.report || state.page?.items.length ? 'Regenerate final report' : 'Generate final report'}</button>}
      <button type="button" disabled={!!state.busy} onClick={state.reload}>Reload report history</button>
      {state.conflict && <button type="button" onClick={reloadInvestigation}>Reload investigation for report review</button>}
    </div>
    {state.page && <>
      {!state.page.items.length && <p>No generated final reports on this page.</p>}
      {state.page.items.length > 0 && <ul className="space-y-1" aria-label="Final report history">
        {state.page.items.map(item => <li key={item.id}><button type="button" aria-current={report?.id === item.id ? 'true' : undefined}
          disabled={!!state.busy} onClick={() => state.open(item.id)}>Open report revision {item.revision}</button>
          {' · '}{stateLabels[item.currentness]} · {reviewLabels[item.state]}</li>)}
      </ul>}
      {state.before && <button type="button" onClick={() => state.setBefore(undefined)}>Newest reports</button>}
      {state.page.next_before && <button type="button" onClick={() => state.setBefore(state.page?.next_before ?? undefined)}>Older reports</button>}
    </>}
    {report && <SavedReportPreview report={report} current={current} />}
    {draft && (!reviewable || !editable) && <details open><summary>Unsaved review is kept for its original report revision.</summary>
      {draft.note && <p className="whitespace-pre-wrap">{draft.note}</p>}
      <p>{Object.values(draft.checks).filter(Boolean).length} checklist items selected.</p>
    </details>}
    {reviewable && !readOnly && <fieldset disabled={!editable} className="space-y-2">
      <legend className="font-semibold">Final report review checklist</legend>
      {Object.entries(checks).map(([key, label]) => <label key={key} className="block">
        <input type="checkbox" checked={Boolean(editableDraft?.checks[key as Check])} onChange={event =>
          state.updateDraft({ checks: { ...editableDraft?.checks, [key]: event.target.checked } })} /> {label}</label>)}
      <label className="block">Review note (required for rejection)<textarea className="block w-full rounded border p-1"
        maxLength={2000} value={editableDraft?.note ?? ''} onChange={event => state.updateDraft({ note: event.target.value })} /></label>
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={!Object.keys(checks).every(key => editableDraft?.checks[key as Check])}
          onClick={() => state.decide('acknowledged')}>Acknowledge final report</button>
        <button type="button" disabled={!editableDraft?.note.trim()} onClick={() => state.decide('rejected')}>Reject final report</button>
      </div>
    </fieldset>}
    {draft && <button type="button" disabled={!!state.busy} onClick={state.discard}>Discard unsaved report review</button>}
  </section>;
}
