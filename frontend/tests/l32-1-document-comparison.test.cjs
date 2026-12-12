const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const source = (id, revision = 1, label = `${id}.txt`) => ({
  source_id: id.repeat(32), digest: String(revision).repeat(64), revision, label, passages: 2,
});
const before = source('a');
const after = { ...source('b', 1, 'manual.pdf'), document: { format: 'pdf', status: 'ready', warnings: [] } };
const key = item => `${item.source_id}:${item.revision}:${item.digest}`;
const ref = ({ source_id, revision, digest }) => ({ source_id, revision, digest });
const fixtureResult = (first = before, second = after) => ({
  comparison_id: 'a'.repeat(64),
  first: { ...first, format: 'txt' }, second: { ...second, format: 'pdf' }, unchanged_lines: 3,
  changes: [{ id: 'change-1', kind: 'modified', first: [{ line: 3, text: 'Do not exceed -2.50 bar.' }],
    second: [{ line: 4, text: 'Do exceed -2.5 psi.', document_locator: { format: 'pdf', page: 2, block: 1 } }] }],
});
const tick = () => new Promise(setImmediate);

function mount(t) {
  let cursor = 0;
  const slots = [], effects = [], calls = [];
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useEffect(effect, deps) {
      const i = cursor++;
      if (!effects[i] || deps.some((value, index) => value !== effects[i].deps[index])) {
        effects[i]?.cleanup?.();
        effects[i] = { deps, cleanup: effect() };
      }
    },
  };
  const jsx = (type, props) => ({ type, props });
  class ApiError extends Error { constructor(status, code) { super('private detail'); this.status = status; this.code = code; } }
  const apiRequest = (url, options) => new Promise((resolve, reject) => {
    calls.push({ url, options, resolve, reject });
  });
  const file = path.resolve(__dirname, '../src/components/chat/DocumentComparison.tsx');
  const mod = new Module(file, module);
  mod.require = name => ({ react, 'react/jsx-runtime': { jsx, jsxs: jsx }, '../../api/client': { ApiError, apiRequest } })[name];
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, file);
  const props = { sources: [before, after], checking: false };
  const render = () => {
    cursor = 0;
    return mod.exports.DocumentComparison(props);
  };
  const children = value => typeof value?.type === 'function' ? value.type(value.props) : value?.props?.children;
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) :
    value && typeof value === 'object' ? [value, ...nodes(children(value))] : [];
  const text = value => Array.isArray(value) ? value.map(text).join('') :
    value && typeof value === 'object' ? text(children(value)) : ['string', 'number'].includes(typeof value) ? String(value) : '';
  const select = (index, source) => nodes(render()).filter(node => node.type === 'select')[index].props.onChange({
    target: { value: key(source) },
  });
  const compare = () => nodes(render()).find(node => node.type === 'button').props;
  const actions = label => nodes(render()).filter(node => node.type === 'button' && text(node) === label).map(node => node.props);
  const reviewControls = () => nodes(render()).filter(node => node.type === 'select').slice(2).map(node => node.props);
  const unmount = () => effects.forEach(effect => effect.cleanup?.());
  t.after(unmount);
  return { props, calls, select, compare, actions, reviewControls, text: () => text(render()), ApiError, unmount };
}

test('comparison requires an explicit exact pair and shows changed extracted lines and native locators', async t => {
  const view = mount(t);
  assert.equal(view.compare().disabled, true);
  view.select(0, before);
  assert.equal(view.compare().disabled, true);
  view.select(1, after);
  assert.match(view.text(), /manual.pdf · PDF · revision 1/);
  assert.equal(view.calls.length, 0);
  view.compare().onClick();
  assert.deepEqual(JSON.parse(view.calls[0].options.body), { first: ref(before), second: ref(after) });
  assert.equal(view.calls[0].options.cache, 'no-store');
  view.calls[0].resolve(fixtureResult());
  await tick();
  assert.match(view.text(), /Modified \(1\)/);
  assert.match(view.text(), /Do not exceed -2.50 bar/);
  assert.match(view.text(), /Extracted line 4 · page 2, block 1/);
  assert.match(view.text(), /revision 1 · ID b{32}/);
});

test('late responses, replaced selections and stale errors never switch to a newer revision', async t => {
  const view = mount(t);
  const latest = source('a', 2);
  view.select(0, before);
  view.select(1, after);
  view.compare().onClick();
  view.props.sources = [latest, after];
  assert.match(view.text(), /selected revision is no longer current/);
  assert.ok(view.calls[0].options.signal.aborted);
  view.calls[0].resolve(fixtureResult());
  await tick();
  assert.doesNotMatch(view.text(), /Before evidence/);
  assert.equal(view.compare().disabled, true);
  view.select(0, latest);
  view.compare().onClick();
  view.calls[1].reject(new view.ApiError(409));
  await tick();
  assert.match(view.text(), /explicitly reselect/);
  assert.doesNotMatch(view.text(), /private detail/);
  assert.equal(view.compare().disabled, true);
  view.select(1, before);
  view.select(1, after);
  view.compare().onClick();
  view.calls[2].resolve({ ...fixtureResult(latest, after), changes: [] });
  await tick();
  assert.match(view.text(), /No differences in the registered extracted text/);
});

