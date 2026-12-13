const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

function load(file, mocks) {
  const filename = path.resolve(__dirname, file);
  const mod = new Module(filename, module);
  mod.require = name => {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    throw new Error('Missing fixture dependency: ' + name);
  };
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, filename);
  return mod.exports;
}

const jsx = (type, props, key) => ({ type, props, key });
const runtime = { jsx, jsxs: jsx };
const runtimeMock = { 'react/jsx-runtime': runtime };
const { LocalWorkflowSetup } = load('../src/components/chat/LocalWorkflowSetup.tsx', runtimeMock);
const helpers = load('../src/api/capabilities.ts', {});
const { latestLocalUser, draftEvidenceOptions, retryLocalSubmission } = load('../src/components/chat/localTurns.ts', {});
const nodes = value => Array.isArray(value) ? value.flatMap(nodes) :
  value && typeof value === 'object' ? [value, ...nodes(value.props?.children)] : [];
const text = value => Array.isArray(value) ? value.map(text).join('') :
  typeof value === 'string' ? value : text(value?.props?.children ?? '');
const find = (tree, type) => nodes(tree).find(node => node.type === type);
const button = (tree, label) => nodes(tree).find(node => node.type === 'button' && text(node) === label);

function fixture({ local = true } = {}) {
  let cursor = 0;
  const slots = [];
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useCallback(callback) { cursor++; return callback; },
    useEffect() { cursor++; },
  };
  const available = { state: 'available', reason: 'model_listed' };
  const state = {
    runProfile: local ? 'local_dev' : undefined,
    historyRetention: 'durable',
    selectedModel: 'ollama/model',
    capabilities: {
      run_profile: local ? 'local_dev' : undefined,
      local_knowledge: { available: true },
      capabilities: { backend: available, chat: available },
      installed_models: ['model'],
      selected_chat_model: { ...available, id: 'ollama/model', identity_evidence: 'provider_digest' },
    },
    addToast() {},
  };
  const calls = [];
  let resolveRead;
  const { ChatView } = load('../src/components/chat/ChatView.tsx', {
    ...runtimeMock, react, 'lucide-react': { Clock: 'Clock', Plus: 'Plus' },
    './MessageList': { MessageList: 'messages' }, './ChatInput': { ChatInput: 'composer' },
    './LocalKnowledgePanel': { LocalKnowledgePanel: 'knowledge' },
    './LocalDraftPanel': { LocalDraftPanel: 'draft' }, './WorkflowClarification': { WorkflowClarification: 'clarification' },
    './LocalWorkflowSetup': { LocalWorkflowSetup },
    './LocalWorkflowActivity': { LocalWorkflowActivity: 'activity' },
    './WorkflowTemplates': { WorkflowTemplates: 'template-drawer' },
    '../../context/WorkbenchContext': { useWorkbench: () => state },
    '../../context/AuthContext': { useAuth: () => ({ user: { id: 'owner' } }) },
    '../../api/chat': {
      createSession() { calls.push('create'); return Promise.resolve({ session_id: 'new' }); },
      previewLocalWorkflow() { calls.push('preview'); return Promise.resolve({ token: 'preview', sources: [], images: [], steps: ['local calculation'], output: 'answer' }); },
    },
    '../../api/client': {}, '../../api/capabilities': helpers, '../../api/tasks': {}, '../../api/workflows': {},
    './ChatHistorySidebar': { ChatHistorySidebar: 'sidebar', loadSession(id, signal) {
      calls.push(['read', id, signal]);
      return new Promise(resolve => { resolveRead = resolve; });
    } },
    './localTurns': { latestLocalUser, draftEvidenceOptions, retryLocalSubmission },
  });
  return {
    state, calls,
    render() { cursor = 0; return ChatView(); },
    finishRead(messages = []) { resolveRead({ id: 'owned', title: 'Retained investigation notes', messages }); },
  };
}

test('local navigation opens and closes the existing drawer without resetting setup', () => {
  const view = fixture();
  const render = view.render;
  const setup = () => LocalWorkflowSetup(find(render(), LocalWorkflowSetup).props);
  const composer = () => find(render(), 'composer');
  const original = composer().key;
  find(render(), 'knowledge').props.setSelection(['notes']);
  button(setup(), 'Workflows').props.onClick();
  assert.equal(find(render(), 'sidebar').props.workflowView, true);
  assert.equal(button(setup(), 'Workflows').props['aria-expanded'], true);
  assert.match(button(setup(), 'Workflows').props.className, /focus-visible:outline/);
  button(setup(), 'Conversations').props.onClick();
  assert.equal(find(render(), 'sidebar').props.workflowView, false);
  button(setup(), 'Conversations').props.onClick();
  assert.equal(find(render(), 'sidebar'), undefined);
  assert.equal(composer().key, original);
  assert.deepEqual(find(render(), 'knowledge').props.selection, ['notes']);
  button(setup(), 'New task').props.onClick();
  assert.notEqual(composer().key, original);
  assert.deepEqual(view.calls, []);
});

