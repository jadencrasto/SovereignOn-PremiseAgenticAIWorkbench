const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function loadTs(relative, mocks = {}) {
  const filename = path.resolve(__dirname, relative);
  const source = fs.readFileSync(filename, 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true,
  }}).outputText;
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = (name) => Object.hasOwn(mocks, name) ? mocks[name] : original(name);
  mod._compile(output, filename);
  return mod.exports;
}

const helpers = loadTs('../src/api/capabilities.ts');
let state;
const { SystemHealth } = loadTs('../src/components/health/SystemHealth.tsx', {
  '../../api/capabilities': helpers,
  '../../context/WorkbenchContext': { useWorkbench: () => state },
});
function render(report) {
  state = { capabilities: report, isCheckingHealth: false, refreshCapabilities: () => {} };
  return renderToStaticMarkup(React.createElement(SystemHealth));
}
function fixture() {
  const capabilities = Object.fromEntries(Object.keys(helpers.capabilityLabels).map(key =>
    [key, { state: 'unknown', reason: 'model_check_required' }]));
  capabilities.backend = { state: 'available', reason: 'startup_complete' };
  capabilities.document_rag = { state: 'blocked', reason: 'protected_document_storage_unverified' };
  const model = { id: 'ollama/qwen:7b', state: 'unknown', reason: 'model_check_required' };
  return { schema_version: 1, environment: 'development', deployment_verified: false,
    capabilities, models: { default_chat: model }, installed_models: [] };
}

test('local tool status accepts only the two server-specified tools and consistent availability', () => {
  const report = visionFixture();
  report.local_tools = {enabled: true, tools: {
    calculator: {available: true, reason: 'available', requires_approval: false},
    unit_conversion: {available: false, reason: 'approval_required', requires_approval: true},
  }};
  assert.throws(() => helpers.parseCapabilityReport(report), /Invalid capability response/);
  report.run_profile = 'local_dev';
  report.selected_chat_model = {id: report.models.default_chat.id, state: 'available',
    reason: 'model_listed', identity_evidence: 'provider_digest'};
  assert.deepEqual(helpers.parseCapabilityReport(report).local_tools, report.local_tools);
  report.selected_chat_model.identity_evidence = 'unavailable';
  assert.throws(() => helpers.parseCapabilityReport(report), /Invalid capability response/);
  report.selected_chat_model.identity_evidence = 'provider_digest';
  report.local_tools.tools.file_read = report.local_tools.tools.calculator;
  assert.throws(() => helpers.parseCapabilityReport(report), /Invalid capability response/);
  delete report.local_tools.tools.file_read;
  report.local_tools.enabled = false;
  assert.throws(() => helpers.parseCapabilityReport(report), /Invalid capability response/);
});

