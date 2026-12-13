const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

function activity(messages, more = {}) {
  const slots = [];
  let cursor = 0;
  const jsx = (type, props) => ({ type, props });
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = value; }];
    },
  };
  const file = path.resolve(__dirname, '../src/components/chat/LocalWorkflowActivity.tsx');
  const mod = new Module(file, module);
  mod.require = name => name === 'react' ? react : { jsx, jsxs: jsx };
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, file);
  const props = { sessionId: 'owned', messages, ...more };
  const render = () => { cursor = 0; return mod.exports.LocalWorkflowActivity(props); };
  return { props, render, choose: label => button(render(), label).props.onClick() };
}

const nodes = value => Array.isArray(value) ? value.flatMap(nodes) :
  value && typeof value === 'object' ? [value, ...nodes(value.props?.children)] : [];
const text = value => Array.isArray(value) ? value.map(text).join(' ').replace(/\s+/g, ' ').trim() :
  typeof value === 'string' || typeof value === 'number' ? String(value) : text(value?.props?.children ?? []);
const button = (tree, label) => nodes(tree).find(node => node.type === 'button' && text(node).trim() === label);
const user = (id, attempt, state, more = {}) => ({
  id, role: 'user', content: 'Compare the readings', localTurn: { attempt, state, model: 'local', ...more },
});
const answer = (id, more = {}) => ({ id, role: 'assistant', content: 'Saved answer', ...more });

test('saved checkpoints stay ordered and a failed final step stays partial', () => {
  const view = activity([user('turn', 2, 'failed', {
    workflow_progress: ['retrieve', 'compare'], error_code: 'LOCAL_DRAFT_FAILED',
  })]);
  const tree = view.render();
  assert.match(text(tree), /Attempt 2 · Failed · partial work recorded/);
  assert.match(text(tree), /Source retrieval · Recorded checkpoint.*Evidence comparison · Recorded checkpoint/);
  assert.match(text(tree), /draft could not be assembled/);
  assert.match(text(tree), /Later steps may be unrecorded/);
  assert.equal(nodes(tree).filter(node => node.props.role === 'status').length, 1);
  assert.match(button(tree, 'Inspection').props.className, /focus-visible:outline/);
  view.choose('Inspection');
  assert.match(text(view.render()), /No saved response is available to inspect/);
});

test('waiting for clarification and terminal states use saved outcomes', () => {
  for (const [state, label] of [['running', 'Running'], ['waiting_clarification', 'Needs input'],
    ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['interrupted', 'Interrupted · outcome unconfirmed']]) {
    const view = activity([user('turn', 1, state)]);
    assert.ok(text(view.render()).includes('Attempt 1 · ' + label));
    assert.doesNotMatch(text(view.render()), /Recorded checkpoint/);
  }
  assert.match(text(activity([user('turn', 1, 'failed', { error_code: 'MODEL_UNAVAILABLE' })]).render()), /model was unavailable/);
});

test('stream previews are provisional and an older selection cannot inherit a new attempt reply', () => {
  const inflight = { session_id: 'owned', turn_id: 'turn', attempt: 1, message: 'Calculate' };
  const preview = answer('preview-turn', {
    localPreview: true, localPreviewAttempt: 1, isStreaming: true,
    localKnowledge: { state: 'grounded', citations: [{ number: 1, label: 'provisional.pdf', revision: 1 }] },
  });
  const view = activity([preview], { pending: inflight });
  assert.match(text(view.render()), /Waiting for acknowledgement/);
  assert.ok(button(view.render(), 'Open reported stream activity'));
  const picker = nodes(view.render()).find(node => node.type === 'select');
  picker.props.onChange({ target: { value: JSON.stringify(['turn', 1]) } });
  view.props.messages = [{ ...preview, isStreaming: false, checkingLocalOutcome: true }];
  assert.match(text(view.render()), /Checking saved outcome/);
  view.choose('Outcome');
  assert.match(text(view.render()), /Saved objective unavailable.*No saved response is available.*Evidence coverage is unconfirmed/);
  assert.equal(button(view.render(), 'Inspect cited passages'), undefined);
  view.choose('Inspection');
  assert.equal(button(view.render(), 'Open saved response'), undefined);
  assert.equal(button(view.render(), 'Inspect citation 1 · provisional.pdf · Revision 1'), undefined);
  view.props.pending = undefined;
  view.props.messages = [user('turn', 2, 'completed', { assistant_id: 'new' }), answer('new')];
  assert.match(text(view.render()), /Attempt 1 · Attempt unavailable in current history/);
  assert.equal(button(view.render(), 'Open saved response'), undefined);
  picker.props.onChange({ target: { value: '' } });
  assert.ok(button(view.render(), 'Open saved response'));
});

