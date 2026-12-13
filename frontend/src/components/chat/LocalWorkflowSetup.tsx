import type { CapabilityReport } from '../../api/capabilities';

export type LocalHistoryView = 'conversations' | 'workflows';

const control = 'rounded border border-slate-300 px-2.5 py-1 text-sm hover:bg-slate-50 focus-visible:outline focus-visible:outline-blue-700 aria-expanded:bg-blue-50 disabled:opacity-50';

export function LocalWorkflowSetup({ historyView, onHistory, closeHistory, onNew, templatesOpen, onTemplates, retention, checking, knowledgeAvailable,
  modelEligible, imageEligible, toolsAvailable }: {
  historyView: LocalHistoryView | null;
  onHistory: (view: LocalHistoryView) => void;
  closeHistory: () => void;
  onNew: () => void;
  templatesOpen: boolean;
  onTemplates: () => void;
  retention?: CapabilityReport['history_retention'];
  checking: boolean;
  knowledgeAvailable: boolean;
  modelEligible: boolean;
  imageEligible: boolean;
  toolsAvailable: boolean;
}) {
  const showPanel = (panel: string, target?: string) => {
    closeHistory();
    const details = document.getElementById(panel) as HTMLDetailsElement | null;
    if (!details) return;
    details.open = true;
    (target ? document.getElementById(target) : details.querySelector('summary'))?.focus();
  };
  return <section aria-label="Local workflow setup" className="min-w-0 space-y-1.5">
    <nav aria-label="Local work" className="flex flex-wrap items-center gap-2">
      <button type="button" className={control} onClick={onNew}>New task</button>
      <button id="local-templates-entry" type="button" className={control} aria-controls="workflow-template-panel"
        aria-expanded={templatesOpen} onClick={onTemplates}>Templates</button>
      <button id="local-workflows-entry" type="button" className={control} aria-controls="chat-history-drawer"
        aria-expanded={historyView === 'workflows'} onClick={() => onHistory('workflows')}>Workflows</button>
      <button id="local-conversations-entry" type="button" className={control} aria-controls="chat-history-drawer"
        aria-expanded={historyView === 'conversations'} onClick={() => onHistory('conversations')}>Conversations</button>
      {retention === 'durable' && <button id="local-saved-investigations" type="button" className={control} disabled={!knowledgeAvailable}
        aria-controls="saved-investigations-entry" onClick={() => showPanel('local-knowledge-panel', 'saved-investigations-entry')}>
        Saved investigations
      </button>}
    </nav>
    {retention === 'durable' && !knowledgeAvailable && <p className="text-xs text-slate-600">
      Saved investigations are unavailable while local knowledge is offline or unconfirmed.
    </p>}
    <p className="text-xs text-slate-600">Local execution · {retention === 'durable'
      ? 'Durable history on this machine' : retention === 'disposable' ? 'Disposable history for this run' : 'History retention unconfirmed'}</p>
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-slate-700">
      <button type="button" className="underline focus-visible:outline" aria-controls="local-knowledge-panel"
        onClick={() => showPanel('local-knowledge-panel')}>Registered sources</button>
      <button type="button" className="underline focus-visible:outline" aria-controls="models-runtime-panel"
        onClick={() => showPanel('models-runtime-panel')}>Choose local model</button>
      {toolsAvailable && <button type="button" className="underline focus-visible:outline" aria-controls="local-tools-panel"
        onClick={() => showPanel('local-tools-panel')}>Local agent tools</button>}
      <span role="status">{checking ? 'Checking runtime status…' : modelEligible
        ? 'Text model listed and eligible. Inference is checked when used.'
        : toolsAvailable ? 'Text model unavailable or unconfirmed. Supported local tools can run without Ollama.'
          : 'Text model unavailable or unconfirmed.'}</span>
    </div>
    <p className="text-xs text-slate-600">{imageEligible
      ? 'Use Attach image in the composer for an image question.' : 'Image attachments require an eligible local vision model.'}{' '}
      Export availability is checked when exporting an approved local draft.</p>
  </section>;
}
