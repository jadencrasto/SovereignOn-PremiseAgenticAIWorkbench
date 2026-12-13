const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const ts = require('typescript');

function panel(request) {
  const slots = [];
  const effects = [];
  const cleanup = [];
  let cursor = 0;
  const react = {
    Fragment: 'fragment',
    useState: initial => {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef: initial => slots[cursor++] ??= { current: initial },
    useEffect: (effect, dependencies) => {
      const index = cursor++;
      if (slots[index]?.some((value, offset) => value !== dependencies[offset]) || !slots[index]) effects.push(() => { cleanup[index]?.(); cleanup[index] = effect(); });
      slots[index] = dependencies;
    },
  };
  const file = path.resolve(__dirname, '../src/components/chat/LocalDraftPanel.tsx');
  const mod = new Module(file, module);
  const jsx = (type, props) => ({ type, props, children: props.children });
  class ApiError extends Error { constructor(status) { super('PRIVATE backend detail'); this.status = status; } }
  const workflowFile = path.resolve(__dirname, '../src/api/workflows.ts');
  const workflowMod = new Module(workflowFile, module);
  workflowMod.require = () => ({ ApiError });
  workflowMod._compile(ts.transpileModule(fs.readFileSync(workflowFile, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, workflowFile);
  const localTurnsFile = path.resolve(__dirname, '../src/components/chat/localTurns.ts');
  const localTurns = new Module(localTurnsFile, module);
  localTurns._compile(ts.transpileModule(fs.readFileSync(localTurnsFile, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, localTurnsFile);
  mod.require = name => name === './localTurns' ? localTurns.exports :
    name === '../../api/workflows' ? workflowMod.exports : name === 'react' ? react : name === 'react/jsx-runtime'
    ? { jsx, jsxs: jsx, Fragment: react.Fragment } : { apiRequest: request, ApiError };
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  mod._compile(compiled, file);
  const props = { sessionId: 'owned-session', refreshKey: '1', selected: [], messages: [], onSelection: () => {} };
  function render() {
    cursor = 0;
    return mod.exports.LocalDraftPanel(props);
  }
  async function reconcile() {
    render();
    effects.splice(0).forEach(effect => effect());
    await new Promise(setImmediate);
    return render();
  }
  return { props, render, reconcile, ApiError, unmount: () => cleanup.forEach(dispose => dispose?.()) };
}

function nodes(value) {
  if (Array.isArray(value)) return value.flatMap(nodes);
  return typeof value === 'object' && value !== null ? [value, ...nodes(value.children)] : [];
}

function text(value) {
  if (Array.isArray(value)) return value.map(text).join('');
  return typeof value === 'string' || typeof value === 'number' ? String(value) : text(value?.children ?? []);
}

const action = (tree, label) => nodes(tree).find(node => node.type === 'button' && text(node) === label);
const tick = () => new Promise(setImmediate);

test('draft evidence selection keeps older selected answers visible and offers removal when evidence disappears', async () => {
  const view = panel(async () => ({ drafts: [] }));
  view.props.messages = Array.from({ length: 12 }, (_, i) => [
    { id: `turn-${i}`, role: 'user', content: `Evidence question ${i}`,
      localTurn: { state: 'completed', assistant_id: `reply-${i}` } },
    { id: `reply-${i}`, role: 'assistant', localKnowledge: { state: 'grounded' } },
  ]).flat();
  view.props.selected = ['turn-0', 'turn-11'];
  view.props.onSelection = selected => { view.props.selected = selected; };
  let tree = await view.reconcile();
  assert.match(text(tree), /Evidence question 0/);
  assert.doesNotMatch(text(tree), /Evidence question 1/);
  assert.equal(nodes(tree).filter(node => node.type === 'input' && node.props.checked).length, 2);

  view.props.messages = view.props.messages.slice(2);
  tree = view.render();
  assert.doesNotMatch(text(tree), /Evidence question 0/);
  assert.match(text(tree), /1 selected answer is unavailable/);
  action(tree, 'remove unavailable evidence').props.onClick();
  assert.deepEqual(view.props.selected, ['turn-11']);

  view.props.messages = [];
  tree = view.render();
  assert.match(text(tree), /1 selected answer is unavailable/);
  action(tree, 'remove unavailable evidence').props.onClick();
  assert.deepEqual(view.props.selected, []);
});

test('draft list distinguishes an empty conversation from a failed request', async () => {
  let fail = false;
  const view = panel(async () => {
    if (fail) throw new Error('private details');
    return { drafts: [] };
  });
  assert.match(text(view.render()), /Checking local drafts/);
  assert.match(text(await view.reconcile()), /No drafts in this conversation yet/);
  fail = true;
  view.props.refreshKey = 'new';
  const failed = text(await view.reconcile());
  assert.match(failed, /Local drafts could not be loaded/);
  assert.doesNotMatch(failed, /No drafts|private details/);
});

test('reconciled workflow preview names completed steps and still waits for approval', async () => {
  const view = panel(async () => ({ drafts: [{ ...draft, turn_id: 'completed-turn', workflow_steps: ['retrieve', 'vision', 'draft'] }] }));
  view.props.reviewTurnId = 'completed-turn';
  const tree = await view.reconcile();
  assert.equal(tree.props.open, true);
  assert.ok(nodes(tree).filter(node => node.type === 'details')[1].props.open);
  assert.match(text(tree), /Source evidence checked · Image analyzed · Draft assembled · Awaiting your local review/);
  assert.ok(action(tree, 'Confirm local review of revision 1'));
  assert.equal(action(tree, 'Export locally'), undefined);
});

const draft = {
  id: 'draft-id', revision: 1, format: 'xlsx', title: 'Pressure comparison', summary: 'Two approved sources.',
  state: 'draft', exporting: false, findings: [
    { topic: 'Working pressure', text: '8 bar', kind: 'source_value', coverage: 'supported',
      source: { label: 'register.xlsx', revision: 2, excerpt: 'P-501 8 bar' },
      field: { attribute: 'pressure', value: '8', unit: 'bar', equipment: ['P-501'], conditions: ['normal'],
        document_locator: { format: 'xlsx', sheet: 'Operating Register', cell: 'C4' } } },
    { topic: 'Image analysis', text: 'A blue surface.', kind: 'visual_interpretation',
      image: { filename: 'equipment.png', sha256: 'abc123', model: 'llava:7b' } },
  ],
};

test('draft panel restores citations and image provenance, then edits, approves and downloads the exact revision', async () => {
  let current = draft;
  const calls = [];
  const ui = panel(async (url, options) => {
    if (url.endsWith('/drafts')) return { drafts: [current] };
    const body = JSON.parse(options.body);
    calls.push({ url, method: options.method, body });
    if (options.method === 'PATCH') current = {
      ...current, revision: 2, findings: [{ ...draft.findings[0], text: body.wording[0], kind: 'user_edited' }],
    };
    if (url.endsWith('/approve')) current = { ...current, state: 'approved' };
    if (url.endsWith('/export')) current = { ...current, state: 'exported' };
    return current;
  });
  let tree = await ui.reconcile();
  for (const value of ['Operating Register!C4', 'P-501 8 bar', 'pressure · P-501 · normal',
    'Source value · 8 bar', 'equipment.png', 'llava:7b', 'abc123']) {
    assert.ok(text(tree).includes(value));
  }
  assert.equal(action(tree, 'Export locally'), undefined);
  action(tree, 'Edit').props.onClick();
  tree = ui.render();
  const input = nodes(tree).find(node => node.type === 'input' && node.props.maxLength === 2000);
  input.props.onChange({ target: { value: 'Check the reading.' } });
  action(ui.render(), 'Save revision').props.onClick();
  await tick();
  tree = ui.render();
  assert.match(text(tree), /User-edited wording, unverified/);
  assert.match(text(tree), /Original reference/);
  action(tree, 'Confirm local review of revision 2').props.onClick();
  await tick();
  action(ui.render(), 'Export locally').props.onClick();
  await tick();
  const download = nodes(ui.render()).find(node => node.type === 'a' && text(node) === 'Download XLSX');
  assert.equal(download.props.href, '/api/chat/sessions/owned-session/drafts/draft-id/download?revision=2');
  assert.deepEqual(calls.map(call => [call.method, call.body.revision]), [['PATCH', 1], ['POST', 2], ['POST', 2]]);
});

test('draft panel cancels a pending export, shows the error and lets the owner retry', async () => {
  let approved = { ...draft, state: 'approved' };
  let interrupt;
  let exports = 0;
  const ui = panel(async url => {
    if (url.endsWith('/drafts')) return { drafts: [approved] };
    if (url.endsWith('/cancel-export')) {
      interrupt(new Error('The export was cancelled.'));
      return approved;
    }
    if (++exports === 1) return new Promise((_, reject) => { interrupt = reject; });
    approved = { ...approved, state: 'exported' };
    return approved;
  });
  action(await ui.reconcile(), 'Export locally').props.onClick();
  assert.match(text(ui.render()), /Generating local export/);
  action(ui.render(), 'Cancel export').props.onClick();
  await tick();
  assert.match(text(ui.render()), /The local export could not be completed/);
  assert.equal(nodes(ui.render()).some(node => node.type === 'a'), false);
  action(ui.render(), 'Export locally').props.onClick();
  await tick();
  assert.ok(text(ui.render()).includes('Download XLSX'));
});

test('revision comparison is read-only and chat receives the current draft revision', async () => {
  const targets = [];
  const routes = [];
  const current = { ...draft, revision: 2, history: [1], change: {
    parent: 1, operation: 'shorten', sections: ['Executive summary'], added: 0, removed: 0, unverified: 0,
  } };
  const ui = panel(async url => {
    routes.push(url);
    if (url.endsWith('/drafts')) return { drafts: [current] };
    assert.ok(url.endsWith('/draft-id/revisions/1'));
    return { ...draft, historical: true, state: 'exported', summary: 'Earlier wording.' };
  });
  ui.props.onDraftTarget = target => targets.push(target);
  const tree = await ui.reconcile();
  action(tree, 'Refine this draft').props.onClick();
  assert.deepEqual(targets, [{ id: 'draft-id', revision: 2 }]);
  nodes(tree).find(node => node.type === 'select').props.onChange({ target: { value: '1' } });
  await tick();
  const showing = ui.render();
  assert.match(text(showing), /Revision 1.*read-only/);
  assert.match(text(showing), /Local export recorded/);
  assert.match(text(showing), /Earlier wording/);
  assert.equal(action(showing, 'Confirm local review of revision 1'), undefined);
  assert.equal(nodes(showing).some(node => node.type === 'a'), false);
  assert.ok(action(showing, 'Confirm local review of revision 2'));
  assert.equal(routes.length, 2);
});

for (const [status, message] of [
  [403, /not authorized/], [404, /requested draft, revision or workflow is unavailable/],
  [409, /requested revision is stale/], [422, /input or requested format is unsupported/],
  [503, /capability is currently unavailable/],
]) {
  test(`local draft action handles HTTP ${status} and refreshes safely`, async () => {
    let reads = 0;
    const ui = panel(async url => {
      if (url.endsWith('/drafts')) {
        reads++;
        return { drafts: [reads === 1 ? draft : { ...draft, revision: 2, state: 'stale' }] };
      }
      throw new ui.ApiError(status);
    });
    action(await ui.reconcile(), 'Confirm local review of revision 1').props.onClick();
    await tick();
    const tree = await ui.reconcile();
    assert.match(text(tree), message);
    assert.match(text(tree), /revision 2 · Evidence changed/);
    assert.doesNotMatch(text(tree), /PRIVATE|Download XLSX/);
    assert.equal(reads, 2);
  });
}

test('export is submitted once and old conversation completion cannot update the new panel', async () => {
  let resolve, signal, exports = 0;
  const ui = panel(async (url, opts) => {
    if (url.includes('new-session')) return { drafts: [{ ...draft, title: 'New conversation', state: 'cancelled' }] };
    if (url.endsWith('/drafts')) return { drafts: [{ ...draft, state: 'approved' }] };
    exports++;
    signal = opts.signal;
    return new Promise(done => { resolve = done; });
  });
  const submit = action(await ui.reconcile(), 'Export locally').props.onClick;
  submit(); submit();
  assert.equal(exports, 1);
  assert.doesNotMatch(text(ui.render()), /Download XLSX/);
  ui.props.sessionId = 'new-session';
  assert.doesNotMatch(text(ui.render()), /Pressure comparison/);
  await ui.reconcile();
  assert.equal(signal.aborted, true);
  await ui.reconcile();
  resolve({ ...draft, state: 'exported' });
  await tick();
  assert.match(text(ui.render()), /New conversation.*Cancelled/);
  assert.doesNotMatch(text(ui.render()), /Pressure comparison|Download XLSX/);
});

test('switching retained revisions aborts obsolete history responses', async () => {
  const requests = [];
  const ui = panel(async (url, options) => url.endsWith('/drafts')
    ? { drafts: [{ ...draft, revision: 3, history: [1, 2] }] }
    : new Promise(resolve => requests.push({ resolve, signal: options.signal })));
  const tree = await ui.reconcile();
  const select = nodes(tree).find(node => node.type === 'select').props.onChange;
  select({ target: { value: '1' } });
  select({ target: { value: '2' } });
  assert.equal(requests[0].signal.aborted, true);
  requests[1].resolve({ ...draft, revision: 2, title: 'Selected revision' });
  requests[0].resolve({ ...draft, title: 'Obsolete revision' });
  await tick();
  assert.match(text(ui.render()), /Selected revision/);
  assert.doesNotMatch(text(ui.render()), /Obsolete revision/);
  ui.unmount();
});

test('workflow review identifies saved turn drafts and does not approve them', async () => {
  const requests = [];
  let returned = 0;
  const ui = panel(async (url, options) => {
    requests.push({ url, method: options.method });
    return { drafts: [{ ...draft, turn_id: 'origin', revision_turn_id: 'refinement' }] };
  });
  ui.props.activityReviewTurnId = 'refinement';
  ui.props.onBackToActivity = () => { returned++; };
  const tree = await ui.reconcile();
  assert.match(text(tree), /Drafts linked to this turn are marked below/);
  assert.match(text(tree), /Linked to selected turn/);
  assert.ok(action(tree, 'Confirm local review of revision ' + draft.revision));
  assert.equal(action(tree, 'Export locally'), undefined);
  action(tree, 'Back to workflow activity').props.onClick();
  assert.equal(returned, 1);
  assert.deepEqual(requests, [{ url: '/api/chat/sessions/owned-session/drafts', method: undefined }]);
  ui.props.activityReviewTurnId = 'other';
  assert.match(text(ui.render()), /No listed draft is linked to this turn/);
});
