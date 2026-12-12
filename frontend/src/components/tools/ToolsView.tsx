import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Wrench } from 'lucide-react';
import { Badge } from '../common/Badge';
import { fetchTools, objectRecord } from '../../api/tools';
import { ApiError } from '../../api/client';
import { capabilityLabels, describeCapability, localToolLabels, localToolReasons, type CapabilityReport } from '../../api/capabilities';
import { useWorkbench } from '../../context/WorkbenchContext';
import type { ToolInfo } from '../../types';

const publicBlockedReasons = new Set([
  'Artifact verification is unavailable.',
  'Verified artifact generation is unavailable.',
]);

const fieldTypes = new Set(['string', 'integer', 'number', 'boolean', 'array', 'object', 'null']);

function displayType(schema: Record<string, unknown>) {
  const alternatives = Array.isArray(schema.anyOf) ? schema.anyOf : [schema];
  const types = alternatives.map(entry => objectRecord(entry)?.type)
    .filter((type): type is string => typeof type === 'string' && fieldTypes.has(type));
  return types.length === alternatives.length && types.length ? types.join(' or ') : 'Type not summarized';
}

function ToolInputs({ schema }: { schema?: ToolInfo['input_schema'] }) {
  const properties = objectRecord(schema?.properties);
  if (!properties) return <p className="text-sm text-slate-600">Input requirements were not reported.</p>;
  const entries = Object.entries(properties);
  const required = schema?.required === undefined ? []
    : Array.isArray(schema.required) && schema.required.every(name => typeof name === 'string')
      ? schema.required as string[] : undefined;
  return <details className="rounded-lg bg-slate-50 p-3">
    <summary className="cursor-pointer text-sm font-medium text-slate-800 focus-visible:outline">Input requirements</summary>
    {entries.length === 0 ? <p className="mt-2 text-sm text-slate-600">The schema lists no named inputs.</p>
      : <dl className="mt-2 space-y-2 text-sm">
        {entries.map(([name, value]) => {
          const field = objectRecord(value);
          return <div className="break-words" key={name}>
            <dt className="font-mono text-xs font-semibold text-blue-900">{name}</dt>
            <dd className="text-xs text-slate-600">
              {field ? displayType(field) : 'Type not summarized'} · {required
                ? required.includes(name) ? 'Required' : 'Optional' : 'Requirement unknown'}
            </dd>
            {typeof field?.description === 'string' && <dd className="text-slate-700">{field.description}</dd>}
          </div>;
        })}
      </dl>}
  </details>;
}

function ToolCard({ tool, approvalBlocked }: { tool: ToolInfo; approvalBlocked: boolean }) {
  const blocked = tool.availability === 'blocked';
  const disabled = tool.availability === 'disabled' || tool.enabled === false;
  const restricted = tool.requires_approval === true || tool.requires_confirmation === true;
  const status = blocked ? 'Unavailable' : disabled ? 'Disabled' : restricted ? 'Restricted' : 'Availability unknown';
  const explanation = blocked ? publicBlockedReasons.has(tool.availability_reason ?? '') ? tool.availability_reason
    : 'The registry reports a runtime restriction.'
    : disabled ? 'This tool is disabled in the registry.'
      : tool.requires_approval && approvalBlocked ? 'Task approval and resume are currently blocked.'
        : restricted ? 'The tool has a configured gate. Eligibility is checked when the agent requests it.'
          : 'The inventory does not report whether this tool can run for the current request.';
  return <li className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 className="break-all font-mono text-sm font-semibold text-slate-900">{tool.name}</h2>
        {tool.category && <p className="break-words text-xs text-slate-600">{tool.category}</p>}
      </div>
      <Badge variant={status === 'Restricted' ? 'amber' : 'slate'}>{status}</Badge>
    </div>
    <p className="break-words text-sm text-slate-700">{tool.description ?? 'Purpose was not reported.'}</p>
    <p className="text-sm text-slate-600">{explanation}</p>
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium text-slate-700" aria-label="Configured tool policy">
      <li>{tool.read_only === true ? 'Read-only' : tool.read_only === false ? 'Mutating' : 'Side effects not reported'}</li>
      <li>{tool.risk_level ? tool.risk_level[0].toUpperCase() + tool.risk_level.slice(1) + ' risk' : 'Risk not reported'}</li>
      <li>{tool.requires_approval === true ? 'Approval required' : tool.requires_approval === false
        ? 'No tool-specific approval required' : 'Approval requirement not reported'}</li>
      <li>{tool.requires_confirmation === true ? 'Confirmation required' : tool.requires_confirmation === false
        ? 'No tool-specific confirmation required' : 'Confirmation requirement not reported'}</li>
    </ul>
    <ToolInputs schema={tool.input_schema} />
  </li>;
}

type Inventory =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; tools: ToolInfo[] };

