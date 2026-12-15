import React from 'react';
import { Cpu } from 'lucide-react';
import { capabilityFor, chatDisabled, describeCapability, modelInventoryKey, visibleModelId, type Capability } from '../../api/capabilities';
import { useWorkbench } from '../../context/WorkbenchContext';

const roles = [
  ['default_chat', 'Default text chat'], ['image_chat', 'Image reasoning'],
  ['vision', 'Vision'], ['embedding', 'Embeddings'],
] as const;

const control = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline focus-visible:outline-blue-600 disabled:opacity-50';
const pending: Capability = { state: 'unknown', reason: 'status_pending' };

export const ModelScanner: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { capabilities, isBackendConnected, isCheckingHealth,
    refreshModels, selectedModel = '', setSelectedModel, checkSelectedModel,
    selectedVisionModel = '', setSelectedVisionModel, checkSelectedVision } = useWorkbench();
  const local = capabilities?.run_profile === 'local_dev' || compact;
  const ollama = capabilityFor(capabilities, 'ollama', !isCheckingHealth);
  const observed = ollama.state === 'available' && ollama.reason === 'inventory_observed';
  const installed = observed ? (capabilities?.installed_models ?? []).map(name => `ollama/${name}`).filter(visibleModelId) : [];
  const installedKeys = new Set(installed.map(modelInventoryKey));
  const optionIds = (ids?: string[]) => (ids ?? []).filter(id => visibleModelId(id) && installedKeys.has(modelInventoryKey(id)));
  const chatModels = optionIds(capabilities?.chat_models);
  const visionModels = optionIds(capabilities?.vision_models);
  const configured = roles.map(([key, label]) => ({ label, id: visibleModelId(capabilities?.models[key]?.id) }));
  const inventory = new Map<string, string>();
  for (const candidate of [...installed, ...configured.map(({ id }) => id), selectedModel, selectedVisionModel]) {
    const id = visibleModelId(candidate);
    if (id && !inventory.has(modelInventoryKey(id))) inventory.set(modelInventoryKey(id), id);
  }

  const selectedStatus = (vision: boolean): Capability => {
    const selected = vision ? selectedVisionModel : selectedModel;
    const record = vision ? capabilities?.selected_vision_model : capabilities?.selected_chat_model;
    if (!capabilities) return capabilityFor(capabilities, vision ? 'multimodal' : 'chat', !isCheckingHealth);
    if (!selected || record?.id !== selected) return { state: 'unknown', reason: 'inference_not_checked' };
    if (record.state === 'available' && !local && typeof record.expires_at === 'number' &&
        record.expires_at <= Date.now() / 1000) return { state: 'unknown', reason: 'inference_check_expired' };
    if (record.state === 'available' && (!observed || !installedKeys.has(modelInventoryKey(selected)) ||
        (local ? record.reason !== 'model_listed' || record.identity_evidence !== 'provider_digest'
          : record.reason !== 'inference_verified' || !Number.isFinite(record.expires_at) ||
            (vision && record.identity_evidence !== 'provider_digest')))) return pending;
    return record;
  };
  const configuredEmbedding = capabilities?.models.embedding;
  const embeddingStatus = configuredEmbedding?.state === 'available' && configuredEmbedding.reason === 'model_listed'
    ? 'Model listed. Embedding inference is unverified.'
    : configuredEmbedding ? describeCapability(configuredEmbedding) : describeCapability(pending);
  const imageChat = capabilityFor(capabilities, 'multimodal', !isCheckingHealth);
  const runtime = (status: Capability) => status.state === 'available' && local
    ? 'Eligible from inventory. Inference is checked when used.' : describeCapability(status);
  const textStatus = selectedStatus(false);
  const visionStatus = selectedStatus(true);
  const serviceStatus = observed ? 'Responded to inventory check' : ollama.reason === 'invalid_model_inventory'
    ? 'Responded with invalid inventory' : ollama.state === 'blocked' ? 'Check blocked'
      : ollama.state === 'unavailable' ? 'Inventory unavailable' : 'Awaiting successful check';
  const picker = (kind: 'chat' | 'vision', ids: string[], selected: string, selectModel: (id: string) => void,
    check: () => Promise<void>) => {
    const value = ids.find(id => modelInventoryKey(id) === modelInventoryKey(selected)) ?? '';
    const enabled = isBackendConnected && observed && !isCheckingHealth && ids.length > 0;
    const id = `${kind}-model`;
    return <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-semibold">{kind === 'chat' ? 'Text chat model' : 'Image understanding model'}</label>
      <div className="flex flex-wrap gap-2">
        <select id={id} className={`${control} min-w-0 max-w-full`} value={value} disabled={!enabled}
          onChange={event => { if (enabled && ids.includes(event.target.value)) selectModel(event.target.value); }}>
          <option value="" disabled>Choose an installed {kind === 'chat' ? 'chat' : 'vision'} model</option>
          {ids.map(option => <option key={option} value={option}>{option}</option>)}
        </select>
        {!local && <button type="button" className={control} disabled={!enabled || !value}
          onClick={() => void check()}>Check {kind === 'chat' ? 'chat' : 'vision'} inference</button>}
      </div>
    </div>;
  };

  return (
    <div className={`space-y-4 bg-slate-50 text-slate-900 ${compact ? 'p-3' : 'min-h-0 flex-1 overflow-y-auto p-6'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold">
            <Cpu className="w-5 h-5 text-blue-600" /> Local model inventory
          </h1>
          <p role="status" className="mt-1 text-sm text-slate-600">{isCheckingHealth
            ? capabilities ? 'Refreshing runtime status…' : 'Loading runtime status…' : describeCapability(ollama)}</p>
        </div>
        <button type="button" className="rounded-lg bg-blue-700 px-4 py-2 text-sm text-white focus-visible:outline disabled:opacity-50"
          onClick={() => void refreshModels()}
          disabled={!isBackendConnected || isCheckingHealth || ollama.state === 'blocked'}>
          Check Ollama
        </button>
      </div>
      <section aria-label="Model runtime status" className="rounded-xl border border-slate-200 bg-white p-4">
        <dl className="grid gap-4 text-sm sm:grid-cols-2 xl:grid-cols-4">
          <div><dt className="font-semibold">Ollama service</dt><dd>{serviceStatus}</dd>
            <dd className="text-xs text-slate-600">{observed ? `${installed.length} installed models reported` : 'Installed inventory unconfirmed'}</dd></div>
          <div><dt className="font-semibold">Text inference</dt><dd className="break-all">{visibleModelId(selectedModel) ?? 'No selection'}</dd>
            <dd className="text-xs text-slate-600">{runtime(textStatus)}</dd>
            {textStatus.state === 'available' && textStatus.reason === 'inference_verified' &&
              capabilities?.selected_chat_model?.identity_evidence === 'unavailable' &&
              <dd className="text-xs text-slate-600">Model digest unavailable. Weight changes may go undetected.</dd>}</div>
          <div><dt className="font-semibold">Vision inference</dt><dd className="break-all">{visibleModelId(selectedVisionModel) ?? 'No selection'}</dd>
            <dd className="text-xs text-slate-600">{runtime(visionStatus)}</dd></div>
          <div><dt className="font-semibold">Embeddings</dt><dd className="break-all">{visibleModelId(configuredEmbedding?.id) ?? 'No model reported'}</dd>
            <dd className="text-xs text-slate-600">{embeddingStatus}</dd></div>
        </dl>
        {local && <p className="mt-3 text-xs text-slate-600">
          Local Registered Sources uses lexical retrieval without an embedding model. An embedding model listed in Ollama
          confirms inventory only. Vector retrieval is a separate standard-profile path. Protected RAG remains restricted.
        </p>}
        <p className="mt-3 text-xs text-slate-600">Image chat readiness · {imageChat.state === 'available' &&
          chatDisabled(capabilities, true, selectedVisionModel) ? 'Awaiting a current check for the selected model.' : runtime(imageChat)}</p>
      </section>
      <section aria-label="Workbench model selection" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <p className="text-sm text-slate-600">Selections apply to this workbench session. Configured roles are read from backend settings at startup.</p>
        <div className="grid gap-4 md:grid-cols-2">
          {picker('chat', chatModels, selectedModel, setSelectedModel, checkSelectedModel)}
          {picker('vision', visionModels, selectedVisionModel, setSelectedVisionModel, checkSelectedVision)}
        </div>
      </section>
      <section aria-label="Installed and configured models" className="space-y-2">
        <h2 className="font-semibold">Installed and configured models</h2>
        {observed && !installed.length && <p className="text-sm text-slate-600">Ollama reported no installed models.</p>}
        {observed && !!installed.length && !chatModels.length && <p className="text-sm text-slate-600">No installed model is configured for chat.</p>}
        {!!inventory.size && <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {[...inventory].map(([key, id]) => {
            const provider = id.split('/')[0];
            const listed = installedKeys.has(key);
            const matchedRoles = configured.filter(role => role.id && modelInventoryKey(role.id) === key);
            const supported = [chatModels.some(model => modelInventoryKey(model) === key) && 'Text chat',
              visionModels.some(model => modelInventoryKey(model) === key) && 'Vision',
              matchedRoles.some(({ label }) => label === 'Embeddings') && 'Embeddings (configured role)'].filter(Boolean);
            const chat = key === modelInventoryKey(selectedModel || '');
            const vision = key === modelInventoryKey(selectedVisionModel || '');
            return <li key={key} className="min-w-0 space-y-1 rounded-lg border border-slate-200 bg-white p-3 text-sm">
              <h3 className="break-all font-semibold">{id}</h3>
              <p>{provider === 'ollama' ? 'Ollama' : provider} · {listed ? 'Installed' : provider !== 'ollama'
                ? 'Provider outside this inventory' : observed ? 'Not installed in reported inventory' : 'Installation unconfirmed'}</p>
              {!!matchedRoles.length && <p>Configured roles · {matchedRoles.map(({ label }) => label).join(', ')}</p>}
              <p className="text-xs text-slate-600">{supported.length ? `Known capabilities · ${supported.join(', ')}` : 'Capability metadata unavailable'}</p>
              {chat && <p className="text-xs text-blue-800">Selected for text chat · {runtime(textStatus)}</p>}
              {vision && <p className="text-xs text-blue-800">Selected for vision · {runtime(visionStatus)}</p>}
            </li>;
          })}
        </ul>}
      </section>
    </div>
  );
};
