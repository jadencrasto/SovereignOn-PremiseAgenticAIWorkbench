import React from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import {
  capabilityLabels, describeCapability, localToolLabels, localToolReasons, visibleModelId,
  type Capability, type CapabilityName,
} from '../../api/capabilities';
import { useWorkbench, type CapabilityRequestError } from '../../context/WorkbenchContext';
import type { ActiveTab } from '../../types';

const components = ['ollama', 'planning', 'conversation_persistence'] as const;
const workflows = ['chat', 'multimodal', 'document_rag', 'approval_resume', 'artifact_access', 'code_execution'] as const;
const relatedViews: [ActiveTab, string][] = [
  ['models', 'Local Models'], ['tools', 'Tool Registry'], ['documents', 'Documents'], ['settings', 'Settings'],
];
const localViews = [
  ['models-runtime-panel', 'Models and runtime'], ['local-tools-panel', 'Local agent tools'], ['local-knowledge-panel', 'Local knowledge'],
] as const;

const statusLabels = { available: 'Available', unavailable: 'Unavailable', blocked: 'Blocked', unknown: 'Unknown' };
const unknownLabels: Record<string, string> = {
  inference_check_expired: 'Stale',
  model_identity_changed: 'Recheck required',
  status_pending: 'Pending',
  inference_check_in_progress: 'Pending',
  inference_not_checked: 'Not checked',
  model_check_required: 'Not checked',
  provider_not_checked: 'Not checked',
  prerequisites_observed: 'Not checked',
};
const failureDetails: Record<CapabilityRequestError, string> = {
  timeout: 'The runtime status request timed out. Refresh status to try again.',
  unauthorized: 'The session ended. Sign in again to view runtime status.',
  forbidden: 'This account cannot read runtime status.',
  invalid: 'The backend returned an incomplete or invalid capability report.',
  unreachable: 'The readiness endpoint did not respond with a usable report.',
};

function reported(value?: Capability): value is Capability {
  return !!value && typeof value.reason === 'string' && Object.hasOwn(statusLabels, value.state);
}

function statusLabel(value: Capability) {
  return value.state === 'unknown' && Object.hasOwn(unknownLabels, value.reason)
    ? unknownLabels[value.reason] : statusLabels[value.state];
}

type Row = { name: string; status: string; detail?: string };