test('only the explicit local profile permits chat from a local inventory observation', () => {
  const report = fixture();
  const model = report.models.default_chat.id;
  report.installed_models = ['qwen:7b'];
  report.capabilities.chat = { state: 'available', reason: 'model_listed' };
  report.selected_chat_model = { id: model, state: 'available', reason: 'model_listed', identity_evidence: 'provider_digest' };
  assert.equal(helpers.chatDisabled(report, false, model), true);
  report.run_profile = 'local_dev';
  assert.equal(helpers.chatDisabled(report, false, model), false);
  assert.equal(helpers.chatDisabled(report, true, model), true);
  report.selected_chat_model.identity_evidence = 'unavailable';
  assert.equal(helpers.chatDisabled(report, false, model), true);
});
test('a missing backend report renders unconfirmed status and recovery guidance', () => {
  const html = render(null);
  assert.match(html, /Not confirmed/i);
  assert.doesNotMatch(html, /<strong>Unavailable<\/strong>/);
  assert.match(html, /readiness endpoint did not respond/i);
});
test('configured model, unknown state and blocked feature are rendered', () => {
  const html = render(fixture());
  assert.match(html, /ollama\/qwen:7b/);
  assert.match(html, /unknown/i);
  assert.match(html, /blocked/i);
  assert.match(html, /Protected document storage and index integrity are unverified/);
});
test('render recovers after a failed backend response', () => {
  assert.match(render(null), /readiness endpoint did not respond/i);
  assert.match(render(fixture()), /Backend startup completed/);
});
test('offline document status, gated routes, and unverified browser integration are distinct', () => {
  const report = visionFixture();
  report.text_file_understanding = true;
  report.document_intelligence = { formats: ['PDF', 'DOCX', 'XLSX'], extraction: 'offline_verified',
    reasoning: 'offline_verified', planning: 'offline_verified', direct_chat: 'blocked',
    artifact_publication: 'blocked', external_browser: 'unverified' };
  const markup = render(helpers.parseCapabilityReport(report));
  assert.match(markup, /Request-scoped analysis is enabled for authenticated local chat with a ready model/);
  assert.match(markup, /Extraction, source-grounded reasoning and agent planning verified offline. Direct document chat is blocked/);
  assert.match(markup, /Protected artifact publication<\/dt>.*Blocked/);
  assert.match(markup, /External browser integration<\/dt>.*Unverified/);
  report.document_intelligence.direct_chat = 'available';
  assert.throws(() => helpers.parseCapabilityReport(report), /Invalid capability response/);
  delete report.document_intelligence;
  assert.match(render(helpers.parseCapabilityReport(report)), /Offline document verification status unknown/);
});
test('model scanner reports the vision check separately from image chat readiness', () => {
  const report = visionFixture();
  const vision = 'ollama/vision:7b';
  report.capabilities.multimodal = { state: 'unknown', reason: 'inference_not_checked' };
  report.selected_vision_model = { id: vision, state: 'available', reason: 'inference_verified',
    identity_evidence: 'provider_digest', expires_at: Date.now() / 1000 + 60 };
  state = { capabilities: report, availableModels: [], defaultModel: 'ollama/qwen:7b',
    selectedVisionModel: vision, isBackendConnected: true, isCheckingHealth: false };
  const { ModelScanner } = loadTs('../src/components/models/ModelScanner.tsx', {
    '../../api/capabilities': helpers,
    '../../context/WorkbenchContext': { useWorkbench: () => state },
  });
  const html = renderToStaticMarkup(React.createElement(ModelScanner));
  assert.match(html, /Vision inference.*completed a recent inference check/);
  assert.match(html, /Image chat readiness · .*not been checked/);
});
test('an installed alternate model cannot override blocked, unavailable or unknown chat', () => {
  const report = fixture();
  report.capabilities.ollama = { state: 'available', reason: 'inventory_observed' };
  report.installed_models = ['alternate:7b'];
  for (const state of ['blocked', 'unavailable', 'unknown']) {
    report.capabilities.chat = { state, reason: 'component_not_initialized' };
    assert.equal(helpers.chatDisabled(report, false, 'ollama/alternate:7b'), true);
  }
  report.capabilities.chat = { state: 'available', reason: 'inference_verified' };
  assert.equal(helpers.chatDisabled(report, false, 'ollama/alternate:7b'), true);
  const future = Date.now() / 1000 + 60;
  report.selected_chat_model = { id: 'ollama/qwen:7b', state: 'available', expires_at: future };
  assert.equal(helpers.chatDisabled(report, false, 'ollama/alternate:7b'), true);
  report.selected_chat_model.id = 'ollama/alternate:7b';
  for (const expiry of [undefined, Date.now() / 1000 - 1, NaN, Infinity]) {
    report.selected_chat_model.expires_at = expiry;
    assert.equal(helpers.chatDisabled(report, false, 'ollama/alternate:7b'), true);
  }
  report.selected_chat_model.expires_at = future;
  assert.equal(helpers.chatDisabled(report, false, 'ollama/alternate:7b'), false);
  report.installed_models = [];
  assert.equal(helpers.chatDisabled(report, false, 'ollama/alternate:7b'), true);
});
test('alternate inventory accepts implicit latest tags as the backend does', () => {
  const report = fixture();
  report.capabilities.ollama = { state: 'available', reason: 'inventory_observed' };
  report.installed_models = ['alternate:latest', 'vendor/other'];
  assert.equal(helpers.modelInInventory(report, 'ollama/alternate'), true);
  assert.equal(helpers.modelInInventory(report, 'ollama/vendor/other:latest'), true);
  assert.equal(helpers.modelInInventory(report, 'ollama/alternate:other'), false);
});

