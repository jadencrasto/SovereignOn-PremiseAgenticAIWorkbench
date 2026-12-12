const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function load(relative, mocks = {}) {
  const filename = path.resolve(__dirname, relative);
  const mod = new Module(filename, module);
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = name => Object.hasOwn(mocks, name) ? mocks[name] :
    name === '../../api/client' ? { sessionFetch: (...args) => fetch(...args) } : original(name);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true,
  }}).outputText, filename);
  return mod.exports;
}
const helpers = load('../src/api/capabilities.ts');
const report = (local = false, knowledge = { available: true, mode: 'bounded_lexical' }) => ({
  ...(local ? { run_profile: 'local_dev' } : {}),
  local_knowledge: knowledge,
  capabilities: { document_rag: { state: 'blocked', reason: 'protected_document_storage_unverified' } },
});

function polling(t, initial) {
  let context = { capabilities: initial };
  let cursor = 0;
  const slots = [];
  let pending;
  let dependencies;
  let cleanup;
  let writes = 0;
  const requests = [];
  const timers = new Map();
  let timerId = 0;
  const react = { ...React,
    useState(value) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = value;
      return [slots[index], next => { writes++; slots[index] = next; }];
    },
    useRef(value) {
      const index = cursor++;
      return slots[index] ??= { current: value };
    },
    useEffect(effect, deps) {
      if (!dependencies || deps.some((value, index) => value !== dependencies[index])) {
        pending = effect;
        dependencies = deps;
      }
    },
  };
  const previous = { fetch: global.fetch, setInterval: global.setInterval, clearInterval: global.clearInterval };
  global.fetch = (url, options) => new Promise(resolve => requests.push({ url, ...options, resolve }));
  global.setInterval = (fn, ms) => { assert.equal(ms, 4000); timers.set(++timerId, fn); return timerId; };
  global.clearInterval = id => timers.delete(id);
  t.after(() => { cleanup?.(); Object.assign(global, previous); });
  const { StatusBar } = load('../src/components/layout/StatusBar.tsx', {
    react, '../../api/capabilities': helpers,
    '../../context/WorkbenchContext': { useWorkbench: () => context },
  });
  return {
    requests, timers, writes: () => writes,
    render(next = context) {
      context = next; cursor = 0;
      const tree = StatusBar();
      if (pending) { cleanup?.(); cleanup = pending(); pending = null; }
      return tree;
    },
    unmount() { cleanup?.(); cleanup = undefined; },
  };
}

test('hardware waits for capabilities and never polls local_dev, including refresh', t => {
  const ui = polling(t, null);
  ui.render();
  assert.equal(ui.requests.length, 0);
  assert.equal(ui.timers.size, 0);
  const tree = ui.render({ capabilities: report(true), refreshHealth() {} });
  const button = tree.props.children[0].props.children[0].props.children[2];
  button.props.onClick();
  assert.equal(ui.requests.length, 0);
  assert.equal(ui.timers.size, 0);
});

test('standard mode polls after resolution and unmount aborts requests and stale updates', async t => {
  const ui = polling(t, null);
  ui.render();
  ui.render({ capabilities: report() });
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].url, '/api/hardware/status');
  const tick = [...ui.timers.values()][0];
  tick();
  assert.equal(ui.requests.length, 2);
  ui.unmount();
  assert.equal(ui.timers.size, 0);
  assert.ok(ui.requests.every(request => request.signal.aborted));
  const writes = ui.writes();
  for (const request of ui.requests) request.resolve({ ok: true, json: async () => ({ gpu_available: false }) });
  await new Promise(setImmediate);
  tick();
  assert.equal(ui.writes(), writes);
  assert.equal(ui.requests.length, 2);
});