test('a pending attempt from a different conversation never supplies activity', () => {
  const view = activity([answer('preview-turn', { localPreview: true, localPreviewAttempt: 1, isStreaming: true })], {
    pending: { session_id: 'other', turn_id: 'turn', attempt: 1, message: 'Private' },
  });
  assert.equal(view.render(), null);
  view.props.pending = { session_id: 'owned', turn_id: 'turn', attempt: 2, message: 'New attempt' };
  assert.equal(button(view.render(), 'Open reported stream activity'), undefined);
  assert.match(text(view.render()), /Attempt 2 · Submission outcome unconfirmed/);
});

test('inspection opens the existing exact citation control on the linked saved reply', t => {
  const view = activity([user('turn', 1, 'completed', {
    assistant_id: 'exact', template: { id: 'compare_documented_requirements', version: 1 },
  }), answer('exact', {
    localKnowledge: { state: 'grounded', citations: [{ passage_id: 'p', number: 3, label: 'manual', revision: 7, excerpt: 'private excerpt',
      document_locator: { format: 'xlsx', sheet: 'Operating Register', row: 4, range: 'A4:C4' } }] },
    toolEvents: [{ tool: 'calculator', type: 'tool_result', success: true }],
  })]);
  const original = global.document;
  const opened = [];
  const evidence = { tagName: 'DETAILS', querySelector: () => ({ focus: () => opened.push('focus'), click: () => opened.push('inspect') }) };
  global.document = { getElementById(id) {
    opened.push(id);
    return id.startsWith('evidence-') ? evidence : { focus: () => opened.push('receipt') };
  } };
  t.after(() => { global.document = original; });
  assert.match(text(view.render()), /Attempt 1 · Completed.*compare_documented_requirements · Version 1/);
  view.choose('Inspection');
  assert.doesNotMatch(text(view.render()), /private excerpt|Result: 12/);
  view.choose('Inspect citation 3 · manual · Revision 7');
  view.choose('Inspect reported tool results');
  assert.deepEqual(opened, ['evidence-exact-3', 'focus', 'inspect', 'workflow-tools-exact', 'receipt']);
  assert.equal(evidence.open, true);
  view.props.messages[1] = { ...view.props.messages[1], withheld: true };
  assert.match(text(view.render()), /withheld/);
  assert.equal(button(view.render(), 'Inspect citation 3 · manual · Revision 7'), undefined);
  assert.equal(button(view.render(), 'Inspect reported tool results'), undefined);
});

test('review routes only the confirmed attempt to the existing drafts panel', () => {
  const reviewed = [];
  const view = activity([user('turn', 2, 'completed', { assistant_id: 'saved' }), answer('saved')], {
    onReview: attempt => reviewed.push({ turn: attempt.turn, attempt: attempt.attempt }),
  });
  view.choose('Review');
  assert.deepEqual(reviewed, []);
  view.choose('Check drafts for this turn');
  assert.deepEqual(reviewed, [{ turn: 'turn', attempt: 2 }]);
  assert.match(text(view.render()), /exact revision.*own review checklist/);
  view.props.messages[1] = answer('saved', { withheld: true });
  assert.equal(button(view.render(), 'Check drafts for this turn'), undefined);
});

const exactReceipt = (state, coverageState) => ({
  state,
  coverage: coverageState ? [{ question: 'Check the documented operating pressure.', state: coverageState }] : undefined,
  citations: state === 'grounded' || state === 'partial' ? [
    { number: 1, label: 'verified-manual.pdf', revision: 3, passage_id: 'passage-1', excerpt: 'Do not render cached excerpt' },
  ] : [],
});

for (const [state, coverage, receiptLabel, partLabel] of [
  ['grounded', 'supported', /Cited evidence recorded/, /Supported by cited evidence/],
  ['partial', 'incomplete', /Partial evidence/, /Incomplete evidence/],
  ['grounded', 'conflict', /Cited evidence recorded/, /Conflicting evidence/],
  ['insufficient', 'absent', /Insufficient evidence/, /No supporting evidence/],
  ['unavailable', undefined, /Evidence receipt unavailable/, /No saved response is available/],
  [undefined, undefined, /Evidence coverage is unconfirmed/, /Open saved response/],
]) {
  test(`Outcome separates a completed attempt from ${coverage || state || 'unconfirmed'} evidence`, () => {
    const scoped = user('exact-turn', 2, 'completed', {
      assistant_id: 'exact-reply', template: { id: 'technical_document_analysis', version: 1 },
      workflow_progress: ['retrieve'],
      knowledge_scope: { mode: 'selected', sources: [
        { source_id: 'manual', label: 'verified-manual.pdf', revision: 3 },
        { source_id: 'unused', label: 'selected-only.pdf', revision: 2 },
      ] },
    });
    const view = activity([scoped, answer('exact-reply', { localKnowledge: state ? exactReceipt(state, coverage) : undefined })]);
    view.choose('Outcome');
    const tree = view.render();
    assert.match(text(tree), /Attempt 2 · Completed.*technical_document_analysis · Version 1/);
    const outcome = nodes(tree).find(node => node.props['aria-label'] === 'Outcome' && node.props.role === 'region');
    assert.match(text(outcome), /Compare the readings.*Session owned.*Turn exact-turn.*Attempt 2.*Source retrieval/);
    assert.match(text(outcome), /Selected source revisions.*selected-only.pdf · Revision 2/);
    assert.match(text(outcome), receiptLabel);
    assert.match(text(outcome), partLabel);
    assert.equal(Boolean(button(tree, 'Inspect cited passages')), ['grounded', 'partial'].includes(state));
    assert.doesNotMatch(text(outcome), /Do not render cached excerpt|Draft ready|Investigation approved/);
  });
}