test('opening existing work reads the owned conversation without creating or executing work', async () => {
  const view = fixture();
  const setup = LocalWorkflowSetup(find(view.render(), LocalWorkflowSetup).props);
  button(setup, 'Workflows').props.onClick();
  const signal = new AbortController().signal;
  const pending = find(view.render(), 'sidebar').props.workflows.onOpen({
    session_id: 'owned', id: 'turn', attempt: 1, plan_revision: null,
  }, 'open', signal);
  view.finishRead([{ id: 'turn', role: 'user', content: 'Recorded objective',
    localTurn: { attempt: 1, state: 'completed', assistant_id: 'retained-reply' } },
  { id: 'retained-reply', role: 'assistant', content: 'Retained answer' }]);
  await pending;
  const tree = view.render();
  assert.equal(find(tree, 'composer').props.sessionId, 'owned');
  assert.equal(find(tree, 'sidebar'), undefined);
  assert.deepEqual(view.calls, [['read', 'owned', signal]]);
});

test('Templates shares navigation without changing the composer or ordinary source scope', () => {
  const view = fixture();
  const setup = () => LocalWorkflowSetup(find(view.render(), LocalWorkflowSetup).props);
  const key = find(view.render(), 'composer').key;
  find(view.render(), 'knowledge').props.setSelection(['notes']);
  button(setup(), 'Templates').props.onClick();
  assert.ok(find(view.render(), 'template-drawer'));
  assert.equal(button(setup(), 'Templates').props['aria-expanded'], true);
  button(setup(), 'Workflows').props.onClick();
  assert.equal(find(view.render(), 'template-drawer'), undefined);
  assert.equal(find(view.render(), 'sidebar').props.workflowView, true);
  button(setup(), 'Conversations').props.onClick();
  assert.equal(find(view.render(), 'sidebar').props.workflowView, false);
  assert.equal(find(view.render(), 'composer').key, key);
  assert.deepEqual(find(view.render(), 'knowledge').props.selection, ['notes']);
  assert.deepEqual(view.calls, []);
});

test('late workflow reads cannot replace a newly opened task', async () => {
  const view = fixture();
  const setup = () => LocalWorkflowSetup(find(view.render(), LocalWorkflowSetup).props);
  button(setup(), 'Workflows').props.onClick();
  const pending = find(view.render(), 'sidebar').props.workflows.onOpen({ session_id: 'owned', id: 'old' }, 'open',
    new AbortController().signal);
  button(setup(), 'New task').props.onClick();
  view.finishRead();
  await pending;
  assert.equal(find(view.render(), 'composer').props.sessionId, undefined);
  assert.equal(view.calls.length, 1);
});

test('explicit reuse creates a separate conversation and stops at preview', async () => {
  const view = fixture();
  button(LocalWorkflowSetup(find(view.render(), LocalWorkflowSetup).props), 'Workflows').props.onClick();
  await find(view.render(), 'sidebar').props.workflows.onReuse({ turn_id: 'new-turn', message: 'Compare', knowledge_source_ids: ['notes'] },
    new AbortController().signal);
  assert.equal(find(view.render(), 'composer').props.sessionId, 'new');
  assert.deepEqual(view.calls, ['create', 'preview']);
  const review = nodes(view.render()).find(node => node.props['aria-label'] === 'Task preview');
  assert.match(text(review), /ollama\/model/);
  assert.ok(button(review, 'Start workflow'));
});

test('retention and model availability come from runtime state and standard Chat omits local setup', () => {
  const view = fixture();
  const setup = () => LocalWorkflowSetup(find(view.render(), LocalWorkflowSetup).props);
  assert.match(text(setup()), /Durable history on this machine/);
  assert.match(text(setup()), /Text model listed and eligible/);
  assert.match(text(setup()), /Image attachments require/);
  view.state.capabilities.selected_chat_model = undefined;
  assert.match(text(setup()), /Text model unavailable or unconfirmed/);
  view.state.isCheckingHealth = true;
  assert.match(text(setup()), /Checking runtime status/);
  view.state.historyRetention = 'disposable';
  assert.match(text(setup()), /Disposable history for this run/);
  assert.equal(button(setup(), 'Saved investigations'), undefined);
  assert.equal(find(fixture({ local: false }).render(), LocalWorkflowSetup), undefined);
});

test('setup shortcuts focus the existing model panel and saved investigation library', t => {
  const original = global.document;
  const focused = [];
  const modelPanel = { querySelector: () => ({ focus: () => focused.push('model') }) };
  const knowledge = { querySelector: () => ({ focus: () => focused.push('sources') }) };
  const targets = {
    'models-runtime-panel': modelPanel,
    'local-knowledge-panel': knowledge,
    'saved-investigations-entry': { focus: () => focused.push('saved') },
  };
  global.document = { getElementById: id => targets[id] };
  t.after(() => { global.document = original; });
  const view = fixture();
  const setup = LocalWorkflowSetup(find(view.render(), LocalWorkflowSetup).props);
  button(setup, 'Workflows').props.onClick();
  assert.ok(find(view.render(), 'sidebar'));
  button(setup, 'Choose local model').props.onClick();
  assert.equal(find(view.render(), 'sidebar'), undefined);
  button(setup, 'Registered sources').props.onClick();
  button(setup, 'Saved investigations').props.onClick();
  assert.deepEqual(focused, ['model', 'sources', 'saved']);
  assert.equal(modelPanel.open, true);
  assert.equal(knowledge.open, true);
  assert.deepEqual(view.calls, []);
});