test('profile changes and capability loss cancel polling, with no extra poll on report refresh', async t => {
  const ui = polling(t, report());
  ui.render();
  ui.render({ capabilities: report() });
  assert.equal(ui.requests.length, 1);
  ui.render({ capabilities: report(true) });
  assert.ok(ui.requests[0].signal.aborted);
  assert.equal(ui.timers.size, 0);
  const writes = ui.writes();
  ui.requests[0].resolve({ ok: true, json: async () => ({ gpu_available: false }) });
  await new Promise(setImmediate);
  assert.equal(ui.writes(), writes);
  ui.render({ capabilities: report() });
  assert.equal(ui.requests.length, 2);
  ui.render({ capabilities: null });
  assert.ok(ui.requests[1].signal.aborted);
  assert.equal(ui.timers.size, 0);
});

function statusMarkup(capabilities, runProfile) {
  const { StatusBar } = load('../src/components/layout/StatusBar.tsx', {
    '../../api/capabilities': helpers,
    '../../context/WorkbenchContext': { useWorkbench: () => ({ capabilities, runProfile }) },
  });
  return renderToStaticMarkup(React.createElement(StatusBar));
}

test('local knowledge availability is separate from protected RAG', () => {
  const local = report(true);
  const html = statusMarkup(local);
  assert.match(html, /LOCAL_KB:.*AVAILABLE · BOUNDED_LEXICAL/);
  assert.doesNotMatch(html, /KB_INDEX:/);
  assert.equal(local.capabilities.document_rag.state, 'blocked');
  assert.match(statusMarkup(report()), /KB_INDEX:.*BLOCKED/);
});

test('missing and malformed local knowledge fail closed', () => {
  for (const value of [null, {}, { available: 'true', mode: 'bounded_lexical' },
    { available: true, mode: 'vector' }, { available: false, mode: 'bounded_lexical' }]) {
    assert.match(statusMarkup(report(true, value)), /LOCAL_KB:.*UNAVAILABLE/);
  }
  assert.match(statusMarkup(null, 'local_dev'), /LOCAL_KB:.*UNAVAILABLE/);
});

test('local layout describes chat-integrated features and keeps restricted navigation', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/components/layout/AppLayout.tsx'), 'utf8');
  let user = null;
  const mocks = {
    '../../context/WorkbenchContext': { useWorkbench: () => ({ capabilities: report(true), documents: [] }) },
    '../../context/AuthContext': { useAuth: () => ({ user, isLoading: false }) },
    '../../api/capabilities': helpers,
  };
  for (const match of source.matchAll(/import \{ (\w+) \} from '(\.\.[^']+|\.\/StatusBar)';/g)) {
    if (!mocks[match[2]]) mocks[match[2]] = { [match[1]]: () => null };
  }
  mocks['../models/ModelScanner'] = { ModelScanner: props => React.createElement('p', null, props.compact ? 'Shared compact scanner' : 'Standard scanner') };
  mocks['../tools/ToolsView'] = { ToolsView: props => React.createElement('p', null, props.local ? 'Local capability inventory' : 'Standard registry') };
  const { AppLayout } = load('../src/components/layout/AppLayout.tsx', mocks);
  const html = renderToStaticMarkup(React.createElement(AppLayout));
  assert.match(html, /Local development · Non-production · Chat, Vision when ready, Local Knowledge, Workflows &amp; Drafts/);
  assert.doesNotMatch(html, /Text chat only/);
  assert.match(html, /Agent Chat/);
  assert.doesNotMatch(html, /Documents &amp; RAG|Tool Registry|RBAC Portals/);
  assert.doesNotMatch(html, /Models and runtime/);
  assert.doesNotMatch(html, /Local agent tools/);
  assert.doesNotMatch(html, /Runtime diagnostics/i);
  user = { id: 'viewer', username: 'local_dev' };
  const signedIn = renderToStaticMarkup(React.createElement(AppLayout));
  assert.match(signedIn, /Models and runtime.*Shared compact scanner/);
  assert.match(signedIn, /Local agent tools.*Local capability inventory/);
  assert.match(signedIn, /Runtime diagnostics/);
  assert.doesNotMatch(signedIn, /title="Local Models"|title="Tool Registry"|Standard scanner|Standard registry/);
});

test('frontend document has no obsolete Vite favicon dependency', () => {
  assert.doesNotMatch(fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8'), /\/vite\.svg/);
});
