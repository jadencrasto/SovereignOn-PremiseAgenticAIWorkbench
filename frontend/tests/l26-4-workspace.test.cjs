const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const capabilityHelpers = { describeCapability: status => status.reason };
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function source(file) {
  return fs.readFileSync(path.resolve(__dirname, '../src/components', file), 'utf8');
}

function load(file, mocks = {}) {
  const filename = path.resolve(__dirname, '../src/components', file);
  const mod = new Module(filename, module);
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = name => Object.hasOwn(mocks, name) ? mocks[name] : original(name);
  mod._compile(ts.transpileModule(source(file), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, filename);
  return mod.exports;
}

function layout(profile, activeTab, user = { id: 'a', username: 'dev_admin' }, checking = false,
  render = AppLayout => renderToStaticMarkup(React.createElement(AppLayout)), react = React) {
  const file = 'layout/AppLayout.tsx';
  const mocks = {
    react,
    '../../context/WorkbenchContext': { useWorkbench: () => ({
      activeTab: typeof activeTab === 'function' ? activeTab() : activeTab,
      documents: [], capabilities: profile, isBackendConnected: true, isCheckingHealth: checking,
    }) },
    '../../context/AuthContext': { useAuth: () => ({ user: typeof user === 'function' ? user() : user }) },
    '../../api/capabilities': {
      capabilityFor: () => ({ state: 'blocked' }), describeCapability: () => 'Protected access blocked',
      permitsCapability: () => false,
    },
  };
  for (const [, name, key] of source(file).matchAll(/import \{ (\w+) \} from '(\.\.[^']+|\.\/StatusBar)';/g)) {
    if (!mocks[key]) mocks[key] = { [name]: name === 'ReportWorkspace' ? load('artifacts/ReportWorkspace.tsx', { '../../api/capabilities': capabilityHelpers }).ReportWorkspace : () => null };
  }
  return render(load(file, mocks).AppLayout);
}

test('Chat stays mounted across Documents navigation inside the account boundary', () => {
  let activeTab = 'documents', user = { id: 'first', username: 'First' }, visited, effect, workspace = false;
  const react = { ...React, useState: initial => workspace
    ? [visited ?? initial, value => { visited = value; }] : [initial, () => {}],
  useEffect: callback => { if (workspace) effect = callback; } };
  const AppLayout = layout({ environment: 'development' }, () => activeTab, () => user, false, Component => Component, react);
  function nodes(node) {
    if (Array.isArray(node)) return node.flatMap(nodes);
    return React.isValidElement(node) ? [node, ...nodes(node.props.children)] : [];
  }
  const getWorkspace = () => nodes(AppLayout()).find(node => node.type?.name === 'ChatWorkspace');
  const renderWorkspace = node => { workspace = true; const result = node.type(node.props); workspace = false; return result; };
  assert.equal(renderWorkspace(getWorkspace()), null);
  const previousDocument = global.document;
  const body = {};
  let focus = 0;
  global.document = { activeElement: body, body, getElementById: () => ({ focus: () => { focus++; } }) };
  try {
    activeTab = 'chat';
    const initial = renderWorkspace(getWorkspace());
    effect();
    assert.equal(focus, 1);
    activeTab = 'documents';
    const hidden = renderWorkspace(getWorkspace());
    assert.equal(hidden.props.hidden, true);
    assert.equal(hidden.props.children.type, initial.props.children.type);
    assert.equal(hidden.props.children.key, initial.props.children.key);
    activeTab = 'chat';
    assert.equal(renderWorkspace(getWorkspace()).props.hidden, false);
    assert.ok(nodes(AppLayout()).some(node => node.type === React.Fragment && node.key === 'first'));
    user = { id: 'second', username: 'Second' };
    assert.ok(nodes(AppLayout()).some(node => node.type === React.Fragment && node.key === 'second'));
    user = null;
    assert.equal(getWorkspace(), undefined);
  } finally { global.document = previousDocument; }
});

test('compact standard navigation retains all modules and identifies the active page', () => {
  const html = layout({ environment: 'development' }, 'chat');
  const modules = html.match(/<nav aria-label="Workbench modules"[^>]*>(.*?)<\/nav>/s)[0];
  assert.equal((modules.match(/<button/g) || []).length, 13);
  assert.match(modules, /tabindex="0"[^>]*overflow-x-auto/i);
  assert.match(modules, /title="Agent Chat" aria-current="page"/);
  assert.match(html, /Role information links.*Admin.*Manager.*User/);
  assert.match(html, /Sovereign Dashboard.*On-premise workbench/);
  assert.match(html, /Connected.*dev_admin/);
});

