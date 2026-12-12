/**
 * frontend/src/components/layout/StatusBar.tsx
 * --------------------------------------------
 * Industrial Hardware Readout Strip (White & Light Blue Style)
 */

import { sessionFetch } from '../../api/client';
import React, { useState, useEffect, useRef } from 'react';
import { useWorkbench } from '../../context/WorkbenchContext';
import { capabilityFor } from '../../api/capabilities';
import { RefreshCw } from 'lucide-react';

interface HardwareTelemetry {
  status: string;
  cpu_percent: number;
  ram_total_mb: number;
  ram_used_mb: number;
  ram_percent: number;
  gpu_available: boolean;
  gpu_name: string;
  gpu_vram_total_mb: number;
  gpu_vram_used_mb: number;
  gpu_vram_free_mb: number;
  gpu_utilization_pct: number;
  telemetry_source: string;
  active_loaded_models: string[];
  last_allocation_decision?: {
    model: string;
    target_device: string;
    reason: string;
  } | null;
}

export const StatusBar: React.FC = () => {
  const {
    isBackendConnected,
    isCheckingHealth,
    refreshHealth,
    health,
    selectedModel,
    capabilities,
    runProfile,
  } = useWorkbench();
  const local = (runProfile ?? capabilities?.run_profile) === 'local_dev';
  const pollHardware = capabilities !== null && !local;
  const knowledge = capabilities?.local_knowledge;
  const localKnowledgeAvailable = knowledge?.available === true && knowledge.mode === 'bounded_lexical';

  const [hw, setHw] = useState<HardwareTelemetry | null>(null);

  const fetchHardware = useRef<() => void>(() => {});

  useEffect(() => {
    setHw(null);
    if (!pollHardware) return;
    const controller = new AbortController();
    let active = true;
    const refresh = async () => {
      if (!active) return;
      try {
        const res = await sessionFetch('/api/hardware/status', { signal: controller.signal });
        if (res.ok) {
          const data = await res.json();
          if (active) setHw(data);
        }
      } catch {}
    };
    fetchHardware.current = refresh;
    void refresh();
    const timer = setInterval(refresh, 4000);
    return () => {
      active = false;
      clearInterval(timer);
      controller.abort();
      fetchHardware.current = () => {};
    };
  }, [pollHardware]);

  return (
    <footer className="h-10 bg-white border-t-2 border-[#cbd5e1] px-5 flex items-center justify-between text-[11px] font-mono select-none shrink-0 overflow-x-auto text-[#0f172a]">
      {/* Left Block */}
      <div className="flex items-center gap-2.5 shrink-0 font-bold">
        {/* Core Sovereignty Tag */}
        <div className="flex items-center gap-1.5 px-2.5 py-1 bg-blue-50 border border-blue-200 shadow-sm rounded-sm">
          <span className={`w-2 h-2 rounded-full ${isBackendConnected ? 'bg-emerald-500' : 'bg-red-500'}`} />
          <span className={isBackendConnected ? 'text-blue-700' : 'text-red-600'}>
            {isBackendConnected ? 'BACKEND READY' : isCheckingHealth ? 'CHECKING' : 'BACKEND UNAVAILABLE'}
          </span>
          <button
            onClick={() => {
              refreshHealth();
              fetchHardware.current();
            }}
            title="Refresh hardware readout"
            className="ml-1 text-slate-400 hover:text-blue-600 transition-colors"
            disabled={isCheckingHealth}
          >
            <RefreshCw className={`w-3 h-3 ${isCheckingHealth ? 'animate-spin text-blue-600' : ''}`} />
          </button>
        </div>

        {/* Hardware VRAM readout */}
        {hw && hw.gpu_available ? (
          <div className="flex items-center gap-1.5 px-2.5 py-1 bg-slate-50 border border-slate-200 text-slate-700 shadow-sm rounded-sm">
            <span className="text-slate-500">VRAM:</span>
            <span className="text-blue-600">
              {(hw.gpu_vram_used_mb / 1024).toFixed(1)}/{(hw.gpu_vram_total_mb / 1024).toFixed(1)}GB
            </span>
            <span className="text-slate-500">({hw.gpu_utilization_pct.toFixed(0)}% GPU)</span>
          </div>
        ) : hw ? (
          <div className="flex items-center gap-1.5 px-2.5 py-1 bg-slate-50 border border-slate-200 text-slate-700 shadow-sm rounded-sm">
            <span className="text-slate-500">RAM:</span>
            <span className="text-slate-900 font-bold">
              {(hw.ram_used_mb / 1024).toFixed(1)}/{(hw.ram_total_mb / 1024).toFixed(1)}GB
            </span>
          </div>
        ) : null}

        {/* Active Model */}
        <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 bg-slate-50 border border-slate-200 text-slate-700 shadow-sm rounded-sm">
          <span className="text-slate-500">MODEL:</span>
          <span className="text-blue-600 uppercase">
            {hw?.active_loaded_models && hw.active_loaded_models.length > 0
              ? hw.active_loaded_models[0]
              : selectedModel || health?.default_model || 'UNKNOWN'}
          </span>
        </div>

        {/* Local Vector Chunks */}
        <div className="hidden md:flex items-center gap-1.5 px-2.5 py-1 bg-slate-50 border border-slate-200 text-slate-700 shadow-sm rounded-sm">
          <span className="text-slate-500">{local ? 'LOCAL_KB:' : 'KB_INDEX:'}</span>
          <span className="text-slate-600">
            {local
              ? localKnowledgeAvailable ? 'AVAILABLE · BOUNDED_LEXICAL' : 'UNAVAILABLE'
              : capabilityFor(capabilities, 'document_rag').state.toUpperCase()}
          </span>
        </div>
      </div>

      {/* Right Block */}
      <div className="flex items-center gap-2 shrink-0 font-bold text-[10px]">
        <div className="px-2 py-0.5 bg-blue-600 text-white border border-blue-700 rounded-sm shadow-sm uppercase">
          {local ? 'LOCAL DEV · NON-PRODUCTION' : 'DEVELOPMENT · DEPLOYMENT UNVERIFIED'}
        </div>
      </div>
    </footer>
  );
};