test('unsupported, partial and same-source selections cannot send a comparison request', t => {
  const view = mount(t);
  const partial = { ...after, document: { ...after.document, status: 'partial', warnings: ['Partial'] } };
  const sheet = { ...source('c'), document: { format: 'xlsx', status: 'ready', warnings: [] } };
  view.props.sources = [before, partial, sheet];
  view.select(0, before);
  view.select(1, partial);
  assert.match(view.text(), /complete extraction/);
  assert.equal(view.compare().disabled, true);
  view.select(1, sheet);
  assert.match(view.text(), /worksheet-aware/);
  assert.equal(view.compare().disabled, true);
  view.select(1, before);
  assert.match(view.text(), /two different sources/);
  assert.equal(view.compare().disabled, true);
  assert.equal(view.calls.length, 0);
});

test('changing the selected source aborts the old read and an unknown inventory withholds results', async t => {
  const view = mount(t);
  const other = source('c');
  view.props.sources = [before, after, other];
  view.select(0, before);
  view.select(1, after);
  view.compare().onClick();
  view.select(1, other);
  assert.ok(view.calls[0].options.signal.aborted);
  view.compare().onClick();
  view.calls[0].resolve(fixtureResult());
  view.calls[1].resolve(fixtureResult(before, other));
  await tick();
  assert.match(view.text(), /After · c.txt/);
  assert.doesNotMatch(view.text(), /After · manual.pdf/);
  view.props.sources = undefined;
  assert.match(view.text(), /Source revisions could not be confirmed/);
  assert.doesNotMatch(view.text(), /selected revision is no longer current|Before evidence/);
});

const model = 'ollama/local-fixture';
const interpretation = (id = 'change-1') => ({
  model, comparison_id: 'a'.repeat(64),
  interpretation: {
    change_id: id, classification: 'review_recommended', change_summary: 'Text differed.',
    explanation: 'Review limit wording.', uncertainty: 'Actual effects are unknown.',
    evidence: [{ side: 'first', line: 3 }, { side: 'second', line: 4 }],
  },
});

async function loadComparison(view, result = fixtureResult()) {
  view.select(0, before);
  view.select(1, after);
  view.compare().onClick();
  view.calls[0].resolve(result);
  await tick();
}

test('interpretation is explicit, uses the selected model and attaches evidence and review notes to the change', async t => {
  const view = mount(t);
  view.props.model = model;
  const result = fixtureResult();
  result.changes.push({ id: 'change-2', kind: 'added', first: [], second: [{ line: 8, text: 'New text.' }] });
  await loadComparison(view, result);
  assert.equal(view.calls.length, 1);
  const actions = view.actions('Interpret this change');
  assert.equal(actions.length, 2);
  // Grouped order is Added, then Modified.
  actions[1].onClick();
  assert.deepEqual(JSON.parse(view.calls[1].options.body), {
    first: ref(before), second: ref(after), comparison_id: result.comparison_id, change_id: 'change-1', model,
  });
  view.calls[1].resolve(interpretation());
  await tick();
  assert.match(view.text(), /AI-assisted interpretation · Review recommended/);
  assert.match(view.text(), /Extracted line 4 · page 2, block 1 · Cited in interpretation/);
  view.reviewControls()[1].onChange({ target: { value: 'investigate' } });
  assert.deepEqual(view.reviewControls().map(control => control.value), ['', 'investigate']);
  assert.equal(view.calls.length, 2);
});

test('model timeout, malformed interpretation and cancellation preserve deterministic changes', async t => {
  const view = mount(t);
  await loadComparison(view);
  assert.equal(view.actions('Interpret this change')[0].disabled, true);
  view.props.model = model;
  view.actions('Interpret this change')[0].onClick();
  view.calls[1].reject(new view.ApiError(504, 'MODEL_TIMEOUT'));
  await tick();
  assert.match(view.text(), /local model timed out/);
  assert.match(view.text(), /Do not exceed -2.50 bar/);
  view.actions('Interpret this change')[0].onClick();
  view.calls[2].resolve(interpretation('change-99'));
  await tick();
  assert.match(view.text(), /interpretation could not be confirmed/);
  assert.doesNotMatch(view.text(), /AI-assisted interpretation/);
  view.actions('Interpret this change')[0].onClick();
  view.actions('Cancel interpretation')[0].onClick();
  assert.ok(view.calls[3].options.signal.aborted);
  view.calls[3].resolve(interpretation());
  await tick();
  assert.doesNotMatch(view.text(), /AI-assisted interpretation/);
  assert.match(view.text(), /Modified \(1\)/);
});

test('reselection and a server revision conflict remove obsolete interpretation state', async t => {
  const view = mount(t);
  view.props.model = model;
  await loadComparison(view);
  view.actions('Interpret this change')[0].onClick();
  view.select(1, before);
  assert.ok(view.calls[1].options.signal.aborted);
  view.calls[1].resolve(interpretation());
  await tick();
  assert.doesNotMatch(view.text(), /AI-assisted interpretation/);
  view.select(1, after);
  view.compare().onClick();
  view.calls[2].resolve(fixtureResult());
  await tick();
  view.actions('Interpret this change')[0].onClick();
  view.calls[3].reject(new view.ApiError(409));
  await tick();
  assert.match(view.text(), /Refresh the source list, reselect, and compare again/);
  assert.doesNotMatch(view.text(), /Before evidence/);
  assert.equal(view.compare().disabled, true);
});

test('unmounting the account workspace aborts interpretation and leaves a new workspace empty', async t => {
  const original = mount(t);
  original.props.model = model;
  await loadComparison(original);
  original.actions('Interpret this change')[0].onClick();
  original.unmount();
  assert.ok(original.calls[1].options.signal.aborted);
  const fresh = mount(t);
  original.calls[1].resolve(interpretation());
  await tick();
  assert.doesNotMatch(fresh.text(), /AI-assisted interpretation/);
  assert.equal(fresh.compare().disabled, true);
  assert.equal(fresh.calls.length, 0);
});