test('the standard development report editor requires an identified user and stays out of production', () => {
  const dev = layout({ environment: 'development' }, 'artifacts');
  assert.match(dev, /Preview notes/);
  assert.match(dev, /Protected report generation, artifact access and publication are currently unavailable/);
  assert.doesNotMatch(dev, /href="\/api\/artifacts/);
  assert.doesNotMatch(layout({ environment: 'production' }, 'artifacts'), /Preview notes/);
  assert.doesNotMatch(layout({ environment: 'development' }, 'artifacts', null), /Preview notes/);
  assert.doesNotMatch(layout({ environment: 'development', run_profile: 'local_dev' }, 'artifacts'), /Preview notes/);
});

test('a signed-out workbench prompts for fresh authentication and omits the protected workspace', () => {
  const html = layout({ environment: 'production' }, 'artifacts', null);
  assert.match(html, /Sign in to open the workbench/);
  assert.doesNotMatch(html, /report-workspace-title|Preview notes/);
});

function find(node, predicate) {
  if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
  if (!node?.props) return undefined;
  return predicate(node) ? node : find(node.props.children, predicate);
}

test('temporary draft previews snapshot each revision and keep provenance and approval unavailable', () => {
  const slots = [];
  let cursor = 0;
  const { ReportWorkspace } = load('artifacts/ReportWorkspace.tsx', {
    '../../api/capabilities': capabilityHelpers,
    react: { useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = value; }];
    } },
  });
  const render = () => { cursor = 0; return ReportWorkspace({ report: null, checking: false, canEdit: true }); };
  const type = (tag, value) => find(render(), node => node.type === tag).props.onChange({ target: { value } });
  const preview = () => find(render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  const html = () => renderToStaticMarkup(render());
  assert.equal(find(render(), node => node.type === 'button').props.disabled, true);
  type('input', 'Report');
  type('textarea', 'Original <script>');
  preview();
  assert.match(html(), /Temporary preview · Evidence unverified/);
  assert.match(html(), /Original &lt;script&gt;/);
  type('textarea', 'Revised evidence notes');
  assert.match(html(), /Preview does not include your latest edits/);
  preview();
  assert.match(html(), /Temporary preview.*Revised evidence notes/);
  assert.doesNotMatch(html(), /Original &lt;script&gt;|href="\/api/);
  slots.length = 0;
  assert.doesNotMatch(html(), /Revised evidence notes/);
});

test('standard report status distinguishes a pending check, failure and reported blocks', () => {
  assert.match(layout(null, 'artifacts', undefined, true), /Checking report capabilities/);
  assert.match(layout(null, 'artifacts'), /Could not check report capabilities/);
  const html = layout({ environment: 'development', capabilities: {
    artifact_access: { state: 'blocked', reason: 'Artifact evidence unavailable' },
    document_rag: { state: 'unavailable', reason: 'Document evidence unavailable' },
    approval_resume: { state: 'blocked', reason: 'Task evidence unavailable' },
  } }, 'artifacts');
  assert.match(html, /blocked\. Artifact evidence unavailable/);
  assert.match(html, /unavailable\. Document evidence unavailable/);
  assert.match(html, /Nothing is saved/);
  assert.doesNotMatch(html, /\/drafts|>Save<|>Publish<|>Download</);
});

test('chat confines panels and attachment previews to scroll regions above the composer controls', () => {
  const chat = source('chat/ChatView.tsx');
  const input = source('chat/ChatInput.tsx');
  assert.match(chat, /relative flex min-h-0 flex-1 flex-col overflow-hidden[\s\S]*<ChatHistorySidebar[\s\S]*<MessageList/);
  assert.match(chat, /max-h-\[45%\] shrink-0 overflow-y-auto[\s\S]*<LocalKnowledgePanel[\s\S]*<LocalDraftPanel[\s\S]*<\/div>\s*<\/div>\s*\{\/\* 4\. Input Composer/);
  assert.match(input, /aria-label="Chat composer"[\s\S]*max-h-\[23dvh\] overflow-y-auto[\s\S]*Attached preview[\s\S]*id="chat-input-textarea"[\s\S]*id="stop-stream-btn"[\s\S]*id="send-message-btn"[\s\S]*id="clear-session-btn"/);
});