test('readiness conflict preserves inventory and reason without granting chat readiness', async (t) => {
  const client = loadTs('../src/api/client.ts');
  const health = loadTs('../src/api/health.ts', { './client': client, './capabilities': helpers });
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const report = fixture();
  const model = 'ollama/qwen:7b';
  for (const role of ['image_chat', 'vision', 'embedding']) report.models[role] = report.models.default_chat;
  report.capabilities.ollama = { state: 'available', reason: 'inventory_observed' };
  report.installed_models = ['qwen:7b'];
  report.chat_models = [model];
  report.selected_chat_model = { id: model, state: 'unknown', reason: 'inference_check_in_progress' };
  global.fetch = async () => Response.json(report, { status: 409 });

  for (const check of [() => health.checkModelInference(model), () => health.fetchCapabilities(true, model)]) {
    const received = await check();
    assert.deepEqual(received.chat_models, [model]);
    assert.equal(received.selected_chat_model.reason, 'inference_check_in_progress');
    assert.equal(helpers.chatDisabled(received, false, model), true);
  }
  report.capabilities.chat = { state: 'available', reason: 'inference_verified' };
  report.selected_chat_model = { id: model, state: 'available', reason: 'inference_verified', expires_at: Date.now() / 1000 + 60 };
  await assert.rejects(health.checkModelInference(model), { status: 409 });

  global.fetch = async () => Response.json(report, { status: 401 });
  await assert.rejects(health.checkModelInference(model), { status: 401 });
});

function visionFixture() {
  const report = fixture();
  report.vision_models = ['ollama/vision:7b', 'ollama/other-vision:7b'];
  report.installed_models = ['qwen:7b', 'vision:7b', 'other-vision:7b'];
  report.chat_models = ['ollama/qwen:7b'];
  report.capabilities.ollama = { state: 'available', reason: 'inventory_observed' };
  for (const role of ['image_chat', 'vision', 'embedding']) report.models[role] = report.models.default_chat;
  report.selected_chat_model = { id: 'ollama/qwen:7b', state: 'unknown', reason: 'inference_not_checked' };
  report.selected_vision_model = { id: 'ollama/vision:7b', state: 'unknown', reason: 'inference_not_checked' };
  return report;
}

test('image attachment eligibility requires fresh evidence for the exact configured vision model', () => {
  const report = visionFixture();
  const id = report.selected_vision_model.id;
  assert.equal(helpers.chatDisabled(report, true, id), true);
  report.capabilities.multimodal = { state: 'available', reason: 'inference_verified' };
  report.selected_vision_model = {
    id, state: 'available', reason: 'inference_verified',
    expires_at: Date.now() / 1000 + 60, identity_evidence: 'provider_digest',
  };
  assert.equal(helpers.chatDisabled(helpers.parseCapabilityReport(report), true, id), false);
  assert.equal(helpers.chatDisabled(report, true, 'ollama/other-vision:7b'), true);
  assert.equal(helpers.chatDisabled(report, true, 'ollama/qwen:7b'), true);
  report.selected_vision_model.identity_evidence = 'unavailable';
  assert.equal(helpers.chatDisabled(report, true, id), true);
  report.selected_vision_model.identity_evidence = 'provider_digest';
  report.selected_vision_model.expires_at = Date.now() / 1000 - 1;
  assert.equal(helpers.chatDisabled(report, true, id), true);
});

test('Models exposes a separate configured vision selection and a readiness action', () => {
  const report = visionFixture();
  const { ModelScanner } = loadTs('../src/components/models/ModelScanner.tsx', {
    '../../api/capabilities': helpers,
    '../../context/WorkbenchContext': { useWorkbench: () => ({
      capabilities: report, availableModels: report.chat_models, defaultModel: 'ollama/qwen:7b',
      isBackendConnected: true, isCheckingHealth: false, selectedModel: 'ollama/qwen:7b',
      selectedVisionModel: 'ollama/other-vision:7b',
    }) },
  });
  const html = renderToStaticMarkup(React.createElement(ModelScanner));
  const picker = html.match(/<select[^>]*id="vision-model"[\s\S]*?<\/select>/)?.[0];
  assert.ok(picker);
  assert.match(picker, /other-vision:7b" selected=""/);
  assert.doesNotMatch(picker, /qwen/);
  assert.match(html, /Check vision inference/);
});

function scanner(report, overrides = {}) {
  const props = { capabilities: report, isBackendConnected: Boolean(report), isCheckingHealth: false,
    selectedModel: report?.selected_chat_model?.id ?? '', selectedVisionModel: report?.selected_vision_model?.id ?? '', ...overrides };
  const { ModelScanner } = loadTs('../src/components/models/ModelScanner.tsx', {
    '../../api/capabilities': helpers, '../../context/WorkbenchContext': { useWorkbench: () => props },
  });
  return ModelScanner({ compact: report?.run_profile === 'local_dev' });
}

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return React.isValidElement(node) ? [node, ...nodes(node.props.children)] : [];
}

