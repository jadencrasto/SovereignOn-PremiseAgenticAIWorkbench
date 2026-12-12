import React from 'react';
import { useWorkbench } from '../../context/WorkbenchContext';
import { Settings, ShieldCheck, Server, HardDrive, Cpu, RefreshCw, Eye } from 'lucide-react';
import { Badge } from '../common/Badge';
import { visibleModelId } from '../../api/capabilities';

export const SettingsView: React.FC = () => {
  const {
    health,
    capabilities,
    isCheckingHealth,
    refreshHealth,
    defaultModel,
    selectedModel,
    setActiveTab,
    documents,
  } = useWorkbench();

  return (
    <div className="flex-1 flex flex-col h-full overflow-y-auto bg-slate-50 p-6 font-sans">
      <div className="max-w-4xl mx-auto w-full space-y-6">
        {/* Header */}
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
              <Settings className="w-5 h-5 text-slate-500" />
              Sovereign System Configuration
            </h1>
            <p className="text-sm text-slate-500 mt-1 max-w-xl">
              Runtime environment parameters, local storage bindings, and model inference connectivity.
            </p>
          </div>

          <button
            onClick={refreshHealth}
            disabled={isCheckingHealth}
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-sm font-medium text-slate-700 shadow-sm transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${isCheckingHealth ? 'animate-spin text-emerald-500' : ''}`} />
            <span>Health Check</span>
          </button>
        </div>

        {/* Backend & Runtime */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <Server className="w-4 h-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-slate-800">Backend Service</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Service Name:</div>
              <div className="text-slate-800 font-semibold">{health?.service || 'sovereign-workbench'}</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Core Version:</div>
              <div className="text-slate-800 font-semibold">v{health?.version || '0.1.0-internal'}</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Environment:</div>
              <div className="text-emerald-600 font-bold uppercase">{health?.environment || 'development'}</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Workbench API path:</div>
              <div className="text-slate-800 font-semibold">/api on this site</div>
            </div>
          </div>
        </div>

        {/* Model Inference Settings */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <Cpu className="w-4 h-4 text-blue-500" />
            <h2 className="text-sm font-semibold text-slate-800">Local Inference Engine</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Ollama runtime</div>
              <button type="button" className="font-medium text-blue-700 underline focus-visible:outline"
                onClick={() => setActiveTab('models')}>Open Local Models</button>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Configured Default Model:</div>
              <div className="text-slate-800 font-semibold [overflow-wrap:anywhere]">{visibleModelId(defaultModel) ?? 'Status unknown'}</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Current Session Model:</div>
              <div className="text-blue-600 font-bold [overflow-wrap:anywhere]">{visibleModelId(selectedModel) ?? 'No model selected'}</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Embedding Model:</div>
              <div className="text-purple-600 font-bold [overflow-wrap:anywhere]">{visibleModelId(capabilities?.models.embedding?.id) ?? 'No model reported'}</div>
            </div>
          </div>
        </div>

        {/* Local Storage & Privacy */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <HardDrive className="w-4 h-4 text-purple-500" />
            <h2 className="text-sm font-semibold text-slate-800">On-Premise Storage Paths</h2>
          </div>

          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between p-4 rounded-lg bg-slate-50 border border-slate-200">
              <div>
                <div className="text-slate-800 font-semibold">ChromaDB Vector Store:</div>
                <div className="text-slate-500 text-xs mt-0.5">data/chromadb (Persistent HNSW Cosine Index)</div>
              </div>
              <Badge variant="purple">{documents.length} docs indexed</Badge>
            </div>

            <div className="flex items-center justify-between p-4 rounded-lg bg-slate-50 border border-slate-200">
              <div>
                <div className="text-slate-800 font-semibold">Document Upload Store:</div>
                <div className="text-slate-500 text-xs mt-0.5">data/uploads/ (Local isolated storage)</div>
              </div>
              <Badge variant="slate">Path Protected</Badge>
            </div>

            <div className="flex items-center justify-between p-4 rounded-lg bg-slate-50 border border-slate-200">
              <div>
                <div className="text-slate-800 font-semibold">Application Logs:</div>
                <div className="text-slate-500 text-xs mt-0.5">data/logs/app.log (Rotating File Handler)</div>
              </div>
              <Badge variant="emerald">Active</Badge>
            </div>

            {/* Phase 5: Image storage */}
            <div className="flex items-center justify-between p-4 rounded-lg bg-slate-50 border border-slate-200">
              <div>
                <div className="text-slate-800 font-semibold">Vision Image Store:</div>
                <div className="text-slate-500 text-xs mt-0.5">data/uploads/images/ (Isolated, UUID-named)</div>
              </div>
              <Badge variant="blue">Path Protected</Badge>
            </div>

            {/* Phase 6: Tasks SQLite DB */}
            <div className="flex items-center justify-between p-4 rounded-lg bg-slate-50 border border-slate-200">
              <div>
                <div className="text-slate-800 font-semibold">Persistent Task &amp; Approval Store:</div>
                <div className="text-slate-500 text-xs mt-0.5">data/tasks/tasks.db (SQLite WAL Mode, Parameterized)</div>
              </div>
              <Badge variant="emerald">Persistent</Badge>
            </div>
          </div>
        </div>

        {/* Phase 5: Multimodal Runtime */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <Eye className="w-4 h-4 text-blue-500" />
            <h2 className="text-sm font-semibold text-slate-800">Multimodal Vision Runtime (Phase 5)</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Vision Model:</div>
              <div className="text-blue-600 font-bold [overflow-wrap:anywhere]">{visibleModelId(capabilities?.models.vision?.id) ?? 'No model reported'}</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Reasoning Model:</div>
              <div className="text-emerald-600 font-bold [overflow-wrap:anywhere]">{visibleModelId(capabilities?.models.image_chat?.id) ?? 'No model reported'}</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Max Image Size:</div>
              <div className="text-slate-800 font-semibold">10 MB</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Supported Formats:</div>
              <div className="text-slate-800 font-semibold">PNG · JPEG · WebP</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Image Processing:</div>
              <div className="text-emerald-600 font-bold">LOCAL ONLY</div>
            </div>

            <div className="p-4 rounded-lg bg-red-50 border border-red-200 space-y-1">
              <div className="text-slate-500 font-medium">External Vision APIs:</div>
              <div className="text-red-600 font-bold">DISABLED</div>
            </div>
          </div>

        </div>

        {/* Phase 6: Planning, Approval & Orchestration */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <Settings className="w-4 h-4 text-amber-500" />
            <h2 className="text-sm font-semibold text-slate-800">Agent Planning &amp; Human Approval (Phase 6)</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Planning Engine:</div>
              <div className="text-emerald-600 font-bold">Deterministic Heuristic + LLM Proposal</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Plan Safety Validation:</div>
              <div className="text-emerald-600 font-bold">PlanValidator (Deterministic Backend)</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Approval Cryptographic Binding:</div>
              <div className="text-sky-600 font-bold">SHA-256 (Task + Step + Tool + Args)</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Approval Timeout:</div>
              <div className="text-slate-800 font-semibold">300 seconds (5 min)</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">High-Risk Approval Gate:</div>
              <div className="text-amber-600 font-bold">MANDATORY (file_write)</div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-slate-500 font-medium">Persistence Engine:</div>
              <div className="text-emerald-600 font-bold">SQLite WAL (Survives Restarts)</div>
            </div>
          </div>

          <p className="text-xs text-slate-500 leading-relaxed">
            Policy: The model proposing an action does not authorize the action. All mutating operations require human approval before execution.
          </p>
        </div>

        {/* Security & Sovereignty Policy */}
        <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50 text-sm space-y-2 shadow-sm">
          <div className="flex items-center gap-2 font-bold text-emerald-700">
            <ShieldCheck className="w-5 h-5" />
            <span>Sovereignty Audit Declaration</span>
          </div>
          <p className="text-emerald-900 leading-relaxed">
            This workbench instance is operating in <strong>Sovereign Local Mode</strong>. All user queries, embeddings, vector similarity queries, and agent completions execute on this hardware without transmitting packets to external LLM providers or cloud databases.
          </p>
        </div>
      </div>
    </div>
  );
};
