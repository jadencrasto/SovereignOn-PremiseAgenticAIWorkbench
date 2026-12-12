import React, { useEffect, useRef, useState } from 'react';
import { ListTodo, RefreshCw } from 'lucide-react';
import { fetchTasks, fetchTask, cancelTask } from '../../api/tasks';
import { ApiError } from '../../api/client';
import { describeCapability } from '../../api/capabilities';
import { useWorkbench } from '../../context/WorkbenchContext';
import { useAuth } from '../../context/AuthContext';
import type { TaskSummary, TaskDetail } from '../../types';

const statuses = ['pending', 'planning', 'awaiting_approval', 'executing', 'completed',
  'failed', 'failed_timeout', 'failed_interrupted', 'cancelled'] as const;
const activeStatuses = new Set<string>(statuses.slice(0, 4));
const statusLabel = (status: string) => statuses.includes(status as typeof statuses[number])
  ? status.replaceAll('_', ' ') : 'Unknown';
const timestamp = (value?: string | null) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString() : 'Unavailable';
const count = (value?: number | null) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  ? value : 'Unavailable';

function contentState(value?: string) {
  if (value === 'withheld') return 'Withheld by policy';
  if (value === 'absent') return 'Not present';
  return 'Disclosure metadata unavailable';
}

export const TaskHistoryView: React.FC = () => {
  const { capabilities, runProfile } = useWorkbench();
  const { user, isLoading: authLoading } = useAuth();
  const profile = runProfile ?? capabilities?.run_profile;
  const continuation = capabilities?.capabilities?.approval_resume;
  const resolved = capabilities != null || runProfile !== undefined;
  const supported = resolved && profile !== 'local_dev' && !!user && !authLoading;
  const canManageTasks = user?.role === 'operator' || user?.role === 'admin';
  const ownerKey = JSON.stringify([user?.id, user?.role, profile, supported]);
  const [dataOwner, setDataOwner] = useState(ownerKey);
  const [tasks, setTasks] = useState<TaskSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [filter, setFilter] = useState('');
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const cancelRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    setDataOwner(ownerKey);
    setTasks(null);
    setDetail(null);
    setSelectedId(null);
    setError(null);
    setUnavailable(false);
  }, [ownerKey]);

  useEffect(() => () => {
    cancelRequest.current?.abort();
    cancelRequest.current = null;
  }, [user?.id, user?.role, profile, supported, selectedId]);

  useEffect(() => {
    setCancelling(false);
    setFeedback(null);
  }, [user?.id, user?.role, profile, supported, selectedId]);

  useEffect(() => {
    if (!supported || cancelling) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      let readingDetail = false;
      setLoading(true);
      setError(null);
      try {
        const response = await fetchTasks(50, filter || undefined, controller.signal);
        if (!current()) return;
        if (!Array.isArray(response.tasks) || response.tasks.some(task => task.metadata_state !== 'available')) {
          throw new Error('Unsupported task metadata');
        }
        setTasks(response.tasks);
        setUnavailable(false);
        if (selectedId && response.tasks.some(task => task.task_id === selectedId)) {
          readingDetail = true;
          const selected = await fetchTask(selectedId, controller.signal);
          if (!current()) return;
          if (selected.task_id !== selectedId || selected.metadata_state !== 'available') throw new Error('Invalid task metadata');
          setDetail(selected);
        } else {
          setDetail(null);
          if (selectedId) setSelectedId(null);
        }
        if (current() && response.tasks.some(task => activeStatuses.has(task.status))) {
          timer = setTimeout(() => void refresh(), 5000);
        }
      } catch (failure) {
        if (!current()) return;
        setDetail(null);
        const status = failure instanceof ApiError ? failure.status : 0;
        if (!readingDetail && [404, 405, 503].includes(status)) {
          setUnavailable(true);
          setTasks(null);
        }
        setError(status === 401 ? 'Sign in again to view your tasks.' : status === 403
          ? 'Task metadata is unavailable for your current permissions.'
          : 'Refresh failed. Current task status is unknown. Try a manual refresh.');
        // Failed requests require a manual retry and never schedule another poll.
      } finally {
        if (current()) setLoading(false);
      }
    };
    void refresh();
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer); };
  }, [supported, profile, user?.id, user?.role, selectedId, filter, revision, cancelling]);

  const requestCancellation = async () => {
    if (!supported || !canManageTasks || dataOwner !== ownerKey || !detail || error || cancelRequest.current || detail.actions?.cancel?.available !== true ||
        detail.actions.cancel.reason !== 'available') return;
    const controller = new AbortController();
    cancelRequest.current = controller;
    setCancelling(true);
    setFeedback('Waiting for cancellation confirmation…');
    try {
      const result = await cancelTask(detail.task_id, controller.signal);
      if (controller.signal.aborted) return;
      if (result.task_id !== detail.task_id || result.status !== 'cancelled') throw new Error('Unconfirmed');
      setFeedback('Server confirmed cancellation. Execution has been requested to stop.');
    } catch (failure) {
      if (controller.signal.aborted) return;
      setFeedback(failure instanceof ApiError && [400, 409].includes(failure.status)
        ? 'Cancellation was not confirmed. The task state may have changed.'
        : 'Cancellation was not confirmed. Check the refreshed task state before trying again.');
    } finally {
      if (!controller.signal.aborted) {
        cancelRequest.current = null;
        setCancelling(false);
        setRevision(value => value + 1);
      }
    }
  };

  if (!resolved || authLoading) return <p role="status" className="p-6">Checking task availability…</p>;
  if (profile === 'local_dev') return <p role="status" className="p-6">Agent Tasks is unavailable in the local development profile.</p>;
  if (!user) return <p role="status" className="p-6">Sign in to view your tasks.</p>;
  if (dataOwner !== ownerKey) return <p role="status" className="p-6">Checking task availability…</p>;

  return <section aria-label="Agent Tasks" className="flex h-full min-h-0 flex-col bg-slate-50 text-slate-800">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-6 py-4">
      <div><h1 className="flex items-center gap-2 text-lg font-semibold"><ListTodo className="h-5 w-5 text-blue-500" />Agent Tasks</h1>
        <p className="text-xs text-slate-500">Your latest 50 tasks · persisted status and progress</p></div>
      <div className="flex items-center gap-3">
        <label className="text-sm">Status <select aria-label="Task status filter" value={filter}
          className="rounded border border-slate-300 bg-white p-2 focus-visible:outline-2 focus-visible:outline-blue-500"
          onChange={event => { setFilter(event.target.value); setSelectedId(null); setDetail(null); }}>
          <option value="">All statuses</option>
          {statuses.map(status => <option key={status} value={status}>{statusLabel(status)}</option>)}
        </select></label>
        <button type="button" disabled={loading || cancelling} onClick={() => setRevision(value => value + 1)}
          className="flex items-center gap-2 rounded border border-slate-300 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50">
          <RefreshCw className="h-4 w-4" />Refresh</button>
      </div>
    </header>
    {error && <p role="alert" className="px-6 py-3 text-sm text-rose-700">{error} Previously loaded metadata may be stale.</p>}
    {unavailable ? <p role="status" className="p-6">The task API is unavailable in this runtime. Use Refresh to check again.</p>
      : <div className="grid min-h-0 flex-1 grid-cols-1 overflow-auto md:grid-cols-2">
        <div aria-label="Task history" className="space-y-2 overflow-y-auto border-r border-slate-200 p-5">
          {loading && <p role="status">Refreshing task metadata…</p>}
          {!loading && !error && tasks?.length === 0 && <p>No tasks match this filter.</p>}
          {tasks?.map(task => <button type="button" key={task.task_id} aria-pressed={selectedId === task.task_id}
            onClick={() => { if (selectedId !== task.task_id) { setSelectedId(task.task_id); setDetail(null); } }}
            className={`block w-full rounded-lg border bg-white p-4 text-left focus-visible:outline-2 focus-visible:outline-blue-500 ${selectedId === task.task_id ? 'border-blue-500' : 'border-slate-200'}`}>
            <span className="block break-all text-sm font-medium">{task.task_id}</span>
            <span className="block capitalize text-sm text-slate-600">{statusLabel(task.status)}</span>
            <span className="block text-xs text-slate-500">{count(task.completed_steps)} / {count(task.step_count)} steps · {timestamp(task.updated_at)}</span>
          </button>)}
        </div>
        <div aria-label="Task inspector" className="overflow-y-auto bg-white p-6">
          {detail && !error ? <div className="space-y-4">
            <h2 className="break-all text-base font-semibold">{detail.task_id}</h2>
            <p className="capitalize">{statusLabel(detail.status)}</p>
            {detail.status === 'failed_interrupted' && <p className="text-sm text-slate-600">
              The server recorded this task as interrupted. Step counts reflect saved progress. Individual operation outcomes are unconfirmed here.
            </p>}
            {detail.status === 'awaiting_approval' && <p className="text-sm text-slate-600">
              The saved task state is waiting for approval.
            </p>}
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt>Created</dt><dd>{timestamp(detail.created_at)}</dd>
              <dt>Updated</dt><dd>{timestamp(detail.updated_at)}</dd>
              <dt>Completed</dt><dd>{timestamp(detail.completed_at)}</dd>
              <dt>Completed steps / total</dt><dd>{count(detail.completed_steps)} / {count(detail.step_count)}</dd>
              {(['plan', 'result', 'error'] as const).map(field => <React.Fragment key={field}>
                <dt className="capitalize">{field}</dt><dd>{contentState(detail.disclosure?.[field])}</dd>
              </React.Fragment>)}
            </dl>
            <p className="text-sm text-slate-600">Historical content is withheld until source authorization can be verified.</p>
            <p className="text-sm text-slate-600">
              {continuation?.state === 'blocked' || continuation?.state === 'unavailable'
                ? `Approval and resume are unavailable. ${describeCapability(continuation)}`
                : 'Continuation eligibility for this task is unconfirmed.'}
            </p>
            {canManageTasks && detail.actions?.cancel?.available === true && detail.actions.cancel.reason === 'available'
              ? <button type="button" disabled={cancelling || loading} onClick={() => void requestCancellation()}
                className="rounded border border-rose-300 px-4 py-2 text-sm text-rose-700 focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50">
                {cancelling ? 'Cancellation pending…' : 'Cancel task'}</button>
              : <p className="text-sm text-slate-500">{!canManageTasks || detail.actions?.cancel?.reason === 'permission_denied'
                ? 'Your permissions do not allow task cancellation.' : detail.actions?.cancel?.reason === 'terminal_state'
                  ? 'This task is terminal. Cancellation is unavailable.' : 'Cancellation is unavailable for this task.'}</p>}
            <p className="text-xs text-slate-500">Cancellation changes task state and requests execution to stop. An external tool already running may continue. Rollback is not guaranteed.</p>
          </div> : <p className="text-sm text-slate-500">{selectedId && loading ? 'Loading task metadata…' : error
            ? 'Current task status is unknown.' : 'Select a task to inspect its metadata.'}</p>}
          {feedback && <p role="status" className="mt-4 text-sm">{feedback}</p>}
        </div>
      </div>}
  </section>;
};