for (const [state, label] of [
  ['failed', /Failed · partial work recorded/], ['cancelled', /Cancelled · partial work recorded/],
  ['running', /Running/], ['interrupted', /Interrupted · outcome unconfirmed/],
]) {
  test(`Outcome discloses only saved checkpoints and no final response for a ${state} attempt`, () => {
    const view = activity([user('exact-turn', 1, state, { workflow_progress: ['retrieve'] })]);
    view.choose('Outcome');
    const tree = view.render();
    assert.match(text(tree), label);
    assert.match(text(tree), /Source retrieval.*No saved response is available.*Evidence coverage is unconfirmed/);
    assert.equal(button(tree, 'Open saved response'), undefined);
    assert.equal(button(tree, 'Check drafts for this turn'), undefined);
  });
}

test('Outcome never substitutes a later or mismatched reply for the pinned attempt', () => {
  const view = activity([user('chosen', 1, 'completed', { assistant_id: 'original' }), answer('original'),
    user('other', 1, 'completed', { assistant_id: 'foreign' }), answer('foreign', { localKnowledge: exactReceipt('grounded', 'conflict') })],
  { selectedByHistory: { turn: 'chosen', attempt: 1 },
    pending: { session_id: 'another-session', turn_id: 'chosen', attempt: 1, message: 'Foreign objective' } });
  view.choose('Outcome');
  assert.ok(button(view.render(), 'Open saved response'));
  view.props.messages.shift();
  view.props.messages.unshift(user('chosen', 2, 'completed', { assistant_id: 'newer' }), answer('newer'));
  assert.match(text(view.render()), /Attempt 1 · Attempt unavailable in current history/);
  assert.doesNotMatch(text(view.render()), /Foreign objective|Conflicting evidence/);
  assert.equal(button(view.render(), 'Open saved response'), undefined);
  nodes(view.render()).find(node => node.type === 'select').props.onChange({ target: { value: '["chosen",2]' } });
  assert.match(text(view.render()), /Attempt 2 · Completed/);
  assert.ok(button(view.render(), 'Open saved response'));
  view.props.messages = [user('chosen', 2, 'completed', { assistant_id: 'newer' }), answer('original')];
  assert.equal(button(view.render(), 'Open saved response'), undefined);
});

test('Outcome navigation uses the saved reply, exact inspection and neutral review destinations', t => {
  const actions = [];
  const view = activity([user('turn', 1, 'completed', { assistant_id: 'exact' }),
    answer('exact', { localKnowledge: exactReceipt('grounded', 'supported') })], {
    onReview: attempt => actions.push(['drafts', attempt.turn, attempt.attempt]),
    onOpenInvestigations: () => actions.push(['investigations']),
  });
  const oldDocument = global.document;
  global.document = { getElementById(id) {
    return id === 'evidence-exact-1' ? {
      tagName: 'DETAILS', querySelector: () => ({ focus() {}, click: () => actions.push(['inspect', id]) }),
    } : { focus: () => actions.push(['reply', id]) };
  } };
  t.after(() => { global.document = oldDocument; });
  view.choose('Outcome');
  assert.deepEqual(actions, []);
  view.choose('Open saved response');
  view.choose('Inspect cited passages');
  view.choose('Inspect citation 1 · verified-manual.pdf · Revision 3');
  view.choose('Outcome');
  view.choose('Check drafts for this turn');
  view.choose('Open saved investigations');
  assert.deepEqual(actions, [['reply', 'workflow-reply-exact'], ['inspect', 'evidence-exact-1'],
    ['drafts', 'turn', 1], ['investigations']]);

  view.props.messages[1] = { ...view.props.messages[1], withheld: true };
  assert.match(text(view.render()), /response withheld.*Evidence or output withheld/);
  assert.equal(button(view.render(), 'Open saved response'), undefined);
  view.props.messages[1] = { ...view.props.messages[1], withheld: false };
  view.props.messages[0].localTurn.knowledge_scope_stale = true;
  assert.match(text(view.render()), /Selected source revisions are stale or unavailable/);
  assert.equal(button(view.render(), 'Inspect cited passages'), undefined);
  assert.doesNotMatch(text(view.render()), /Do not render cached excerpt|Supported by cited evidence/);
});