test('initial loading, offline status and a confirmed empty inventory are distinct', () => {
  const loading = renderToStaticMarkup(scanner(null, { isCheckingHealth: true }));
  assert.match(loading, /Loading runtime status/);
  assert.doesNotMatch(loading, /Ollama reported no installed models/);
  const offline = renderToStaticMarkup(scanner(null));
  assert.match(offline, /readiness endpoint did not respond/);
  assert.match(offline, /Installed inventory unconfirmed/);
  const report = visionFixture();
  report.installed_models = [];
  const empty = renderToStaticMarkup(scanner(report));
  assert.match(empty, /Ollama reported no installed models/);
  assert.match(empty, /Not installed in reported inventory/);
});

test('inventory includes installed models outside configured roles without guessing capabilities', () => {
  const report = visionFixture();
  report.installed_models.push('new:7b', 'vectors');
  report.models.embedding = { id: 'ollama/vectors:latest', state: 'available', reason: 'model_listed' };
  report.models.image_chat = { id: 'ollama/missing:2b', state: 'unavailable', reason: 'configured_model_missing' };
  report.models.vision = { id: 'ollama/vision:7b', state: 'available', reason: 'model_listed' };
  const html = renderToStaticMarkup(scanner(report));
  assert.match(html, /new:7b<\/h3><p>Ollama · Installed<\/p><p[^>]*>Capability metadata unavailable/);
  assert.match(html, /missing:2b<\/h3><p>Ollama · Not installed in reported inventory<\/p><p>Configured roles · Image reasoning/);
  assert.match(html, /Model listed\. Embedding inference is unverified/);
  assert.match(html, /vision:7b<\/h3><p>Ollama · Installed<\/p><p>Configured roles · Vision/);
  assert.equal((html.match(/<h3[^>]*>ollama\/vectors(?:\:latest)?<\/h3>/g) ?? []).length, 1);
});

test('an Ollama outage or invalid inventory does not mark configured models as missing', () => {
  const report = visionFixture();
  for (const [reason, description] of [['ollama_check_failed', /failed or timed out/],
    ['invalid_model_inventory', /Responded with invalid inventory/]]) {
    report.capabilities.ollama = { state: 'unavailable', reason };
    const html = renderToStaticMarkup(scanner(report));
    assert.match(html, description);
    assert.match(html, /Installation unconfirmed/);
    assert.doesNotMatch(html, /Not installed in reported inventory|Ollama reported no installed models/);
  }
});

test('expired evidence and a late status for a different selection never show inference ready', () => {
  const report = visionFixture();
  report.installed_models.push('another:7b');
  report.chat_models.push('ollama/another:7b');
  report.selected_chat_model = { id: 'ollama/qwen:7b', state: 'available', reason: 'inference_verified',
    expires_at: Date.now() / 1000 - 1 };
  assert.match(renderToStaticMarkup(scanner(report)), /inference check expired/);
  report.selected_chat_model.expires_at += 120;
  const stale = renderToStaticMarkup(scanner(report, { selectedModel: 'ollama/another:7b' }));
  assert.doesNotMatch(stale, /completed a recent inference check/);
  assert.match(stale, /not been checked/);
  assert.match(renderToStaticMarkup(scanner(report)), /completed a recent inference check/);
});

test('workbench selections validate allowed installed choices and checks require an explicit action', () => {
  const report = visionFixture();
  const calls = [];
  const tree = scanner(report, { setSelectedModel: id => calls.push(['chat', id]),
    setSelectedVisionModel: id => calls.push(['vision', id]), refreshModels: () => calls.push('inventory'),
    checkSelectedModel: () => calls.push('inference') });
  const chat = nodes(tree).find(node => node.props.id === 'chat-model');
  const vision = nodes(tree).find(node => node.props.id === 'vision-model');
  const action = text => nodes(tree).find(node => node.type === 'button' && React.Children.toArray(node.props.children).join('') === text);
  assert.deepEqual(calls, []);
  chat.props.onChange({ target: { value: 'ollama/missing' } });
  vision.props.onChange({ target: { value: 'ollama/qwen:7b' } });
  assert.deepEqual(calls, []);
  chat.props.onChange({ target: { value: 'ollama/qwen:7b' } });
  vision.props.onChange({ target: { value: 'ollama/other-vision:7b' } });
  action('Check Ollama').props.onClick();
  action('Check chat inference').props.onClick();
  assert.deepEqual(calls, [['chat', 'ollama/qwen:7b'], ['vision', 'ollama/other-vision:7b'], 'inventory', 'inference']);
});