function StatusRows({ rows, empty }: { rows: Row[]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-slate-600">{empty}</p>;
  return <dl className="divide-y divide-slate-100">
    {rows.map(row => <div key={row.name} className="grid gap-0.5 py-2 text-sm sm:grid-cols-[minmax(9rem,1fr)_minmax(0,2fr)] sm:gap-3">
      <dt className="font-medium text-slate-900">{row.name}</dt>
      <dd className="text-slate-700">
        <span className="font-semibold">{row.status}</span>
        {row.detail && <span className="block break-words text-xs text-slate-600">{row.detail}</span>}
      </dd>
    </div>)}
  </dl>;
}

export const SystemHealth: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { capabilities, capabilityError, isCheckingHealth, refreshCapabilities, setActiveTab, selectedModel,
    selectedVisionModel } = useWorkbench();
  const local = compact || capabilities?.run_profile === 'local_dev';
  const backend = capabilities?.capabilities?.backend;
  const overall = reported(backend) ? backend.reason === 'startup_complete' && backend.state === 'available' ? 'Ready'
    : backend.reason === 'startup_incomplete' && backend.state === 'unavailable' ? 'Startup incomplete'
      : statusLabel(backend) : isCheckingHealth ? 'Pending' : 'Not confirmed';
  const detail = reported(backend) ? describeCapability(backend)
    : isCheckingHealth ? 'Waiting for the backend to report its readiness.'
      : failureDetails[capabilityError ?? 'unreachable'];

  const textCheck = capabilities?.selected_chat_model;
  const visionCheck = capabilities?.selected_vision_model;
  const isExpired = (record: typeof textCheck, selected?: string) => record?.id === selected &&
    record?.state === 'available' && typeof record.expires_at === 'number' && Number.isFinite(record.expires_at) &&
    record.expires_at <= Date.now() / 1000;
  const staleInference: Capability = { state: 'unknown', reason: 'inference_check_expired' };
  const rowsFor = (keys: readonly CapabilityName[]): Row[] => keys.flatMap(key => {
    const entry = capabilities?.capabilities?.[key];
    if (!reported(entry)) return [];
    const stale = entry.state === 'available' && (key === 'chat' ? isExpired(textCheck, selectedModel)
      : key === 'multimodal' && (isExpired(visionCheck, selectedVisionModel) || (!local && isExpired(textCheck, selectedModel))));
    const value = stale ? staleInference : entry;
    return [{ name: capabilityLabels[key], status: statusLabel(value), detail: describeCapability(value) }];
  });
  const workflowRows = rowsFor(workflows);
  if (reported(visionCheck) && visionCheck.id && visionCheck.id === selectedVisionModel) {
    const value = isExpired(visionCheck, selectedVisionModel) ? staleInference : visionCheck;
    workflowRows.push({ name: local ? 'Vision eligibility' : 'Vision model check', status: statusLabel(value), detail: describeCapability(value) });
  }
  if (typeof capabilities?.local_knowledge?.available === 'boolean') {
    workflowRows.push({ name: 'Local knowledge', status: capabilities.local_knowledge.available ? 'Available' : 'Unavailable',
      detail: 'Bounded lexical retrieval in the local profile.' });
  }
  const defaultModel = visibleModelId(capabilities?.models?.default_chat?.id);
  const embedder = capabilities?.models?.embedding;
  const embeddingListed = embedder?.state === 'available' && embedder.reason === 'model_listed';
  if (reported(embedder)) workflowRows.push({ name: 'Embedding model',
    status: embeddingListed ? 'Listed' : statusLabel(embedder),
    detail: embeddingListed ? 'The configured model was listed. Embedding inference has not been verified.' : describeCapability(embedder) });
  const documents = capabilities?.document_intelligence;
  const offlineVerified = documents?.extraction === 'offline_verified' && documents.reasoning === 'offline_verified' &&
    documents.planning === 'offline_verified';
  const localTools = local ? capabilities?.local_tools?.tools : undefined;

  return <div className={compact ? 'space-y-4 bg-white p-4 text-slate-900' : 'min-h-0 flex-1 space-y-5 overflow-auto bg-white p-6 text-slate-900'}>
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        {!compact && <h1 className="flex items-center gap-2 text-xl font-bold">
          <Activity className="h-5 w-5 text-blue-700" /> Runtime Diagnostics
        </h1>}
        <p className="mt-1 text-sm text-slate-600">Operational status does not certify production readiness or security qualification.</p>
      </div>
      <button type="button" className="rounded-lg border px-3 py-1.5 text-sm focus-visible:outline disabled:opacity-50"
        disabled={isCheckingHealth} onClick={() => void refreshCapabilities()}>
        <RefreshCw className="mr-1 inline h-3 w-3" /> Refresh status
      </button>
    </header>

    <section aria-label="Workbench readiness" className="rounded-lg border border-slate-200 p-3">
      <h2 className="font-semibold">Workbench backend</h2>
      <p role="status" className="mt-1 text-sm">
        <strong>{overall}</strong> <span className="text-slate-700">{detail}</span>
        {capabilities && isCheckingHealth && <span className="block text-xs text-slate-600">Showing the previous report while refreshing.</span>}
      </p>
    </section>

    <nav aria-label="Runtime details" className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-blue-800">
      {local ? localViews.map(([id, label]) => <a key={id} className="underline focus-visible:outline" href={'#' + id}
        onClick={() => {
          const panel = document.getElementById(id) as HTMLDetailsElement | null;
          if (panel) { panel.open = true; panel.querySelector('summary')?.focus(); }
        }}>{label}</a>)
        : relatedViews.map(([tab, label]) => <button key={tab} type="button" className="underline focus-visible:outline"
          onClick={() => setActiveTab(tab)}>{label}</button>)}
    </nav>

    <section aria-label="Runtime components" className="space-y-1">
      <h2 className="font-semibold">Runtime components</h2>
      <StatusRows rows={rowsFor(components)} empty={capabilities ? 'No component status was reported.' : 'No component report is available.'} />
    </section>

    <section aria-label="Capability status" className="space-y-1">
      <h2 className="font-semibold">Capabilities</h2>
      {defaultModel && <p className="break-words text-sm text-slate-600">Configured text model · {defaultModel}</p>}
      <StatusRows rows={workflowRows} empty="No capability status was reported." />
      {localTools ? <div className="text-sm">
        <h3 className="font-semibold">Local tools</h3>
        <StatusRows rows={(Object.keys(localToolLabels) as (keyof typeof localToolLabels)[]).map(name => {
          const reason = localTools[name]?.reason;
          if (reason === 'approval_required' || reason === 'confirmation_required') {
            return { name: localToolLabels[name], status: 'Restricted',
              detail: reason === 'approval_required' ? 'Approval required.' : 'Confirmation required.' };
          }
          return { name: localToolLabels[name], status: reason && Object.hasOwn(localToolReasons, reason) ? localToolReasons[reason] : 'Unknown' };
        })} empty="No local tool status was reported." />
      </div> : <p className="text-sm text-slate-600">{local ? 'Local tool status was not reported.' :
        'Use Tool Registry for individual tool status and restrictions.'}</p>}
    </section>

    <section aria-label="Document workflow details" className="space-y-2 text-sm">
      <h2 className="font-semibold">Document workflows</h2>
      <dl className="space-y-2">
        <div><dt className="font-medium">TXT, CSV and JSON attachments</dt>
          <dd className="text-slate-600">{capabilities?.text_file_understanding === true
            ? 'Request-scoped analysis is enabled for authenticated local chat with a ready model.'
            : capabilities?.text_file_understanding === false ? 'Unavailable in the current chat configuration.' : 'Status unknown.'}</dd></div>
        <div><dt className="font-medium">PDF, DOCX and XLSX</dt>
          <dd className="text-slate-600">{offlineVerified
            ? 'Extraction, source-grounded reasoning and agent planning verified offline.'
            : 'Offline document verification status unknown.'}{documents?.direct_chat === 'blocked' ? ' Direct document chat is blocked.' : ''}</dd></div>
        {documents?.artifact_publication === 'blocked' && <div><dt className="font-medium">Protected artifact publication</dt><dd>Blocked.</dd></div>}
        {documents?.external_browser === 'unverified' && <div><dt className="font-medium">External browser integration</dt><dd>Unverified.</dd></div>}
      </dl>
    </section>
  </div>;
};
