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

function hooks() {
  let cursor = 0;
  const slots = [], effects = [], cleanups = [];
  return {
    react: {
      ...React,
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
      },
      useRef: initial => slots[cursor++] ??= { current: initial },
      useEffect(effect, dependencies) {
        const index = cursor++;
        if (!slots[index] || dependencies.some((dependency, offset) => dependency !== slots[index][offset])) {
          effects.push(() => { cleanups[index]?.(); cleanups[index] = effect(); });
        }
        slots[index] = dependencies;
      },
    },
    render(component, props) { cursor = 0; return component(props); },
    commit() { effects.splice(0).forEach(effect => effect()); },
    unmount() { cleanups.splice(0).forEach(cleanup => cleanup?.()); },
  };
}

const citation = { source_id: 'owned-source', digest: 'digest-3', revision: 3, label: 'fixture.md',
  passage_id: 'owned-source_chunk_4', number: 1, line: 4, line_end: 6, excerpt: 'cached private excerpt' };
const sessionId = 'owned-conversation';
const messageId = 'server-assistant';
const reply = (citations, extra = {}) => Response.json({ session_id: sessionId, messages: [{
  id: messageId, role: 'assistant', withheld: false, local_knowledge: { state: 'grounded', citations }, ...extra,
}] });
const staleReply = () => reply([], { withheld: true, local_knowledge: { state: 'unavailable', citations: [] } });
const settle = () => new Promise(setImmediate);
const details = verified => React.createElement('p', null, verified.excerpt);

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return React.isValidElement(node) ? [node, ...nodes(node.props.children)] : [];
}

function environment(t) {
  const original = { fetch: global.fetch, window: global.window };
  let recheck, onFocus;
  global.window = {
    setInterval(effect, timeout) { assert.equal(timeout, 15_000); recheck = effect; return 9; },
    clearInterval(id) { assert.equal(id, 9); recheck = undefined; },
    addEventListener(event, listener) { assert.equal(event, 'focus'); onFocus = listener; },
    removeEventListener(event, listener) { assert.equal(onFocus, listener); onFocus = undefined; },
  };
  const client = load('api/client.ts');
  const chat = load('api/chat.ts', { './client': client });
  const mounted = [];
  t.after(() => { mounted.reverse().forEach(view => view.unmount()); Object.assign(global, original); });
  function mount(selected = citation, close = () => {}) {
    const view = hooks();
    mounted.push(view);
    const { EvidenceInspection, evidenceKey } = load('components/chat/EvidenceInspection.tsx', {
      react: view.react, '../../api/chat': chat, '../../api/client': client,
    });
    const render = () => view.render(EvidenceInspection, { sessionId, messageId, citation: selected,
      citationKey: evidenceKey(selected), location: 'lines 4–6', renderDetails: details, onClose: close });
    const html = () => renderToStaticMarkup(render());
    render();
    view.commit();
    return { render, html, unmount: view.unmount };
  }
  return { mount, client, recheck: () => recheck?.(), focus: () => onFocus?.() };
}

test('opens the exact authorized passage through the conversation API and renders text safely', async t => {
  const env = environment(t);
  global.fetch = async (url, options) => {
    assert.equal(url, `/api/chat/sessions/${sessionId}`);
    assert.equal(options.credentials, 'include');
    assert.equal(options.cache, 'no-store');
    return reply([{ ...citation, number: 2, excerpt: 'unrelated' }, { ...citation, excerpt: '<b>fresh passage</b>' }]);
  };
  const view = env.mount();
  assert.match(view.html(), /Checking access/);
  assert.doesNotMatch(view.html(), /cached private/);
  await settle();
  assert.match(view.html(), /fixture\.md.*Cited revision 3.*lines 4–6/);
  assert.match(view.html(), /&lt;b&gt;fresh passage&lt;\/b&gt;/);
  assert.doesNotMatch(view.html(), /cached private|unrelated|<b>fresh/);
});

