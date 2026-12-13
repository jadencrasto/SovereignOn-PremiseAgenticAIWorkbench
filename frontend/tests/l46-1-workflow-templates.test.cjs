const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const first = {
  id: 'technical_document_analysis', version: 1, name: 'Technical Document Analysis', purpose: 'Review a document.',
  inputs: [{ id: 'question', label: 'Technical question', kind: 'text', required: true, max_length: 600 }],
  source_count: 1, available_formats: ['txt'], availability: 'available',
  stages: ['Check exact citations'], output: 'Evidence and gaps', limitations: 'Bounded analysis', review: 'Review exact revisions',
};
const second = { ...first, id: 'compare_documented_requirements', name: 'Compare Documented Requirements',
  source_count: 2, inputs: [{ id: 'attribute', label: 'Technical attribute', kind: 'attribute', required: true }],
  attributes: ['pressure', 'inspection_interval'] };
const source = { source_id: 'doc', revision: 1, digest: '1'.repeat(64), label: 'Manual.txt', passages: 3 };
const treeNodes = item => Array.isArray(item) ? item.flatMap(treeNodes) :
  item && typeof item === 'object' ? [item, ...treeNodes(item.props.children)] : [];
const text = item => Array.isArray(item) ? item.map(text).join(' ') :
  item?.props ? text(item.props.children) : typeof item === 'string' || typeof item === 'number' ? String(item) : '';
const tick = () => new Promise(setImmediate);
const confirmButton = view => treeNodes(view.render()).find(node => node.type === 'button' &&
  text(node) === 'Confirm and run template');

function fixture(overrides = {}) {
  const calls = [];
  const slots = [];
  const effects = [];
  const cleanups = [];
  let cursor = 0;
  let closed = 0;
  const jsx = (type, props) => ({ type, props });
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef(value) { return slots[cursor++] ??= { current: value }; },
    useCallback(callback) { return slots[cursor++] ??= callback; },
    useEffect(effect, deps) {
      const index = cursor++;
      if (!slots[index] || deps.some((dep, i) => dep !== slots[index][i])) {
        effects.push(() => { cleanups[index]?.(); cleanups[index] = effect(); });
      }
      slots[index] = deps;
    },
  };
  const api = {
    listWorkflowTemplates: async () => ({ templates: [first, second] }),
    previewWorkflowTemplate: async (configuration, _session, _turn, signal) => {
      const { template_id, version, sources: refs, ...inputs } = configuration;
      const template = [first, second].find(row => row.id === template_id && row.version === version);
      calls.push({ template, refs, inputs, signal });
      return { template, inputs, sources: refs.map(ref => ({ ...ref, label: source.label, format: 'txt' })),
        state: 'confirmation_required', objective: 'Bound question', model: 'ollama/configured',
        expires_at: Math.floor(Date.now() / 1000) + 60, preview: 'a'.repeat(64) };
    },
    workflowRequestMessage: (_error, fallback) => fallback,
    ...overrides,
  };
  const file = path.resolve(__dirname, '../src/components/chat/WorkflowTemplates.tsx');
  const mod = new Module(file, module);
  mod.require = name => ({ react, 'react/jsx-runtime': { jsx, jsxs: jsx }, '../../api/workflows': api,
    '../../api/client': { ApiError: class extends Error {} } })[name];
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, file);
  const confirmations = [];
  const props = { sources: [source], knowledgeAvailable: true, contextKey: 'model',
    prepareSession: async () => 'owned', onConfirm: command => { confirmations.push(command); return true; },
    onClose: () => { closed++; } };
  const render = () => {
    cursor = 0;
    const tree = mod.exports.WorkflowTemplates(props);
    effects.splice(0).forEach(effect => effect());
    return tree;
  };
  const find = (type, inputType) => treeNodes(render()).find(node => node.type === type &&
    (!inputType || node.props.type === inputType));
  return { props, render, find, calls, confirmations, closed: () => closed, unmount: () => cleanups.forEach(cleanup => cleanup?.()),
    configure(value = 'How much pressure?') {
      find('input', 'radio').props.onChange();
      treeNodes(render()).find(node => node.type === 'input' && node.props.maxLength === 600)
        .props.onChange({ target: { value } });
      find('input', 'checkbox').props.onChange({ target: { checked: true } });
    },
    submit: () => find('form').props.onSubmit({ preventDefault() {} }),
  };
}

