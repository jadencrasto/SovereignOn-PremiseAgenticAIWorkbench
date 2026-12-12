import type { ReactNode } from 'react';

type EvidenceRow = {
  key: string;
  label: string;
  identity: string;
  digests: string;
  state: 'Current' | 'Stale or unavailable' | 'Unconfirmed';
  note?: string;
  passage?: ReactNode;
};
type FindingRow = { key: number; label: string; explanation: string; uncertainty: string; review?: string };
export type ReportCheck = 'overview' | 'observations' | 'evidence' | 'findings' | 'missing' | 'questions' | 'resolution' | 'template' | 'conclusion';
export type ReportProps = {
  title: string;
  status: string;
  generatedAt?: string;
  checking: boolean;
  verificationFailed: boolean;
  evidenceInvalidated: boolean;
  overview: [string, string | undefined][];
  observations: [string, string | undefined][];
  notes: [string, string | undefined][];
  evidence: EvidenceRow[];
  findings: FindingRow[];
  findingsWithheld: boolean;
  missing: string[];
  questions: string[];
  timeline?: ReactNode;
  timelineInvalidated: boolean;
  timelineEvidenceUnavailable: boolean;
  templateDetails?: ReactNode;
  templateReviewApplicable: boolean;
  templateEvidenceIssue: boolean;
  conclusionDetails?: ReactNode;
  conclusionEvidenceIssue: boolean;
  checks: Partial<Record<ReportCheck, boolean>>;
  onCheck: (key: ReportCheck, checked: boolean) => void;
  onBack: () => void;
  onRevalidate: () => void;
  onRegenerate: () => void;
};

function ReportFields({ fields }: { fields: ReportProps['overview'] }) {
  return <dl className="grid gap-2 sm:grid-cols-2">
    {fields.map(([label, value]) => <div key={label} className="min-w-0">
      <dt className="font-medium">{label}</dt>
      <dd className="whitespace-pre-wrap break-words">{value?.trim() ? value : 'Unknown'}</dd>
    </div>)}
  </dl>;
}

export function reportReviewState(props: ReportProps) {
  const current = props.evidence.filter(row => row.state === 'Current').length;
  const stale = props.evidence.filter(row => row.state === 'Stale or unavailable').length;
  const needsAttention = current !== props.evidence.length || props.findingsWithheld || props.evidenceInvalidated ||
    props.timelineEvidenceUnavailable || props.timelineInvalidated || props.templateEvidenceIssue || props.conclusionEvidenceIssue;
  const checklist: [ReportCheck, string, boolean][] = [
    ['overview', 'Reported equipment and problem reviewed', true],
    ['observations', 'Reported observations reviewed', true],
    ['evidence', 'Evidence excerpts and source locators checked', props.evidence.length > 0],
    ['findings', 'AI-assisted findings reviewed', props.findings.length > 0 || props.findingsWithheld],
    ['missing', 'Missing information acknowledged', props.missing.length > 0],
    ['questions', 'Follow-up questions considered', props.questions.length > 0],
    ['resolution', 'Evidence availability checked and any issues resolved', props.evidence.length > 0],
    ['template', 'Equipment template entries and associations reviewed', props.templateReviewApplicable],
    ['conclusion', 'Investigator conclusions and follow-up actions reviewed', Boolean(props.conclusionDetails)],
  ];
  const applicableChecks = checklist.filter(([, , applicable]) => applicable);
  const checked = needsAttention ? 0 : applicableChecks.filter(([key]) => props.checks[key]).length;
  const reviewStatus = props.checking ? 'Checking evidence' : needsAttention ? 'Needs attention' :
    checked === applicableChecks.length ? 'Reviewed' : checked > 0 ? 'Review in progress' : 'Draft';
  return { applicableChecks, checked, current, stale, needsAttention, reviewStatus };
}