test('newer revision, a different locator and a changed digest cannot replace the cited evidence', async t => {
  const env = environment(t);
  global.fetch = async () => reply([
    { ...citation, revision: 4, excerpt: 'new revision text' },
    { ...citation, line_end: 7, excerpt: 'other lines' },
    { ...citation, digest: 'new-digest', excerpt: 'other digest' },
  ]);
  const view = env.mount();
  await settle();
  assert.match(view.html(), /cited evidence is unavailable/);
  assert.doesNotMatch(view.html(), /new revision text|other lines|other digest|cached private/);
});

test('the same passage in a different assistant response cannot satisfy the selected citation', async t => {
  const env = environment(t);
  global.fetch = async () => reply([{ ...citation, excerpt: 'different assistant evidence' }], { id: 'other-answer' });
  const view = env.mount();
  await settle();
  assert.match(view.html(), /cited evidence is unavailable/);
  assert.doesNotMatch(view.html(), /different assistant evidence/);
});

test('withheld revision shows only the current revision number from the owner inventory', async t => {
  const env = environment(t);
  global.fetch = async url => url.endsWith('local-knowledge') ? Response.json({ sources: [
    { source_id: citation.source_id, revision: 5, text: 'replacement passage' },
    { source_id: 'different-source', revision: 8 },
  ] }) : staleReply();
  const view = env.mount();
  await settle();
  assert.match(view.html(), /now at revision 5\. Cited revision 3 is unavailable/);
  assert.doesNotMatch(view.html(), /replacement passage|cached private|revision 8/);
});

test('revalidation clears displayed evidence on 401 and calls the existing session end listener', async t => {
  const env = environment(t);
  let status = 200;
  global.fetch = async () => status === 200 ? reply([{ ...citation, excerpt: 'displayed evidence' }])
    : Response.json({ detail: 'private backend error' }, { status });
  env.client.observeSession();
  let reason;
  env.client.onSessionEnded(value => { reason = value; });
  const view = env.mount();
  await settle();
  assert.match(view.html(), /displayed evidence/);
  status = 401;
  env.focus();
  assert.match(view.html(), /Checking access/);
  assert.doesNotMatch(view.html(), /displayed evidence/);
  await settle();
  assert.equal(reason, 'unauthorized');
  assert.match(view.html(), /Your session ended/);
  assert.doesNotMatch(view.html(), /displayed evidence|cached private|private backend error/);
});

for (const [status, message] of [[403, /not authorized/], [404, /is unavailable/], [409, /stale or unavailable/], [503, /could not be verified/]]) {
  test(`inspection handles HTTP ${status} without exposing source text or backend details`, async t => {
    const env = environment(t);
    let denied = false;
    global.fetch = async () => denied ? Response.json({ detail: 'private response text' }, { status })
      : reply([{ ...citation, excerpt: 'prior authorized evidence' }]);
    const view = env.mount();
    await settle();
    assert.match(view.html(), /prior authorized evidence/);
    denied = true;
    env.recheck();
    await settle();
    assert.match(view.html(), message);
    assert.doesNotMatch(view.html(), /private response text|cached private|prior authorized evidence/);
  });
}

test('closing or replacing a selection aborts its request and stops rechecks even if fetch ignores abort', async t => {
  const env = environment(t);
  let resolveOld, oldSignal, calls = 0;
  const newer = { ...citation, number: 2, line: 8, line_end: 8 };
  global.fetch = async (_, options) => {
    calls++;
    if (calls !== 1) return reply([{ ...newer, excerpt: 'new selection' }]);
    oldSignal = options.signal;
    return new Promise(resolve => { resolveOld = resolve; });
  };
  const first = env.mount(citation, () => first.unmount());
  env.recheck();
  env.focus();
  assert.equal(calls, 1);
  nodes(first.render()).find(node => node.type === 'button').props.onClick();
  assert.equal(oldSignal.aborted, true);
  env.recheck();
  assert.equal(calls, 1);
  const second = env.mount(newer);
  await settle();
  resolveOld(reply([{ ...citation, excerpt: 'obsolete selection' }]));
  await settle();
  assert.match(second.html(), /new selection/);
  assert.doesNotMatch(second.html(), /obsolete selection/);
});