function registryError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Your session ended. Sign in again to view the tool registry.';
    if (error.status === 403) return 'Your account cannot view the tool registry.';
    if (error.status === 404) return 'The tool registry is unavailable in this runtime.';
  }
  if (error instanceof Error && error.name === 'TimeoutError') return 'The tool registry request timed out. Try refreshing.';
  return 'The tool registry could not be loaded. Try refreshing.';
}

function RegisteredToolInventory({ capabilities }: { capabilities: CapabilityReport['capabilities'] }) {
  const [inventory, setInventory] = useState<Inventory>({ state: 'loading' });
  const activeRequest = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    setInventory({ state: 'loading' });
    try {
      const report = await fetchTools(controller.signal);
      if (!controller.signal.aborted) setInventory({ state: 'ready', tools: report.tools });
    } catch (error) {
      if (!controller.signal.aborted) setInventory({ state: 'error', message: registryError(error) });
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => activeRequest.current?.abort();
  }, [refresh]);

  const restrictions = (['document_rag', 'code_execution'] as const).filter(name => capabilities[name]?.state === 'blocked');

  return <>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900">
          <Wrench className="h-5 w-5 text-blue-700" /> Agent Tool Registry
        </h1>
        <p className="mt-1 text-sm text-slate-600">Registered tools and their configured policy. Agent requests are checked against current capabilities and permissions.</p>
      </div>
      <button type="button" disabled={inventory.state === 'loading'} onClick={() => void refresh()}
        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline disabled:opacity-50">
        Refresh registry
      </button>
    </div>
    {!!restrictions.length && <section aria-label="Runtime restrictions" className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700">
      <h2 className="font-semibold">Runtime restrictions</h2>
      <ul className="mt-1 space-y-1">
        {restrictions.map(name => <li key={name}>{capabilityLabels[name]} is blocked. {describeCapability(capabilities[name])}</li>)}
      </ul>
    </section>}
    {inventory.state === 'loading' && <p role="status">Loading tool registry…</p>}
    {inventory.state === 'error' && <p role="alert" className="text-rose-800">{inventory.message}</p>}
    {inventory.state === 'ready' && (inventory.tools.length
      ? <ul aria-label="Registered tools" className="grid gap-3 lg:grid-cols-2">
        {inventory.tools.map(tool => <ToolCard key={tool.name} tool={tool}
          approvalBlocked={capabilities.approval_resume?.state === 'blocked'} />)}
      </ul>
      : <p role="status">The registry reports no registered tools.</p>)}
  </>;
}

function LocalToolInventory({ localTools, checking, refresh }: {
  localTools?: CapabilityReport['local_tools']; checking: boolean; refresh: () => void;
}) {
  return <section aria-label="Local tool capabilities" className="space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <p className="text-sm text-slate-700">When a tool is available, ask Chat to calculate an expression or convert a value between compatible units. The agent selects the tool and the backend validates each request.</p>
      <button type="button" disabled={checking} onClick={refresh}
        className="text-sm text-blue-800 underline focus-visible:outline disabled:opacity-50">Refresh local tool status</button>
    </div>
    {checking && <p role="status" className="text-sm text-slate-700">Checking local tool availability…</p>}
    {!localTools && !checking && <p role="status" className="text-sm text-slate-700">The runtime has not reported local tool availability.</p>}
    {localTools && !checking && <ul className="grid gap-2 sm:grid-cols-2">
      {(Object.keys(localToolLabels) as (keyof typeof localToolLabels)[]).map(name => {
        const tool = localTools.tools?.[name];
        return <li key={name} className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
          <h3 className="font-semibold">{localToolLabels[name]}</h3>
          <p className="text-slate-700">{tool?.available === true && tool.reason === 'available' && tool.requires_approval === false ? 'Available to the agent'
            : tool && Object.hasOwn(localToolReasons, tool.reason) && tool.reason !== 'available'
              ? localToolReasons[tool.reason] : 'Availability unknown'}</p>
          {tool?.requires_approval && tool.reason !== 'approval_required' && <p className="text-xs text-slate-600">Approval required</p>}
        </li>;
      })}
    </ul>}
  </section>;
}

export const ToolsView: React.FC<{ local?: boolean }> = ({ local = false }) => {
  const { capabilities, runProfile, isCheckingHealth, refreshCapabilities } = useWorkbench();
  if (local || (runProfile ?? capabilities?.run_profile) === 'local_dev') {
    return <div className="bg-slate-50 p-3"><LocalToolInventory localTools={capabilities?.local_tools}
      checking={isCheckingHealth} refresh={() => void refreshCapabilities()} /></div>;
  }
  return <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50 p-6 text-slate-900">
    <div className="mx-auto max-w-5xl space-y-4">
      {capabilities ? <RegisteredToolInventory capabilities={capabilities.capabilities} />
        : <p role="status">{isCheckingHealth ? 'Waiting for the runtime before loading the tool registry…'
          : 'The runtime status could not be confirmed. Tool availability is unknown.'}</p>}
    </div>
  </div>;
};