export function InvestigationReport(props: ReportProps) {
  const { applicableChecks, current, stale, needsAttention, reviewStatus } = reportReviewState(props);
  const unreviewed = props.findings.filter(item => !item.review).length;
  const unresolved = props.findings.filter(item => item.review === 'Needs further investigation' || item.label === 'Context needed').length;
  return <article aria-label="Maintenance Investigation Report" className="space-y-4 bg-white p-3 text-slate-700">
    {props.evidenceInvalidated && <p role="status">An evidence check invalidated this preview. Resolve the evidence issue and regenerate the report before reviewing it.</p>}
    <div className="flex flex-wrap gap-3">
      <button type="button" className="underline" onClick={props.onBack}>
        {props.checking ? 'Cancel report generation' : 'Return to investigation'}
      </button>
      <button type="button" className="underline" onClick={props.onRegenerate}>Regenerate report</button>
    </div>
    <header>
      <p className="font-medium">Maintenance Investigation Report</p>
      <h3 className="break-words text-base font-semibold">{props.title}</h3>
      {props.generatedAt && <p>Report generated · <time dateTime={props.generatedAt}>{new Date(props.generatedAt).toLocaleString()}</time></p>}
      <p role="status">Report review status · {reviewStatus}</p>
      <p>Temporary preview for human review. Export is unavailable.</p>
    </header>
    {props.checking ? <p role="status">Revalidating exact investigation evidence…</p> : <>
      <section className="space-y-2 border-t pt-2">
        <h4 className="font-semibold">Report overview</h4>
        <p>Investigation status · {props.status}</p>
        <ReportFields fields={props.overview} />
      </section>
      <section className="space-y-2 border-t pt-2">
        <h4 className="font-semibold">Reported observations</h4>
        <p>User-reported information remains unverified.</p>
        <ReportFields fields={props.observations} />
        {!!props.notes.length && <ReportFields fields={props.notes} />}
      </section>
      {props.templateDetails}
      {props.templateEvidenceIssue && <p role="status">Template evidence changed or could not be confirmed. Revalidate or correct the associations, then regenerate the report.</p>}
      {props.timeline && <section className="space-y-2 border-t pt-2">
        <h4 className="font-semibold">Maintenance event timeline</h4>
        {props.timelineInvalidated && <p role="status">Timeline evidence changed or could not be confirmed. Regenerate the report after revalidating or correcting the linked evidence.</p>}
        {props.timeline}
      </section>}
      <section className="space-y-2 border-t pt-2">
        <h4 className="font-semibold">Investigation evidence</h4>
        {props.verificationFailed && <p role="alert">Evidence verification failed. Unconfirmed excerpts are withheld.</p>}
        {current > 0 && <p>Current passages were verified at the last check.</p>}
        {!props.evidence.length && <p>No evidence passages were selected.</p>}
        {props.evidence.map(row => <div key={row.key} className="break-words rounded border p-2">
          <p className="font-medium">{row.label} · {row.state}</p>
          <p className="break-all">{row.identity}</p>
          <p className="break-all">{row.digests}</p>
          {row.passage || <p>The original reference is retained. Its excerpt is withheld.</p>}
          {row.note?.trim() && <p className="whitespace-pre-wrap">Investigator relevance note · {row.note}</p>}
        </div>)}
        {!!props.evidence.length && <button type="button" className="underline" onClick={props.onRevalidate}>Revalidate evidence</button>}
      </section>
      {(props.findings.length > 0 || props.findingsWithheld) && <section className="space-y-2 border-t pt-2">
        <h4 className="font-semibold">AI-assisted findings</h4>
        <p>Unverified findings for qualified human review. Use the full approved site procedure.</p>
        {props.findingsWithheld && <p role="status">Findings are withheld. Return to the investigation and run a new analysis with current evidence to include findings in a regenerated report.</p>}
        {props.findings.map(item => <div key={item.key} className="rounded border p-2">
          <p className="font-semibold">{item.label} · Evidence {item.key}</p>
          <p>{item.explanation}</p>
          <p>{item.uncertainty}</p>
          <p>Human review · {item.review || 'Unreviewed'}</p>
        </div>)}
      </section>}
      {props.missing.length > 0 && <section className="space-y-1 border-t pt-2">
        <h4 className="font-semibold">Missing information</h4>
        <ul className="list-disc whitespace-pre-wrap break-words pl-4">{props.missing.map(item => <li key={item}>{item}</li>)}</ul>
      </section>}
      {props.questions.length > 0 && <section className="space-y-1 border-t pt-2">
        <h4 className="font-semibold">Follow-up questions</h4>
        <ul className="list-disc pl-4">{props.questions.map(question => <li key={question}>{question}</li>)}</ul>
      </section>}
      {props.conclusionDetails && <section className="space-y-2 border-t pt-2">
        <h4 className="font-semibold">Conclusion and Actions</h4>
        {props.conclusionEvidenceIssue && <p role="status">Conclusion evidence requires attention. Revalidate or correct links and regenerate the report.</p>}
        {props.conclusionDetails}
      </section>}
      <fieldset disabled={needsAttention} className="space-y-2 border-t pt-2">
        <legend className="font-semibold">Report review checklist</legend>
        <p>These acknowledgements record your review. They grant no maintenance or operational authority.</p>
        {needsAttention && <p>Revalidate the evidence or return to the investigation to correct the selection. Regenerate the report after making corrections.</p>}
        {applicableChecks.map(([key, label]) => <label key={key} className="flex items-start gap-2">
          <input type="checkbox" checked={!needsAttention && Boolean(props.checks[key])}
            onChange={event => props.onCheck(key, event.currentTarget.checked)} />
          {label}
        </label>)}
      </fieldset>
      <section className="space-y-1 border-t pt-2">
        <h4 className="font-semibold">Investigation summary</h4>
        <p>{props.status} · {props.evidence.length} selected · {current} current · {stale} stale or unavailable · {props.evidence.length - current - stale} unconfirmed</p>
        {props.findings.length > 0 && <p>{props.findings.length} AI-assisted findings · {unreviewed} unreviewed · {unresolved} flagged for further investigation or context</p>}
        {!props.findings.length && !props.findingsWithheld && <p>No verified analysis output was available for this preview.</p>}
        <p>Investigation status records review progress only and grants no operational approval.</p>
      </section>
    </>}
  </article>;
}
