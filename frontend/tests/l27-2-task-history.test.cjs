// Production component in the repository's deterministic hook/element harness style.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const statuses = ['pending', 'planning', 'awaiting_approval', 'executing', 'completed',
  'failed', 'failed_timeout', 'failed_interrupted', 'cancelled'];
const task = (id = 'task_a', status = 'executing', reason = 'available') => ({
  task_id: id, status, metadata_state: 'available', step_count: 2, completed_steps: 1,
  created_at: '2026-12-08T10:00:00Z', updated_at: '2026-12-08T10:01:00Z',
  disclosure: { request: 'withheld', session: 'withheld', plan: 'withheld', result: 'absent', error: 'absent' },
  actions: { cancel: { available: reason === 'available', reason } },
  // Defense in depth against rendering any legacy protected fields.
  user_request: 'SECRET_PROMPT', session_id: 'SECRET_SESSION', result: 'SECRET_RESULT',
  error: 'SECRET_ERROR', plan: { objective: 'SECRET_PLAN', steps: [] },
});
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
class ApiError extends Error { constructor(status) { super('SECRET_EXCEPTION'); this.status = status; } }

function harness(initial = {}) {
  let slots = [], cursor = 0, dirty = false, tree, mounted = true, pending = [];
  const timers = new Map(), calls = { list: [], detail: [], cancel: [] };
  let timerId = 0;
  const state = { capabilities: { run_profile: null }, user: { id: 'a', role: 'operator' }, isLoading: false, ...initial };
  const api = {
    list: async () => ({ tasks: [task()] }), detail: async id => task(id),
    cancel: async id => ({ task_id: id, status: 'cancelled' }),
    fetchTasks(...args) { calls.list.push(args); return api.list(...args); },
    fetchTask(...args) { calls.detail.push(args); return api.detail(...args); },
    cancelTask(...args) { calls.cancel.push(args); return api.cancel(...args); },
  };
  const React = {
    Fragment: 'fragment', createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], value => {
        const next = typeof value === 'function' ? value(slots[i]) : value;
        if (!Object.is(next, slots[i]) && mounted) { slots[i] = next; dirty = true; }
      }];
    },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect(effect, deps) {
      const i = cursor++, old = slots[i];
      if (!old || deps.some((value, j) => !Object.is(value, old.deps[j]))) {
        pending.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; });
      }
    },
  };
  const mocks = { react: React, '../../api/tasks': api, '../../api/client': { ApiError },
    '../../context/WorkbenchContext': { useWorkbench: () => state },
    '../../context/AuthContext': { useAuth: () => state }, 'lucide-react': {} };
  const capabilitiesFile = path.resolve(__dirname, '../src/api/capabilities.ts');
  const capabilityModule = { exports: {} };
  new Function('module', 'exports', ts.transpileModule(fs.readFileSync(capabilitiesFile, 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(capabilityModule, capabilityModule.exports);
  mocks['../../api/capabilities'] = capabilityModule.exports;
  const file = path.resolve(__dirname, '../src/components/tasks/TaskHistoryView.tsx');
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true,
  } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'setTimeout', 'clearTimeout', code)(
    name => { assert.ok(name in mocks, name); return mocks[name]; }, module, module.exports,
    (fn, ms) => { assert.equal(ms, 5000); timers.set(++timerId, fn); return timerId; },
    id => timers.delete(id));
  const render = () => {
    cursor = 0; dirty = false; pending = [];
    tree = module.exports.TaskHistoryView();
    pending.forEach(effect => effect());
    return tree;
  };
  const flush = async () => {
    for (let i = 0; i < 16; i++) { await Promise.resolve(); if (dirty) render(); }
    return tree;
  };
  const nodes = (node = tree) => Array.isArray(node) ? node.flatMap(n => nodes(n))
    : node && typeof node === 'object' ? [node, ...nodes(node.props.children)] : [];
  const text = node => Array.isArray(node) ? node.map(n => text(n)).join(' ')
    : node && typeof node === 'object' ? text(node.props.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
  const button = label => nodes().find(n => n.type === 'button' && text(n).trim() === label);
  const select = () => nodes().find(n => n.type === 'select');
  render();
  return { api, state, calls, timers, flush, render, text: (node = tree) => text(node), nodes, button, select,
    tick: async () => { const work = [...timers.values()]; timers.clear(); work.forEach(fn => fn()); await flush(); },
    choose: async (id = 'task_a') => {
      const row = nodes().find(n => n.type === 'button' && n.props['aria-pressed'] !== undefined && text(n).includes(id));
      assert.ok(row, id); row.props.onClick(); await flush(); },
    unmount: () => { mounted = false; slots.forEach(slot => slot?.cleanup?.()); },
  };
}

test('L30.2 task details show a server block or unconfirmed eligibility without a resume control', async () => {
  const h = harness();
  h.api.detail = async id => task(id, 'awaiting_approval');
  await h.flush();
  await h.choose();
  assert.match(h.text(), /Continuation eligibility for this task is unconfirmed/);
  for (const state of ['blocked', 'available']) {
    h.state.capabilities = { run_profile: null, capabilities: { approval_resume: {
      state, reason: 'task_revalidation_unavailable',
    } } };
    h.render();
    if (state === 'blocked') assert.match(h.text(), /Task authorization cannot be safely revalidated/);
    else assert.match(h.text(), /Continuation eligibility for this task is unconfirmed/);
    assert.equal(h.button('Resume'), undefined);
  }
});

test('initial loading, empty and populated history remain distinct', async () => {
  const h = harness(); assert.match(h.text(), /Refreshing task metadata/);
  h.api.list = async () => ({ tasks: [] }); await h.flush();
  h.button('Refresh').props.onClick(); await h.flush(); assert.match(h.text(), /No tasks match/);
  h.api.list = async () => ({ tasks: [task()] }); h.button('Refresh').props.onClick(); await h.flush();
  await h.choose(); assert.match(h.text(), /Completed steps \/ total/);
  assert.doesNotMatch(h.text(), /SECRET/); h.unmount();
});

test('all nine statuses and filter options use persisted status', async () => {
  const h = harness(); await h.flush();
  assert.deepEqual(h.nodes().filter(n => n.type === 'option').map(n => n.props.value), ['', ...statuses]);
  for (const status of statuses) {
    h.api.list = async () => ({ tasks: [task('task_a', status)] });
    h.select().props.onChange({ target: { value: status } }); await h.flush();
    assert.equal(h.calls.list.at(-1)[1], status); assert.ok(h.text().includes(status.replaceAll('_', ' ')));
  }
  h.unmount();
});

test('withheld, absent and missing disclosure metadata never render protected values or inferred stages', async () => {
  const h = harness(); await h.flush(); await h.choose();
  assert.match(h.text(), /Withheld by policy/); assert.match(h.text(), /Not present/);
  assert.doesNotMatch(h.text(), /SECRET|Approval \(N\/A\)|Audit|Plan Timeline|Final Result/);
  h.api.detail = async () => ({ ...task(), disclosure: undefined });
  h.button('Refresh').props.onClick(); await h.flush(); assert.match(h.text(), /Disclosure metadata unavailable/);
  h.unmount();
});

for (const reason of ['permission_denied', 'terminal_state', 'incompatible_state']) {
  test('cancellation unavailable with server reason ' + reason, async () => {
    const h = harness(); h.api.detail = async () => task('task_a', 'completed', reason);
    await h.flush(); await h.choose(); assert.equal(h.button('Cancel task'), undefined);
    assert.equal(h.calls.cancel.length, 0); assert.doesNotMatch(h.text(), /SECRET/); h.unmount();
  });
}

test('cancellation pending, duplicate prevention, confirmation and list/detail refresh', async () => {
  const h = harness(); await h.flush(); await h.choose(); const request = deferred();
  h.api.cancel = () => request.promise; const click = h.button('Cancel task').props.onClick;
  click(); click(); await h.flush(); assert.equal(h.calls.cancel.length, 1);
  assert.equal(h.button('Cancellation pending…').props.disabled, true);
  assert.doesNotMatch(h.text(), /Server confirmed/); assert.equal(h.timers.size, 0);
  const before = h.calls.list.length, details = h.calls.detail.length;
  h.api.list = async () => ({ tasks: [task('task_a', 'cancelled', 'terminal_state')] });
  h.api.detail = async () => task('task_a', 'cancelled', 'terminal_state');
  request.resolve({ task_id: 'task_a', status: 'cancelled' }); await h.flush();
  assert.match(h.text(), /Server confirmed cancellation/); assert.match(h.text(), /Rollback is not guaranteed/);
  assert.ok(h.calls.list.length > before && h.calls.detail.length > details); assert.equal(h.timers.size, 0);
  h.unmount();
});

for (const status of [400, 409, 500]) {
  test('cancellation failure is safe and distinct for HTTP ' + status, async () => {
    const h = harness(); await h.flush(); await h.choose(); h.api.cancel = async () => { throw new ApiError(status); };
    h.button('Cancel task').props.onClick(); await h.flush();
    assert.match(h.text(), /Cancellation was not confirmed/); assert.doesNotMatch(h.text(), /Server confirmed|SECRET/);
    h.unmount();
  });
}

test('active polling is serial, bounded and stops at a terminal status', async () => {
  const h = harness(); await h.flush(); assert.equal(h.timers.size, 1);
  const pending = deferred(); h.api.list = () => pending.promise;
  await h.tick(); const requests = h.calls.list.length; assert.equal(h.timers.size, 0);
  await h.tick(); assert.equal(h.calls.list.length, requests);
  pending.resolve({ tasks: [task('task_a', 'completed', 'terminal_state')] }); await h.flush();
  assert.equal(h.timers.size, 0); h.unmount();
});

test('unmount aborts in-flight polling and clears timers', async () => {
  const h = harness(); await h.flush(); const pending = deferred(); h.api.list = () => pending.promise;
  await h.tick(); const signal = h.calls.list.at(-1)[2]; h.unmount(); assert.equal(signal.aborted, true);
  pending.resolve({ tasks: [task()] }); await h.flush(); assert.equal(h.timers.size, 0);
});

test('stale lists cannot overwrite a newer filter and selection is cleared', async () => {
  const h = harness(); await h.flush(); await h.choose();
  const pending = deferred(); h.api.list = () => pending.promise; await h.tick(); const oldSignal = h.calls.list.at(-1)[2];
  h.api.list = async () => ({ tasks: [task('task_new', 'completed')] });
  h.select().props.onChange({ target: { value: 'completed' } }); await h.flush();
  assert.equal(oldSignal.aborted, true); pending.resolve({ tasks: [task('task_stale')] }); await h.flush();
  assert.doesNotMatch(h.text(), /task_stale|Completed steps \/ total/); assert.match(h.text(), /task_new/); h.unmount();
});

test('stale details cannot overwrite a newer selection', async () => {
  const h = harness(); h.api.list = async () => ({ tasks: [task('task_a'), task('task_b')] }); await h.flush();
  h.button('Refresh').props.onClick(); await h.flush();
  const pending = deferred(); h.api.detail = id => id === 'task_a' ? pending.promise : Promise.resolve(task(id));
  await h.choose('task_a'); const signal = h.calls.detail.at(-1)[1]; await h.choose('task_b');
  assert.equal(signal.aborted, true); pending.resolve(task('task_stale')); await h.flush();
  assert.doesNotMatch(h.text(), /task_stale/); assert.ok(h.nodes().some(n => n.type === 'h2' && h.text(n) === 'task_b')); h.unmount();
});

for (const status of [401, 403, 404, 503, 500]) {
  test('API failure ' + status + ' stops polling without rendering exception content', async () => {
    const h = harness(); await h.flush(); h.api.list = async () => { throw new ApiError(status); };
    await h.tick(); assert.equal(h.timers.size, 0); assert.doesNotMatch(h.text(), /SECRET/);
    assert.match(h.text(), /Refresh failed|Sign in again|permissions/);
    if ([404, 503].includes(status)) assert.match(h.text(), /API is unavailable/);
    h.unmount();
  });
}

test('profile changes abort requests and local_dev never issues task requests', async () => {
  const h = harness(); await h.flush(); const before = h.calls.list.length;
  h.state.runProfile = 'local_dev'; h.render(); await h.flush();
  assert.match(h.text(), /unavailable in the local development profile/); assert.equal(h.timers.size, 0);
  await h.tick(); assert.equal(h.calls.list.length, before); h.unmount();
});

test('unresolved capabilities and signed-out identities suppress requests', async () => {
  const h = harness(); await h.flush(); const before = h.calls.list.length;
  h.state.capabilities = null; h.render(); await h.flush(); assert.match(h.text(), /Checking task availability/);
  assert.equal(h.calls.list.length, before);
  h.state.capabilities = { run_profile: null }; h.state.user = null; h.render(); await h.flush();
  assert.match(h.text(), /Sign in to view/); assert.equal(h.calls.list.length, before); h.unmount();
});

test('semantic row buttons provide native keyboard activation and visible focus styling', async () => {
  const h = harness(); await h.flush(); const row = h.nodes().find(n => n.props['aria-pressed'] === false);
  assert.equal(row.type, 'button'); assert.equal(row.props.type, 'button');
  assert.match(row.props.className, /focus-visible:outline/); row.props.onClick(); await h.flush();
  assert.ok(h.nodes().some(n => n.props['aria-pressed'] === true)); h.unmount();
});

test('local_dev and unresolved capability mounts make zero task requests', async () => {
  for (const initial of [{ runProfile: 'local_dev' }, { capabilities: null }, { user: null }]) {
    const h = harness(initial); await h.flush();
    assert.equal(h.calls.list.length, 0); assert.equal(h.calls.detail.length, 0);
    assert.equal(h.timers.size, 0); h.unmount();
  }
});

test('selecting the selected row preserves loaded detail', async () => {
  const h = harness(); await h.flush(); await h.choose(); const calls = h.calls.detail.length;
  await h.choose(); assert.match(h.text(), /Completed steps \/ total/);
  assert.equal(h.calls.detail.length, calls); h.unmount();
});

test('identity changes hide old rows immediately and abort pending cancellation', async () => {
  const h = harness(); await h.flush(); await h.choose(); const request = deferred();
  h.api.cancel = () => request.promise; h.button('Cancel task').props.onClick(); await h.flush();
  const signal = h.calls.cancel[0][1]; h.state.user = { id: 'b', role: 'viewer' };
  h.render(); assert.doesNotMatch(h.text(), /task_a/); assert.equal(signal.aborted, true);
  h.api.list = async () => ({ tasks: [] }); await h.flush();
  request.resolve({ task_id: 'task_a', status: 'cancelled' }); await h.flush();
  assert.doesNotMatch(h.text(), /Server confirmed cancellation/); h.unmount();
});

test('unmount aborts a pending mutation without claiming success', async () => {
  const h = harness(); await h.flush(); await h.choose(); const request = deferred();
  h.api.cancel = () => request.promise; h.button('Cancel task').props.onClick(); await h.flush();
  const signal = h.calls.cancel[0][1]; h.unmount(); assert.equal(signal.aborted, true);
  request.resolve({ task_id: 'task_a', status: 'cancelled' }); await h.flush(); assert.equal(h.timers.size, 0);
});

test('malformed metadata disables actions and stops automatic refresh', async () => {
  const h = harness(); await h.flush(); h.api.list = async () => ({ tasks: [{ ...task(), metadata_state: undefined }] });
  await h.tick(); assert.match(h.text(), /Current task status is unknown/);
  assert.equal(h.button('Cancel task'), undefined); assert.equal(h.timers.size, 0); h.unmount();
});

test('failed detail refresh clears actionable stale detail without leaking the exception', async () => {
  const h = harness(); await h.flush(); await h.choose(); h.api.detail = async () => { throw new ApiError(500); };
  await h.tick(); assert.equal(h.button('Cancel task'), undefined);
  assert.match(h.text(), /Current task status is unknown/); assert.doesNotMatch(h.text(), /SECRET/);
  assert.equal(h.timers.size, 0); h.unmount();
});

test('a missing task detail is distinguished from an unsupported task API', async () => {
  const h = harness(); await h.flush(); h.api.detail = async () => { throw new ApiError(404); };
  await h.choose(); assert.match(h.text(), /Current task status is unknown/);
  assert.doesNotMatch(h.text(), /task API is unavailable/); h.unmount();
});

test('viewers cannot cancel and incomplete action metadata fails safely', async () => {
  const h = harness({ user: { id: 'a', role: 'viewer' } }); await h.flush(); await h.choose();
  assert.equal(h.button('Cancel task'), undefined); assert.match(h.text(), /permissions do not allow/);
  h.state.user = { id: 'a', role: 'operator' }; h.api.detail = async () => ({ ...task(), actions: {} });
  h.render(); await h.flush(); await h.choose(); assert.equal(h.button('Cancel task'), undefined); h.unmount();
});