test('the local profile shows inventory-backed eligibility and does not present inference probes', () => {
  const report = visionFixture();
  report.run_profile = 'local_dev';
  report.selected_chat_model = { id: 'ollama/qwen:7b', state: 'available', reason: 'model_listed', identity_evidence: 'provider_digest' };
  const html = renderToStaticMarkup(scanner(report));
  assert.match(html, /Eligible from inventory\. Inference is checked when used/);
  assert.match(html, /Check Ollama/);
  assert.doesNotMatch(html, /Check chat inference|Check vision inference|completed a recent inference check/);
});

test('workbench ignores old model readiness after a selection change and distinguishes a request timeout', async () => {
  const report = visionFixture();
  const slots = [];
  let cursor = 0;
  let complete;
  const backend = {
    fetchCapabilities: async () => report,
    checkModelInference: () => new Promise(resolve => { complete = resolve; }),
  };
  const hooks = { ...React, useState(initial) {
    const at = cursor++;
    if (!(at in slots)) slots[at] = initial;
    return [slots[at], value => { slots[at] = typeof value === 'function' ? value(slots[at]) : value; }];
  }, useRef: initial => slots[cursor++] ??= { current: initial }, useEffect() {}, useCallback: callback => callback };
  const { WorkbenchProvider } = loadTs('../src/context/WorkbenchContext.tsx', { react: hooks,
    '../api/health': backend, '../api/documents': {}, '../api/capabilities': helpers, '../api/client': loadTs('../src/api/client.ts') });
  function view() {
    cursor = 0;
    return WorkbenchProvider({ children: null }).props.value;
  }
  await view().refreshCapabilities();
  const check = view().checkSelectedModel();
  view().setSelectedModel('ollama/next:7b');
  complete({ ...report, selected_chat_model: { id: view().defaultModel, state: 'available',
    reason: 'inference_verified', expires_at: Date.now() / 1000 + 60 } });
  await check;
  assert.equal(view().capabilities.selected_chat_model.id, 'ollama/next:7b');
  assert.equal(view().capabilities.selected_chat_model.state, 'unknown');

  backend.checkModelInference = async () => { throw new DOMException('private timeout details', 'TimeoutError'); };
  const timer = global.setTimeout;
  global.setTimeout = (fn, delay) => timer(fn, delay).unref();
  try { await view().checkSelectedModel(); }
  finally { global.setTimeout = timer; }
  assert.equal(view().capabilities.selected_chat_model.reason, 'inference_check_timed_out');
  assert.match(renderToStaticMarkup(scanner(view().capabilities, { selectedModel: 'ollama/next:7b' })),
    /workbench timed out waiting for the inference check/);
});

test('Settings uses reported model roles and does not display the configured service URL', () => {
  const report = visionFixture();
  report.models.embedding.id = 'ollama/custom-vector';
  report.models.vision = { ...report.models.vision, id: 'ollama/custom-vision' };
  const { SettingsView } = loadTs('../src/components/settings/SettingsView.tsx', {
    '../../api/capabilities': helpers, '../common/Badge': { Badge: () => null },
    '../../context/WorkbenchContext': { useWorkbench: () => ({ capabilities: report,
      defaultModel: 'ollama/custom-chat', selectedModel: 'ollama/another-chat', documents: [],
      health: { ollama_url: 'http://user:private@127.0.0.1:11434' } }) },
  });
  const html = renderToStaticMarkup(React.createElement(SettingsView));
  assert.match(html, /Open Local Models.*ollama\/custom-chat.*ollama\/another-chat.*ollama\/custom-vector.*ollama\/custom-vision/);
  assert.doesNotMatch(html, /private@|nomic-embed-text|llava:7b/);
});

test('explicit vision check sends a separate model and preserves a safe conflict reason', async (t) => {
  const client = loadTs('../src/api/client.ts');
  const health = loadTs('../src/api/health.ts', { './client': client, './capabilities': helpers });
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const report = visionFixture();
  report.selected_vision_model.reason = 'vision_model_digest_required';
  global.fetch = async (path, options) => {
    assert.equal(path, '/api/health/capabilities/vision-check?model=ollama%2Fqwen%3A7b');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), { model: 'ollama/vision:7b' });
    return Response.json(report, { status: 409 });
  };
  const result = await health.checkVisionInference('ollama/vision:7b', 'ollama/qwen:7b');
  assert.equal(result.selected_vision_model.reason, 'vision_model_digest_required');
  assert.equal(helpers.chatDisabled(result, true, 'ollama/vision:7b'), true);
});
