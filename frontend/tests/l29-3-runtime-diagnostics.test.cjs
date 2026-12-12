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

const helpers = load('api/capabilities.ts');
const client = load('api/client.ts');
const available = reason => ({ state: 'available', reason });
const unavailable = reason => ({ state: 'unavailable', reason });
const unknown = reason => ({ state: 'unknown', reason });
const blocked = reason => ({ state: 'blocked', reason });

function report() {
  const chat = 'ollama/test-chat';
  const vision = 'ollama/test-vision';
  return {
    schema_version: 1, deployment_verified: false, environment: 'development',
    capabilities: {
      backend: available('startup_complete'), ollama: available('inventory_observed'),
      chat: available('inference_verified'), planning: available('inference_verified'),
      conversation_persistence: unknown('persistence_initialized_unverified'), multimodal: unknown('inference_not_checked'),
      document_rag: blocked('protected_document_storage_unverified'), approval_resume: blocked('task_revalidation_unavailable'),
      artifact_access: blocked('artifact_provenance_unverified'), code_execution: blocked('execution_isolation_unverified'),
    },
    models: {
      default_chat: { id: chat, ...available('model_listed') }, image_chat: { id: chat, ...available('model_listed') },
      vision: { id: vision, ...available('model_listed') }, embedding: { id: 'ollama/test-embed', ...available('model_listed') },
    },
    installed_models: ['test-chat', 'test-vision', 'test-embed'], chat_models: [chat], vision_models: [vision],
    selected_chat_model: { id: chat, ...available('inference_verified'), expires_at: Date.now() / 1000 + 60 },
    selected_vision_model: { id: vision, ...unknown('inference_not_checked') },
  };
}

function diagnostics(context, compact = false) {
  const { SystemHealth } = load('components/health/SystemHealth.tsx', {
    '../../api/capabilities': helpers,
    '../../context/WorkbenchContext': { useWorkbench: () => ({ isCheckingHealth: false, ...context }) },
  });
  return SystemHealth({ compact });
}

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return React.isValidElement(node) ? [node, ...nodes(node.props.children)] : [];
}

test('backend readiness is reported independently of partial component availability', () => {
  const data = report();
  data.capabilities.ollama = unavailable('ollama_check_failed');
  const html = renderToStaticMarkup(diagnostics({ capabilities: data }));
  assert.match(html, /<strong>Ready<\/strong>.*Backend startup completed/);
  assert.match(html, /Ollama inventory.*Unavailable.*inventory request failed or timed out/);
  assert.match(html, /Conversation persistence.*Unknown/);
  assert.match(html, /Document ingestion and retrieval.*Blocked/);
  assert.doesNotMatch(html, /<strong>Degraded|<time|Production ready/);
  assert.match(html, /does not certify production readiness or security qualification/);
});

test('backend startup incomplete and unavailable come only from the backend capability', () => {
  const data = report();
  data.capabilities.backend = unavailable('startup_incomplete');
  assert.match(renderToStaticMarkup(diagnostics({ capabilities: data })), /<strong>Startup incomplete<\/strong>/);
  data.capabilities.backend = unavailable('component_not_initialized');
  assert.match(renderToStaticMarkup(diagnostics({ capabilities: data })), /<strong>Unavailable<\/strong>/);
  const html = renderToStaticMarkup(diagnostics({ capabilities: null, health: { status: 'ok' } }));
  assert.match(html, /<strong>Not confirmed<\/strong>/);
  assert.doesNotMatch(html, /<strong>Ready<\/strong>|<strong>Unavailable<\/strong>/);
});

test('pending, empty and malformed reports do not create synthetic component states', () => {
  assert.match(renderToStaticMarkup(diagnostics({ capabilities: null, isCheckingHealth: true })), /<strong>Pending<\/strong>/);
  const partial = { ...report(), capabilities: { backend: available('startup_complete') }, document_intelligence: {} };
  const html = renderToStaticMarkup(diagnostics({ capabilities: partial }));
  assert.match(html, /No component status was reported/);
  assert.doesNotMatch(html, /<dt[^>]*>Ollama inventory|verified offline|<time/);
  assert.throws(() => helpers.parseCapabilityReport(partial), helpers.InvalidCapabilityReportError);
  const malformed = renderToStaticMarkup(diagnostics({ capabilities: null, capabilityError: 'invalid' }));
  assert.match(malformed, /incomplete or invalid capability report/);
  assert.doesNotMatch(malformed, /<strong>Ready<\/strong>/);
});

test('refresh marks older data and only explicit model expiry is shown as stale', () => {
  const data = report();
  data.selected_chat_model.expires_at = Date.now() / 1000 - 1;
  const html = renderToStaticMarkup(diagnostics({ capabilities: data, isCheckingHealth: true,
    selectedModel: data.selected_chat_model.id, selectedVisionModel: data.selected_vision_model.id }));
  assert.match(html, /Showing the previous report while refreshing/);
  assert.match(html, /Text chat.*Stale.*inference check expired/);
  assert.match(html, /Vision model check.*Not checked/);
  assert.match(html, /Embedding model.*Listed.*inference has not been verified/);
  assert.doesNotMatch(html, /Ollama inventory<\/dt><dd[^>]*><span[^>]*>Stale/);
});

test('timeout, forbidden and expired auth never render a cached readiness result', () => {
  for (const [capabilityError, message] of [['timeout', /request timed out/], ['forbidden', /account cannot read/],
    ['unauthorized', /session ended/]]) {
    const html = renderToStaticMarkup(diagnostics({ capabilities: null, capabilityError }));
    assert.match(html, message);
    assert.doesNotMatch(html, /<strong>Ready<\/strong>|Configured text model/);
  }
  const data = report();
  data.capabilities.ollama = unknown('__proto__');
  assert.match(renderToStaticMarkup(diagnostics({ capabilities: data })), /No verified status detail is available/);
});

