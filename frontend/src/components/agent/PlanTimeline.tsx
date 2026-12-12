import React from 'react';
import {
  CheckCircle2,
  Circle,
  Loader2,
  XCircle,
  SkipForward,
  Wrench,
  Brain,
  ShieldAlert,
} from 'lucide-react';

interface PlanStepData {
  id: string;
  description: string;
  tool_name?: string | null;
  requires_approval: boolean;
  status: string;
  summary?: string;
}

interface PlanTimelineProps {
  objective: string;
  steps: PlanStepData[];
  taskId?: string;
  fileAnalysis?: boolean;
  ended?: boolean;
  receptionInterrupted?: boolean;
}

const statusConfig: Record<string, {
  icon: React.FC<{ className?: string }>;
  color: string;
  label: string;
  animate?: boolean;
}> = {
  pending: { icon: Circle, color: 'text-slate-400', label: 'Pending' },
  awaiting_approval: { icon: ShieldAlert, color: 'text-amber-500', label: 'Awaiting Approval', animate: true },
  approved: { icon: CheckCircle2, color: 'text-emerald-500', label: 'Approved' },
  running: { icon: Loader2, color: 'text-blue-500', label: 'Running', animate: true },
  completed: { icon: CheckCircle2, color: 'text-emerald-500', label: 'Completed' },
  failed: { icon: XCircle, color: 'text-rose-500', label: 'Failed' },
  skipped: { icon: SkipForward, color: 'text-slate-400', label: 'Not Required' },
};
const unknownStep: (typeof statusConfig)[string] = { icon: Circle, color: 'text-slate-500', label: 'Status unknown' };

export const PlanTimeline: React.FC<PlanTimelineProps> = ({
  objective,
  steps,
  taskId,
  fileAnalysis,
  ended,
  receptionInterrupted,
}) => {
  return (
    <div className="my-3 rounded-lg border border-slate-200 bg-white overflow-hidden shadow-sm font-sans">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-100 bg-slate-50">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
          <Brain className="w-4 h-4 text-blue-500" />
          <span className="uppercase tracking-wider text-[10px] text-blue-600 font-mono">
            {fileAnalysis ? 'File analysis steps' : 'Execution Plan'}
          </span>
        </div>
        {!fileAnalysis && <p className="text-xs text-slate-500 mt-1.5 line-clamp-2">{objective}</p>}
      </div>

      {/* Steps */}
      <div className="px-4 py-2 space-y-0">
        {steps.map((step, idx) => {
          const interrupted = ended && step.status === 'running';
          const notRun = fileAnalysis && ended && !receptionInterrupted && step.status === 'pending';
          const unconfirmed = interrupted || ended && step.status === 'pending' && !notRun;
          const config = unconfirmed ? unknownStep : Object.hasOwn(statusConfig, step.status) ? statusConfig[step.status] : unknownStep;
          const Icon = config.icon;

          return (
            <div key={step.id} className="flex items-start gap-3 py-2">
              {/* Timeline connector */}
              <div className="flex flex-col items-center pt-0.5">
                <Icon
                  className={`w-4 h-4 ${config.color} ${config.animate && !ended ? 'animate-pulse' : ''} shrink-0`}
                />
                {idx < steps.length - 1 && (
                  <div className="w-px h-full min-h-[16px] bg-slate-200 mt-1" />
                )}
              </div>

              {/* Step content */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-700 font-medium break-words">
                    {step.description}
                  </span>
                </div>
                <div className="flex items-center gap-2 mt-1">
                  {!fileAnalysis && step.tool_name && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                      <Wrench className="w-2.5 h-2.5" />
                      {step.tool_name}
                    </span>
                  )}
                  {!fileAnalysis && step.requires_approval && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-50 text-amber-600 border border-amber-200">
                      Approval Required
                    </span>
                  )}
                  <span className={`text-[10px] font-mono ${config.color}`}>
                    {interrupted ? 'Interrupted' : notRun ? 'Not run' : config.label}
                  </span>
                  {interrupted && <span className="text-xs text-slate-600">Step outcome unconfirmed</span>}
                </div>
                {fileAnalysis && step.status === 'completed' && step.summary && (
                  <p className="mt-1 break-words text-xs text-slate-700">{step.summary}</p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer */}
      {taskId && !fileAnalysis && <div className="px-4 py-2 border-t border-slate-100 bg-slate-50/50">
        <span className="text-[10px] font-mono text-slate-400">
          Task {taskId} · {steps.length} steps
        </span>
      </div>}
    </div>
  );
};
