const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function load(file, mocks = {}) {
  const filename = path.resolve(__dirname, '../src', file);
  const mod = new Module(filename, module);
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = name => Object.hasOwn(mocks, name) ? mocks[name] : original(name);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText, filename);
  return mod.exports;
}

const capabilityHelpers = load('api/capabilities.ts');
const { ApiError } = load('api/client.ts');
const badge = load('components/common/Badge.tsx');
const tick = () => new Promise(setImmediate);
const report = (...tools) => ({ tools, total: tools.length });
const tool = (name, overrides = {}) => ({ name, description: 'Registered purpose for ' + name, category: 'utility',
  input_schema: { type: 'object', properties: {
    expression: { type: 'string', description: 'Arithmetic expression to evaluate' },
    precision: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
  }, required: ['expression'] },
  enabled: true, read_only: true, risk_level: 'low', requires_approval: false, requires_confirmation: false,
  availability: 'unknown', ...overrides });

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return React.isValidElement(node) ? [node, ...nodes(node.props.children)] : [];
}

function fixture(t, apiRequest) {
  const calls = [], slots = [], effects = [], cleanup = [];
  const state = { capabilities: { capabilities: { approval_resume: { state: 'blocked' } } }, isCheckingHealth: false };
  let cursor = 0;
  const react = { ...React,
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = value; }];
    },
    useRef: initial => slots[cursor++] ??= { current: initial },
    useCallback: callback => slots[cursor++] ??= callback,
    useEffect(callback, deps) {
      const index = cursor++;
      if (!slots[index] || deps.some((dep, offset) => dep !== slots[index][offset])) {
        effects.push(() => { cleanup[index]?.(); cleanup[index] = callback(); });
      }
      slots[index] = deps;
    },
  };
  const client = { ApiError, apiRequest(path, options) {
    calls.push({ path, options });
    return apiRequest(path, options);
  } };
  const api = load('api/tools.ts', { './client': client });
  const { ToolsView } = load('components/tools/ToolsView.tsx', { react,
    '../common/Badge': badge, '../../api/tools': api, '../../api/client': client, '../../api/capabilities': capabilityHelpers,
    '../../context/WorkbenchContext': { useWorkbench: () => state },
  });
  const render = () => {
    cursor = 0;
    const wrapper = ToolsView({});
    const inventory = nodes(wrapper).find(node => node.type?.name === 'RegisteredToolInventory');
    return inventory ? inventory.type(inventory.props) : wrapper;
  };
  const commit = () => { render(); effects.splice(0).forEach(run => run()); };
  const unmount = () => cleanup.splice(0).forEach(dispose => dispose?.());
  t.after(unmount);
  return { state, calls, api, render, commit, unmount, html: () => renderToStaticMarkup(render()) };
}

test('tool registry shows distinct loading and confirmed empty states', async t => {
  let release;
  const view = fixture(t, () => new Promise(resolve => { release = resolve; }));
  assert.match(view.html(), /Loading tool registry/);
  assert.doesNotMatch(view.html(), /no registered tools/);
  view.commit();
  assert.equal(view.calls[0].path, '/api/tools');
  assert.equal(view.calls[0].options.method, undefined);
  assert.equal(view.calls[0].options.cache, 'no-store');
  release(report());
  await tick();
  assert.match(view.html(), /registry reports no registered tools/);
});

test('tool cards distinguish configuration, explicit restrictions and runtime blocks', async t => {
  const view = fixture(t, async () => report(tool('calculator'), tool('disabled_tool', { enabled: false, availability: 'disabled' }),
    tool('approval_tool', { requires_approval: true, read_only: false, risk_level: 'high' }),
    tool('confirmation_tool', { requires_confirmation: true }),
    tool('verification_tool', { availability: 'blocked', availability_reason: 'Artifact verification is unavailable.' }),
    tool('opaque_block', { availability: 'blocked', availability_reason: 'Private configuration and exception detail' })));
  view.state.capabilities.capabilities.code_execution = { state: 'blocked', reason: 'execution_isolation_unverified' };
  view.commit();
  await tick();
  const html = view.html();
  assert.match(html, /Generated code execution is blocked.*execution isolation is unverified/);
  assert.match(html, /calculator.*Availability unknown.*does not report whether this tool can run/);
  assert.match(html, /disabled_tool.*Disabled.*disabled in the registry/);
  assert.match(html, /approval_tool.*Restricted.*Task approval and resume are currently blocked.*Mutating.*High risk.*Approval required/);
  assert.match(html, /confirmation_tool.*Restricted.*Confirmation required/);
  assert.match(html, /verification_tool.*Unavailable.*Artifact verification is unavailable/);
  assert.match(html, /opaque_block.*registry reports a runtime restriction/);
  assert.doesNotMatch(html, /Private configuration|Available to the agent|Execute tool|Run tool/);
});