test('standard navigation reuses the existing destinations and refresh does not run on render', () => {
  const changes = [];
  const requests = [];
  const tree = diagnostics({ capabilities: report(), setActiveTab: tab => changes.push(tab),
    refreshCapabilities: (...args) => requests.push(args) });
  const buttons = nodes(tree).filter(node => node.type === 'button');
  for (const label of ['Local Models', 'Tool Registry', 'Documents', 'Settings']) {
    buttons.find(node => node.props.children === label).props.onClick();
  }
  assert.deepEqual(changes, ['models', 'tools', 'documents', 'settings']);
  assert.deepEqual(requests, []);
  buttons.find(node => Array.isArray(node.props.children) && node.props.children.includes(' Refresh status')).props.onClick();
  assert.deepEqual(requests, [[]]);
});

test('compact local diagnostics use existing disclosures and report disabled and restricted tools', () => {
  const capabilities = { ...report(), run_profile: 'local_dev', local_knowledge: { available: true, mode: 'bounded_lexical' },
    local_tools: { enabled: false, tools: {
      calculator: { available: false, reason: 'disabled', requires_approval: false },
      unit_conversion: { available: false, reason: 'approval_required', requires_approval: true },
    } } };
  const html = renderToStaticMarkup(diagnostics({ capabilities }, true));
  assert.match(html, /href="#models-runtime-panel"/);
  assert.match(html, /href="#local-tools-panel"/);
  assert.match(html, /href="#local-knowledge-panel"/);
  assert.match(html, /Calculator.*Disabled.*Unit conversion.*Restricted.*Approval required/);
  assert.doesNotMatch(html, />Tool Registry<|>Settings</);
});

test('validated passive capabilities request is bounded and follows account disposal', async () => {
  let request;
  const api = load('api/health.ts', { './capabilities': helpers, './client': { ApiError: client.ApiError,
    apiRequest: async (path, options) => { request = { path, ...options }; return { capabilities: {} }; } } });
  const account = new AbortController();
  await assert.rejects(api.fetchCapabilities(false, '', '', account.signal), helpers.InvalidCapabilityReportError);
  assert.equal(request.path, '/api/health/capabilities');
  assert.equal(request.method, 'GET');
  assert.equal(request.cache, 'no-store');
  account.abort();
  assert.equal(request.signal.aborted, true);
});

function provider() {
  const slots = [], pending = [], legacy = [];
  let cursor = 0, onDispose;
  const hooks = { ...React,
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    }, useRef: initial => slots[cursor++] ??= { current: initial }, useCallback: callback => callback,
    useEffect(effect, deps) { if (deps.length === 0 && !onDispose) onDispose = effect(); },
  };
  const { WorkbenchProvider } = load('context/WorkbenchContext.tsx', { react: hooks, '../api/capabilities': helpers,
    '../api/client': client, '../api/documents': {}, '../api/health': {
      fetchCapabilities: (...args) => new Promise((resolve, reject) => pending.push({ args, resolve, reject })),
      checkHealth: async signal => { legacy.push(signal); return { status: 'ok' }; },
    } });
  function view() { cursor = 0; return WorkbenchProvider({ children: null }).props.value; }
  return { view, pending, legacy, dispose: () => onDispose() };
}

test('the shared provider coalesces overlapping refreshes without a duplicate legacy check', async () => {
  const runtime = provider();
  const first = runtime.view().refreshHealth();
  await runtime.view().refreshHealth();
  await runtime.view().refreshCapabilities();
  assert.equal(runtime.pending.length, 1);
  runtime.pending[0].resolve(report());
  await first;
  assert.equal(runtime.legacy.length, 1);
  assert.equal(runtime.view().capabilities.capabilities.backend.state, 'available');
  const passive = runtime.view().refreshCapabilities();
  assert.deepEqual(runtime.pending[1].args.slice(0, 3), [false, '', '']);
  runtime.pending[1].resolve(report());
  await passive;
});

test('a disposed provider cannot replace newer runtime evidence and a failed refresh clears it', async () => {
  const runtime = provider();
  const prior = runtime.view().refreshHealth();
  runtime.dispose();
  assert.equal(runtime.pending[0].args[3].aborted, true);
  const latest = runtime.view().refreshCapabilities();
  const current = report();
  current.capabilities.backend = unavailable('startup_incomplete');
  runtime.pending[1].resolve(current);
  await latest;
  runtime.pending[0].resolve(report());
  await prior;
  assert.equal(runtime.legacy.length, 0);
  assert.equal(runtime.view().capabilities.capabilities.backend.state, 'unavailable');
  const failed = runtime.view().refreshCapabilities();
  runtime.pending[2].reject(new client.ApiError('private token details', 401));
  await failed;
  assert.equal(runtime.view().capabilities, null);
  assert.equal(runtime.view().capabilityError, 'unauthorized');
});

test('the actual App shell remounts report ownership on account switch and sign-out', () => {
  let auth = { user: { id: 'first' }, isLoading: false };
  const { default: App } = load('App.tsx', { './context/AuthContext': { AuthProvider: () => null, useAuth: () => auth },
    './context/WorkbenchContext': { WorkbenchProvider: () => null }, './components/layout/AppLayout': { AppLayout: () => null } });
  const shell = App().props.children.type;
  assert.equal(shell().key, 'user:first');
  auth = { user: { id: 'second' }, isLoading: false };
  assert.equal(shell().key, 'user:second');
  auth = { user: null, isLoading: true };
  assert.equal(shell().key, 'auth-changing');
  auth = { user: null, isLoading: false };
  assert.equal(shell().key, 'anonymous');
});