test('a prior account’s late evidence response cannot expire or repopulate a newer session', async t => {
  const env = environment(t);
  let resolveOld;
  env.client.observeSession();
  let ended = 0;
  env.client.onSessionEnded(() => { ended++; });
  global.fetch = () => new Promise(resolve => { resolveOld = resolve; });
  const old = env.mount();
  old.unmount();
  env.client.advanceSessionScope();
  env.client.observeSession();
  global.fetch = async () => reply([{ ...citation, excerpt: 'new account selection' }]);
  const current = env.mount();
  resolveOld(Response.json({ detail: 'private old-account response' }, { status: 401 }));
  await settle();
  assert.equal(ended, 0);
  assert.match(current.html(), /new account selection/);
  assert.doesNotMatch(current.html(), /private old-account response/);
});

test('an authorized passage with no displayable text has a distinct empty state', async t => {
  const env = environment(t);
  global.fetch = async () => reply([{ ...citation, excerpt: '' }]);
  const view = env.mount();
  await settle();
  assert.match(view.html(), /no displayable text/);
});

const inspection = load('components/chat/EvidenceInspection.tsx', { '../../api/chat': {}, '../../api/client': {} });
const localMessage = item => ({ id: messageId, role: 'assistant', timestamp: '', content: 'Response [1]',
  localKnowledge: { state: 'grounded', citations: [item] } });

test('Chat keeps citation text and makes only citations with supported exact locators actionable', () => {
  const { MessageItem } = load('components/chat/MessageItem.tsx', {
    './MarkdownContent': {}, './SourceCard': {}, '../agent/PlanTimeline': {}, '../agent/ApprovalCard': {},
  });
  const { MessageList } = load('components/chat/MessageList.tsx', { './MessageItem': { MessageItem }, './EvidenceInspection': inspection });
  const render = item => renderToStaticMarkup(React.createElement(MessageList, { messages: [localMessage(item)], evidenceSessionId: sessionId }));
  assert.match(render(citation), /fixture\.md.*lines 4–6.*revision 3.*Inspect evidence/);
  assert.doesNotMatch(render(citation), /cached private/);
  for (const invalid of [{ ...citation, line: undefined }, { ...citation, line_end: 2 },
    { ...citation, revision: 0 }, { ...citation, document_locator: { format: 'pdf', page: 2 } },
    { ...citation, document_locator: { format: 'csv', row: 3 } }]) {
    assert.match(render(invalid), /Focused inspection requires/);
    assert.doesNotMatch(render(invalid), /Inspect evidence|cached private/);
  }
  for (const locator of [{ format: 'pdf', page: 2, block: 1 }, { format: 'docx', paragraph: 2 },
    { format: 'docx', table: 1, row: 3 }, { format: 'xlsx', sheet: 'Data', range: 'A4:D4', cell: 'B4' }]) {
    assert.match(render({ ...citation, document_locator: locator }), /Inspect evidence/);
  }
});

test('selection belongs to the current conversation and account mount', () => {
  function mount() {
    const view = hooks();
    const MessageItem = () => null;
    const { MessageList } = load('components/chat/MessageList.tsx', { react: view.react,
      './MessageItem': { MessageItem }, './EvidenceInspection': inspection });
    const render = (context = sessionId) => nodes(view.render(MessageList, {
      messages: [localMessage(citation)], evidenceSessionId: context,
    })).find(node => node.type === MessageItem).props.renderEvidence(citation, 'lines 4–6', details);
    return { view, render };
  }
  const first = mount();
  const panel = tree => nodes(tree).find(node => node.type === inspection.EvidenceInspection);
  nodes(first.render()).find(node => node.type === 'button').props.onClick();
  assert.equal(panel(first.render()).props.sessionId, sessionId);
  assert.equal(panel(first.render('different-conversation')), undefined);
  first.view.commit();
  assert.equal(panel(first.render()), undefined);
  nodes(first.render()).find(node => node.type === 'button').props.onClick();
  assert.ok(panel(first.render()));
  first.view.unmount();
  assert.equal(panel(mount().render()), undefined);
  const layout = fs.readFileSync(path.resolve(__dirname, '../src/components/layout/AppLayout.tsx'), 'utf8');
  assert.match(layout, /<React\.Fragment key=\{user\.id\}>[\s\S]*<ChatWorkspace/);
  assert.match(layout, /function ChatWorkspace[\s\S]*<ChatView/);
});