test('input rendering uses declared types and requirements and leaves malformed policy fields unknown', async t => {
  const view = fixture(t, async () => report(tool('bounded'), { name: 'partial',
    enabled: 'true', read_only: 0, risk_level: 'ambiguous', input_schema: 'invalid', availability: 'available' }));
  view.commit();
  await tick();
  const html = view.html();
  assert.match(html, /Input requirements.*expression.*string · Required.*precision.*integer or null · Optional/);
  assert.match(html, /partial.*Availability unknown.*Purpose was not reported.*Side effects not reported.*Risk not reported.*Approval requirement not reported.*Input requirements were not reported/);
  assert.doesNotMatch(html, /Available to the agent|ambiguous/);
});

test('the list contract rejects malformed counts and duplicate or invalid names', async t => {
  let payload;
  const view = fixture(t, async () => payload);
  for (payload of [{ tools: [], total: 1 }, report(tool('same'), tool('same')), report(tool('path/name')), { tools: null }]) {
    await assert.rejects(view.api.fetchTools(), /Invalid tool inventory/);
  }
});

test('permission, unavailable runtime and timeout failures use safe explanations and allow retry', async t => {
  let failure = new ApiError('private details', 403);
  const view = fixture(t, async () => { if (failure) throw failure; return report(); });
  const refresh = () => nodes(view.render()).find(node => node.type === 'button').props.onClick();
  view.commit();
  await tick();
  assert.match(view.html(), /account cannot view/);
  assert.doesNotMatch(view.html(), /private details/);
  failure = new ApiError('private details', 404);
  refresh();
  await tick();
  assert.match(view.html(), /unavailable in this runtime/);
  failure = new DOMException('private details', 'TimeoutError');
  refresh();
  await tick();
  assert.match(view.html(), /request timed out/);
  assert.doesNotMatch(view.html(), /private details/);
  failure = null;
  refresh();
  await tick();
  assert.match(view.html(), /registry reports no registered tools/);
});

test('late inventory responses cannot replace a newer registry or update an unmounted view', async t => {
  const responses = [];
  const view = fixture(t, () => new Promise(resolve => responses.push(resolve)));
  view.commit();
  responses[0](report(tool('initial')));
  await tick();
  const refresh = nodes(view.render()).find(node => node.type === 'button').props.onClick;
  refresh();
  refresh();
  assert.equal(view.calls[1].options.signal.aborted, true);
  assert.doesNotMatch(view.html(), /initial<\/h2>/);
  responses[2](report(tool('newer')));
  responses[1](report(tool('obsolete')));
  await tick();
  assert.match(view.html(), /newer<\/h2>/);
  assert.doesNotMatch(view.html(), /obsolete/);
  refresh();
  view.unmount();
  assert.equal(view.calls[3].options.signal.aborted, true);
  responses[3](report(tool('unmounted')));
  await tick();
  assert.doesNotMatch(view.html(), /unmounted/);
});

test('local inventory uses only the health report and distinguishes per-tool states', t => {
  const view = fixture(t, () => assert.fail('local profile fetched the standard registry'));
  let refreshes = 0;
  view.state.refreshCapabilities = () => { refreshes++; };
  view.state.runProfile = 'local_dev';
  view.state.capabilities = null;
  view.state.isCheckingHealth = true;
  assert.match(view.html(), /Checking local tool availability/);
  view.state.isCheckingHealth = false;
  assert.match(view.html(), /runtime has not reported local tool availability/);
  view.state.capabilities = { local_tools: { enabled: true, tools: {
    calculator: { available: true, reason: 'available', requires_approval: false },
    unit_conversion: { available: false, reason: 'approval_required', requires_approval: true },
  } } };
  assert.match(view.html(), /Calculator.*Available to the agent.*Unit conversion.*approval required/);
  const local = view.render();
  const viewComponent = nodes(local).find(node => node.type?.name === 'LocalToolInventory');
  nodes(viewComponent.type(viewComponent.props)).find(node => node.type === 'button').props.onClick();
  assert.equal(refreshes, 1);
  view.state.capabilities.local_tools = { enabled: false, tools: {
    calculator: { available: false, reason: 'disabled', requires_approval: false },
    unit_conversion: { available: false, reason: 'confirmation_required', requires_approval: false },
  } };
  assert.match(view.html(), /Calculator.*Disabled.*Unit conversion.*confirmation required/);
  view.state.capabilities.local_tools.tools.unit_conversion.reason = 'unavailable';
  assert.match(view.html(), /Unit conversion.*Unavailable/);
  view.state.isCheckingHealth = true;
  assert.doesNotMatch(view.html(), /Available to the agent/);
  assert.equal(view.calls.length, 0);
});

test('an unresolved profile performs no registry request', t => {
  const view = fixture(t, () => assert.fail('registry fetched before the runtime resolved'));
  view.state.capabilities = null;
  view.state.isCheckingHealth = true;
  view.commit();
  assert.match(view.html(), /Waiting for the runtime/);
  view.state.isCheckingHealth = false;
  assert.match(view.html(), /runtime status could not be confirmed/);
  assert.equal(view.calls.length, 0);
});