test('loads both versioned options and renders a preview from exact registered refs only', async () => {
  const view = fixture();
  assert.match(text(view.render()), /Loading templates/);
  await tick();
  assert.match(text(view.render()), /Technical Document Analysis.*Compare Documented Requirements/);
  view.configure('  How much pressure?  ');
  await view.submit();
  assert.equal(view.calls.length, 1);
  const [{ refs, inputs }] = view.calls;
  assert.deepEqual(refs, [{ source_id: 'doc', revision: 1, digest: source.digest }]);
  assert.deepEqual(inputs, { question: 'How much pressure?' });
  assert.match(text(view.render()), /Review before confirming/);
  assert.deepEqual(view.confirmations, []);
  const confirm = treeNodes(view.render()).find(node => node.type === 'button' && text(node) === 'Confirm and run template');
  confirm.props.onClick();
  confirm.props.onClick();
  assert.equal(view.confirmations.length, 1);
  assert.equal(view.confirmations[0].workflow_template.confirmed, true);
  assert.deepEqual(view.confirmations[0].workflow_template.configuration.sources, refs);
  view.props.sources = [{ ...source, revision: 2, digest: '2'.repeat(64) }];
  assert.match(text(view.render()), /Reselect the exact revisions/);
  assert.doesNotMatch(text(view.render()), /Template preview ready/);
  view.render().props.onKeyDown({ key: 'Escape' });
  assert.equal(view.closed(), 1);
});

test('missing inputs and source count stop preview before the request', async () => {
  const view = fixture();
  view.render();
  await tick();
  view.configure('');
  await view.submit();
  assert.match(text(view.render()), /Technical question is required/);
  treeNodes(view.render()).filter(node => node.type === 'input' && node.props.type === 'radio')[1].props.onChange();
  view.find('select').props.onChange({ target: { value: 'pressure' } });
  await view.submit();
  assert.match(text(view.render()), /Select 2 current/);
  assert.deepEqual(view.calls, []);
});

test('an unconfirmed inventory pauses confirmation and an equivalent refresh preserves the signed preview', async () => {
  const view = fixture();
  view.render();
  await tick();
  view.configure();
  await view.submit();
  view.props.sources = undefined;
  const paused = confirmButton(view);
  assert.ok(paused?.props.disabled);
  paused.props.onClick();
  assert.equal(view.confirmations.length, 0);
  view.props.sources = [{ ...source }, { ...source, source_id: 'other', revision: 2 }];
  assert.equal(confirmButton(view).props.disabled, false);
  confirmButton(view).props.onClick();
  assert.equal(view.calls.length, 1);
  assert.equal(view.confirmations[0].workflow_template.preview, 'a'.repeat(64));
  assert.deepEqual(view.confirmations[0].workflow_template.configuration.sources, view.calls[0].refs);
});

for (const [change, rows] of [
  ['revision', [{ ...source, revision: 2 }]],
  ['digest', [{ ...source, digest: '2'.repeat(64) }]],
  ['format', [{ ...source, document: { format: 'pdf' } }]],
  ['passages', [{ ...source, passages: 0 }]],
  ['withdrawal', [{ ...source, source_id: 'same-content-replacement' }]],
]) {
  test(`a material ${change} invalidates preparation even if the old inventory reappears`, async () => {
    const view = fixture();
    view.render();
    await tick();
    view.configure();
    await view.submit();
    const previousInventory = view.props.sources;
    view.props.sources = rows;
    assert.equal(confirmButton(view), undefined);
    view.props.sources = previousInventory;
    assert.equal(confirmButton(view), undefined);
    assert.equal(view.calls.length, 1);
  });
}

test('a deferred handoff releases the same preview and a successful handoff keeps the latch', async () => {
  const view = fixture();
  const attempts = [];
  view.props.onConfirm = command => {
    attempts.push(command);
    return attempts.length > 1;
  };
  view.render();
  await tick();
  view.configure();
  await view.submit();
  const confirm = () => treeNodes(view.render()).find(node => node.type === 'button' && text(node) === 'Confirm and run template');
  confirm().props.onClick();
  assert.ok(confirm());
  confirm().props.onClick();
  confirm().props.onClick();
  assert.equal(view.calls.length, 1);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);

  treeNodes(view.render()).find(node => node.type === 'input' && node.props.maxLength === 600)
    .props.onChange({ target: { value: 'Edited question' } });
  assert.equal(confirm(), undefined);
  await view.submit();
  confirm().props.onClick();
  assert.equal(attempts.length, 3);
  assert.notEqual(attempts[2].turn_id, attempts[1].turn_id);

  view.props.contextKey = 'replacement context';
  assert.equal(confirm(), undefined);
  treeNodes(view.render()).filter(node => node.type === 'input' && node.props.type === 'radio')[1].props.onChange();
  assert.equal(confirm(), undefined);
});

test('input changes and teardown abort pending preview, even when the response arrives', async () => {
  let finish, signal;
  const view = fixture({ previewWorkflowTemplate(inputs, _session, _turn, current) {
    signal = current;
    return new Promise(resolve => { finish = () => resolve({ template: first, inputs, sources: [source], state: 'confirmation_required' }); });
  } });
  view.render();
  await tick();
  view.configure();
  const pending = view.submit();
  await tick();
  treeNodes(view.render()).find(node => node.type === 'input' && node.props.maxLength === 600)
    .props.onChange({ target: { value: 'Edited question' } });
  assert.equal(signal.aborted, true);
  finish();
  await pending;
  assert.doesNotMatch(text(view.render()), /Template preview ready/);
  const next = view.submit();
  await tick();
  view.unmount();
  assert.equal(signal.aborted, true);
  finish();
  await next;
});

test('an expired deferred preview cannot be confirmed and a fresh preview can', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const view = fixture();
  view.props.onConfirm = () => false;
  view.render();
  await tick();
  view.configure();
  await view.submit();
  const confirm = () => treeNodes(view.render()).find(node => node.type === 'button' && text(node) === 'Confirm and run template');
  confirm().props.onClick();
  now += 61_000;
  view.props.onConfirm = command => { view.confirmations.push(command); return true; };
  confirm().props.onClick();
  assert.match(text(view.render()), /Template preview expired/);
  assert.deepEqual(view.confirmations, []);
  await view.submit();
  confirm().props.onClick();
  assert.equal(view.confirmations.length, 1);
});

test('expiry during refresh prevents confirmation when unchanged inventory returns', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const view = fixture();
  view.render();
  await tick();
  view.configure();
  await view.submit();
  view.props.sources = undefined;
  assert.equal(confirmButton(view).props.disabled, true);
  now += 61_000;
  view.props.sources = [{ ...source }];
  assert.equal(confirmButton(view).props.disabled, true);
  assert.match(text(view.render()), /Template preview expired/);
  assert.equal(view.confirmations.length, 0);
});

test('equivalent inventory refresh does not abort preparation, while an execution context change retires it', async () => {
  const view = fixture();
  view.render();
  await tick();
  view.configure();
  const pending = view.submit();
  view.props.sources = undefined;
  view.render();
  await pending;
  assert.equal(view.calls[0].signal.aborted, false);
  view.props.sources = [{ ...source }];
  assert.equal(confirmButton(view).props.disabled, false);
  view.props.contextKey = 'model readiness or conversion eligibility changed';
  assert.equal(confirmButton(view), undefined);
  view.props.contextKey = 'model';
  assert.equal(confirmButton(view), undefined);
});

test('empty and failed catalog states are distinct', async () => {
  const empty = fixture({ listWorkflowTemplates: async () => ({ templates: [] }) });
  const failed = fixture({ listWorkflowTemplates: async () => { throw new Error('offline'); } });
  empty.render();
  failed.render();
  await tick();
  assert.match(text(empty.render()), /No templates are available/);
  assert.match(text(failed.render()), /Templates could not be loaded/);
});

test('historical context is read-only and a new invocation uses current explicit selections and preparation', async () => {
  const view = fixture();
  view.props.historicalContext = { template: { id: first.id, version: 99 }, objective: 'Previous objective',
    sources: [{ ...source, revision: 9 }] };
  view.render();
  await tick();
  assert.match(text(view.render()), /Historical workflow context.*Version\s+99.*unavailable.*Previous objective.*Historical revision unavailable/);
  assert.equal(view.find('input', 'radio').props.checked, false);
  assert.equal(view.find('form'), undefined);
  view.find('input', 'radio').props.onChange();
  assert.equal(view.find('input', 'checkbox').props.checked, false);
  assert.equal(treeNodes(view.render()).find(node => node.props.maxLength === 600).props.value, '');
  assert.deepEqual(view.calls, []);
  view.configure('A new question');
  await view.submit();
  assert.equal(view.calls[0].refs[0].revision, 1);
  assert.deepEqual(view.calls[0].inputs, { question: 'A new question' });
  assert.deepEqual(view.confirmations, []);
  confirmButton(view).props.onClick();
  assert.equal(view.confirmations[0].attempt, 1);
  assert.match(view.confirmations[0].turn_id, /^[a-f0-9-]{36}$/);
  assert.equal(view.confirmations[0].workflow_template.preview, 'a'.repeat(64));
  assert.ok(view.confirmations[0].workflow_template.expires_at > Date.now() / 1000);
});

test('a deprecated historical version stays unselected beside the available replacement', async () => {
  const old = { ...first, version: 1, availability: 'deprecated' };
  const current = { ...first, version: 2 };
  const view = fixture({ listWorkflowTemplates: async () => ({ templates: [old, current] }) });
  view.props.historicalContext = { template: { id: old.id, version: old.version }, objective: 'Old objective', sources: [] };
  view.render();
  await tick();
  assert.match(text(view.render()), /This historical version is deprecated/);
  const options = treeNodes(view.render()).filter(node => node.type === 'input' && node.props.type === 'radio');
  assert.equal(options.length, 2);
  assert.ok(options.every(option => option.props.checked === false));
  assert.equal(view.find('form'), undefined);
  assert.equal(view.calls.length, 0);
});
