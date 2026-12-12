const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const first = { source_id: 'a'.repeat(32), revision: 2, digest: 'a'.repeat(64), label: 'manual.pdf', passages: 14,
  document: { format: 'pdf', status: 'ready', warnings: [] } };
const second = { source_id: 'b'.repeat(32), revision: 4, digest: 'b'.repeat(64), label: 'specification.docx', passages: 1 };
const newer = { ...first, revision: 3, digest: 'd'.repeat(64) };
const sourceKey = source => `${source.source_id}:${source.revision}:${source.digest}`;
const reference = ({ source_id, revision, digest }, passage = 0) => ({ source_id, revision, digest, passage, excerpt_digest: 'c'.repeat(64) });
const hit = (source, excerpt, locator, passage = 0) => ({ reference: reference(source, passage), citation: {
  ...reference(source, passage), label: source.label, excerpt, passage_id: `${source.source_id}_chunk_${passage}`,
  line: 2, document_locator: locator }, extraction: source.document ?? null });
const firstHit = hit(first, 'Rated pressure 10 bar at 20 °C.', { format: 'pdf', page: 3 });
const secondHit = hit(second, 'Rated pressure 8 bar at 90 °C.', { format: 'docx', paragraph: 2 });
const newHit = hit(newer, 'Replacement revision excerpt.', { format: 'pdf', page: 4 });
const tick = () => new Promise(setImmediate);

function mount(t, sources = [first, second]) {
  let cursor = 0;
  const state = [], effects = [], calls = [];
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    },
    useRef(initial) { return state[cursor++] ??= { current: initial }; },
    useEffect(run, deps) {
      const i = cursor++;
      if (!effects[i] || deps.some((value, index) => value !== effects[i].deps[index])) {
        effects[i]?.cleanup?.();
        effects[i] = { deps, cleanup: run() };
      }
    },
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const jsxRuntime = { jsx, jsxs: jsx };
  const apiRequest = (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve, reject }));
  class ApiError extends Error {
    constructor(status, code) { super('private provider detail'); this.status = status; this.code = code; }
  }
  function load(name, imports) {
    const file = path.resolve(__dirname, `../src/components/chat/${name}.tsx`);
    const mod = new Module(file, module);
    mod.require = key => ({ 'react/jsx-runtime': jsxRuntime, ...imports })[key];
    mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText, file);
    return mod.exports;
  }
  const evidence = load('InvestigationEvidence', { '../../api/client': { apiRequest } });
  const analysis = load('ConsistencyAnalysis', { react, './InvestigationEvidence': evidence, '../../api/client': { ApiError, apiRequest } });
  const { CrossDocumentConsistency } = load('CrossDocumentConsistency', { react, './InvestigationEvidence': evidence,
    './ConsistencyAnalysis': analysis });
  const props = { sources, checking: false };
  const render = () => { cursor = 0; return CrossDocumentConsistency(props); };
  const children = node => typeof node?.type === 'function' ? node.type(node.props) : node?.props?.children;
  const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node && typeof node === 'object' ? [node, ...nodes(children(node))] : [];
  const text = node => Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text(children(node)) :
    ['number', 'string'].includes(typeof node) ? String(node) : '';
  const buttons = (label, root = render()) => nodes(root).filter(node => node.type === 'button' &&
    (text(node) === label || node.props['aria-label'] === label)).map(node => node.props);
  const click = (label, index = 0) => {
    const control = buttons(label)[index];
    assert.ok(control && !control.disabled, `Expected enabled ${label}`);
    control.onClick();
  };
  const enter = (label, value, root = render()) => {
    const control = nodes(root).filter(node => node.type === 'label' && text(node).trimStart().startsWith(label))
      .flatMap(node => nodes(node).filter(child => ['input', 'textarea', 'select'].includes(child.type) &&
        (child.props.type === 'checkbox') === (typeof value === 'boolean')))[0];
    assert.ok(control && !control.props.disabled, `Expected enabled ${label}`);
    control.props.onChange({ target: { value, checked: value === true } });
  };
  const select = source => { enter('Registered source', sourceKey(source)); click('Select source revision'); };
  const search = (source, query = 'rated pressure') => {
    enter('Passage search source', sourceKey(source));
    enter('Passage search terms', query);
    click('Search selected document');
    return calls.at(-1);
  };
  const article = topic => nodes(render()).find(node => node.type === 'article' && nodes(node).some(child => child.type === 'h5' && text(child) === topic));
  const unmount = () => effects.forEach(effect => effect.cleanup?.());
  t.after(unmount);
  return { props, calls, render, text: root => text(root ?? render()), buttons, click, enter, select, search, article, unmount, ApiError };
}

async function attach(view, source, found) {
  const request = view.search(source);
  assert.match(request.url, /investigation\/search$/);
  assert.deepEqual(JSON.parse(request.options.body).source, { source_id: source.source_id, revision: source.revision, digest: source.digest });
  request.resolve({ items: [found] });
  await tick();
  view.click('Attach passage');
}

function addEntry(view, topic, outcome, sources = [], interpretation = '') {
  view.click('Add comparison entry');
  assert.equal(view.buttons('Save comparison entry')[0].disabled, true);
  view.enter('Comparison topic', topic);
  if (outcome) view.enter('Entry outcome', outcome);
  if (interpretation) view.enter('Entry interpretation', interpretation);
  for (const label of sources) view.enter(label, true);
  view.click('Save comparison entry');
}

function review(view, topic, withEvidence = false, withInterpretation = false) {
  const labels = ['Topic is correctly described', 'Differences and scope considered'];
  if (withEvidence) labels.push('Documents and revisions inspected', 'Excerpts and locators checked');
  if (withInterpretation) labels.push('Interpretation avoids unsupported authority or causation');
  for (const label of labels) view.enter(label, true, view.article(topic));
  const control = view.buttons('Mark reviewed', view.article(topic))[0];
  assert.equal(control.disabled, false);
  assert.match(view.text(view.article(topic)), /Review Unreviewed/);
  control.onClick();
}

test('opens explicitly and selects distinct registered revisions without duplicating or silently replacing them', t => {
  const view = mount(t);
  assert.doesNotMatch(view.text(), /Selected documents/);
  view.click('Open Cross-Document Comparison');
  assert.match(view.text(), /Select at least two/);
  view.select(first);
  view.enter('Registered source', sourceKey(first));
  assert.equal(view.buttons('Select source revision')[0].disabled, true);
  view.select(second);
  assert.match(view.text(), /2 selected revisions/);
  assert.doesNotMatch(view.text(), /Select at least two/);
  view.props.sources = [newer, second];
  assert.match(view.text(), /manual.pdf · revision 2.*Selected revision unavailable/);
  assert.match(view.text(), /Only registered revisions are available/);
  view.select(newer);
  assert.match(view.text(), /Same source ID, different revision/);
  assert.match(view.text(), /3 selected revisions/);
  view.click('Remove source manual.pdf · revision 2');
  assert.doesNotMatch(view.text(), /manual.pdf · revision 2/);
  assert.equal(view.calls.length, 0);
});

test('keeps exact source passages grouped and records outcomes and review separately', async t => {
  const view = mount(t);
  view.click('Open Cross-Document Comparison');
  view.select(first);
  view.select(second);
  await attach(view, first, firstHit);
  await attach(view, second, secondHit);
  view.enter('Passage relevance note', 'Different temperature context');
  addEntry(view, 'Pressure rating', 'Difference observed', ['manual.pdf', 'specification.docx'], 'Compare rating conditions.');
  addEntry(view, 'Applicability', 'Insufficient evidence');
  const pressure = () => view.text(view.article('Pressure rating'));
  assert.match(pressure(), /Difference observed.*Investigator interpretation · Compare rating conditions/);
  assert.match(pressure(), /manual.pdf · revision 2 · page 3.*10 bar at 20 °C.*Investigator relevance note · Different temperature context/);
  assert.match(pressure(), /specification.docx · revision 4 · paragraph 2.*8 bar at 90 °C/);
  assert.match(view.text(view.article('Applicability')), /Insufficient evidence.*Investigator commentary without source evidence/);
  assert.doesNotMatch(view.text(view.article('Applicability')), /Documents and revisions inspected/);
  review(view, 'Pressure rating', true, true);
  review(view, 'Applicability');
  const id = view.article('Pressure rating').key;
  view.click('Edit entry Pressure rating');
  view.enter('Entry outcome', 'Potential inconsistency');
  view.click('Save comparison entry');
  assert.equal(view.article('Pressure rating').key, id);
  assert.match(pressure(), /Potential inconsistency · Review Unreviewed/);
  assert.match(view.text(view.article('Applicability')), /Review Reviewed/);
  assert.match(view.text(), /Difference observed · 0Potential inconsistency · 1/);
  view.buttons('Flag for clarification', view.article('Pressure rating'))[0].onClick();
  assert.match(pressure(), /Review Needs clarification/);
  view.buttons('Clear review', view.article('Pressure rating'))[0].onClick();
  assert.match(pressure(), /Review Unreviewed/);
  view.click('Remove entry Applicability');
  assert.equal(view.article('Applicability'), undefined);
  assert.match(view.text(), /1 entries · 0 reviewed/);
});

test('mismatches and missing passages withhold excerpts, clear only affected reviews, and never restore a review', async t => {
  const view = mount(t);
  view.click('Open Cross-Document Comparison');
  view.select(first);
  view.select(second);
  await attach(view, first, firstHit);
  await attach(view, second, secondHit);
  addEntry(view, 'Manual rating', 'Difference observed', ['manual.pdf']);
  addEntry(view, 'Specification rating', '', ['specification.docx']);
  review(view, 'Manual rating', true);
  review(view, 'Specification rating', true);
  const validate = async items => {
    view.click('Revalidate comparison evidence');
    const request = view.calls.at(-1);
    assert.match(request.url, /investigation\/evidence$/);
    assert.deepEqual(JSON.parse(request.options.body).references, [firstHit.reference, secondHit.reference]);
    request.resolve({ items });
    await tick();
  };
  await validate([null, secondHit]);
  assert.match(view.text(view.article('Manual rating')), /Review Unreviewed.*page 3 · Stale or unavailable.*Original reference retained/);
  assert.match(view.text(view.article('Specification rating')), /Review Reviewed.*8 bar/);
  assert.doesNotMatch(view.text(), /10 bar/);
  await validate([{ ...firstHit, citation: { ...firstHit.citation, document_locator: { format: 'pdf', page: 99 } } }, secondHit]);
  assert.match(view.text(), /Evidence verification failed/);
  assert.match(view.text(), /page 3 · Unconfirmed/);
  assert.doesNotMatch(view.text(), /page 99|10 bar|8 bar/);
  await validate([firstHit, secondHit]);
  view.props.sources = undefined;
  assert.match(view.text(), /Source inventory unavailable/);
  assert.doesNotMatch(view.text(), /10 bar|8 bar/);
  view.props.sources = [first, second];
  assert.match(view.text(), /page 3 · Unconfirmed/);
  view.click('Revalidate comparison evidence');
  view.calls.at(-1).reject(new Error('private fixture details'));
  await tick();
  assert.match(view.text(), /Evidence verification failed/);
  assert.doesNotMatch(view.text(), /private fixture details|10 bar|8 bar/);
  await validate([firstHit, secondHit]);
  assert.match(view.text(view.article('Manual rating')), /Review Unreviewed.*10 bar/);
  assert.equal(view.buttons('Mark reviewed', view.article('Manual rating'))[0].disabled, true);
  view.click('Detach passage');
  assert.match(view.text(view.article('Manual rating')), /Stale or unavailable/);
  assert.match(view.text(), /2 selected revisions · 1 passages · 1 current/);
});

test('ignores pending results after source replacement, removal and account or conversation teardown', async t => {
  const view = mount(t);
  view.click('Open Cross-Document Comparison');
  view.select(first);
  view.select(second);
  await attach(view, first, firstHit);
  addEntry(view, 'Old revision', '', ['manual.pdf']);
  view.click('Revalidate comparison evidence');
  const pending = view.calls.at(-1);
  view.props.sources = [newer, second];
  view.text();
  assert.ok(pending.options.signal.aborted);
  pending.resolve({ items: [firstHit] });
  await tick();
  assert.match(view.text(view.article('Old revision')), /revision 2.*Stale or unavailable/);
  assert.doesNotMatch(view.text(), /10 bar|Replacement revision excerpt/);
  view.select(newer);
  await attach(view, newer, newHit);
  assert.match(view.text(), /Replacement revision excerpt/);
  assert.doesNotMatch(view.text(view.article('Old revision')), /Replacement revision excerpt/);
  const search = view.search(newer);
  view.click('Remove source manual.pdf · revision 3');
  view.text();
  assert.ok(search.options.signal.aborted);
  search.resolve({ items: [newHit] });
  await tick();
  assert.doesNotMatch(view.text(), /Replacement revision excerpt/);
  const abandoned = view.search(second);
  view.unmount();
  assert.ok(abandoned.options.signal.aborted);
  abandoned.resolve({ items: [secondHit] });
  await tick();
  const fresh = mount(t);
  assert.doesNotMatch(fresh.text(), /Old revision|8 bar/);
  assert.equal(fresh.calls.length, 0);
});

test('reuses the existing twelve-passage limit and rejects a search reply for another revision', async t => {
  const view = mount(t);
  view.click('Open Cross-Document Comparison');
  view.select(first);
  view.select(second);
  view.search(first).resolve({ items: [newHit] });
  await tick();
  assert.match(view.text(), /Search could not confirm matches/);
  assert.doesNotMatch(view.text(), /Replacement revision excerpt/);
  view.search(first).resolve({ items: Array.from({ length: 13 }, (_, index) =>
    hit(first, `Synthetic excerpt ${index}`, { format: 'pdf', page: index + 1 }, index)) });
  await tick();
  for (let i = 0; i < 12; i++) view.click('Attach passage');
  assert.match(view.text(), /Maximum of 12 collected passages reached/);
  assert.equal(view.buttons('Attach passage')[0].disabled, true);
  assert.match(view.text(), /12 passages · 12 current/);
});

const model = 'ollama/fixture:7b';
const analyzeAction = 'Analyze comparison with local AI';
const finding = { finding_key: 'F1', entry_id: 1, finding_type: 'possible_value_difference', summary: 'Possible value difference',
  statement_a: firstHit.citation.excerpt, statement_b: secondHit.citation.excerpt, evidence_keys: ['E1', 'E2'],
  evidence: [firstHit, secondHit], possible_difference: 'Compare the values under the stated conditions.',
  context_needed: 'Check which equipment variant is covered.', uncertainty: 'The comparison needs human review.',
  suggested_questions: ['Are the stated conditions comparable?'] };

async function readyAnalysis(view, { selectModel = true } = {}) {
  if (selectModel) view.props.model = model;
  view.click('Open Cross-Document Comparison');
  view.select(first);
  await attach(view, first, firstHit);
  addEntry(view, 'Pressure rating', 'Difference observed', ['manual.pdf'], 'Entered context only.');
  assert.equal(view.buttons(analyzeAction)[0].disabled, true);
  view.select(second);
  await attach(view, second, secondHit);
  assert.match(view.text(), /requires current passages from two different documents/);
  view.click('Edit entry Pressure rating');
  view.enter('specification.docx', true);
  view.click('Save comparison entry');
  view.enter('Analyze entry Pressure rating', true);
}

test('L36.2 explicit local analysis sends only chosen entries and exact references and isolates finding review', async t => {
  const view = mount(t);
  await readyAnalysis(view, { selectModel: false });
  addEntry(view, 'Unselected topic', '', ['manual.pdf', 'specification.docx'], 'Keep this context private.');
  view.enter('Workspace notes', 'Keep workspace notes private.');
  assert.equal(view.calls.length, 2);
  assert.equal(view.buttons(analyzeAction)[0].disabled, true);
  view.props.model = model;
  const start = view.buttons(analyzeAction)[0];
  assert.equal(start.disabled, false);
  start.onClick();
  start.onClick();
  assert.equal(view.calls.length, 3);
  const request = view.calls.at(-1);
  assert.match(request.url, /consistency\/analyze$/);
  assert.deepEqual(JSON.parse(request.options.body), { model, entries: [{ entry_id: 1, topic: 'Pressure rating', category: 'Other',
    question: '', interpretation: 'Entered context only.', references: [firstHit.reference, secondHit.reference] }] });
  assert.match(view.text(), /Checking evidence and generating candidate findings/);
  request.resolve({ model, findings: [finding] });
  await tick();
  assert.match(view.text(), /Unreviewed AI suggestion.*Check which equipment variant.*manual.pdf · revision 2 · page 3.*specification.docx · revision 4 · paragraph 2/);
  view.enter('AI suggestion review', 'Accepted as investigation lead');
  view.enter('Investigator finding note', 'Check applicability.');
  assert.match(view.text(), /Accepted as investigation lead/);
  assert.match(view.text(view.article('Pressure rating')), /Difference observed · Review Unreviewed/);
  view.enter('AI suggestion review', 'Rejected');
  assert.match(view.text(), /Possible value difference · Pressure rating · Rejected/);
  view.enter('AI suggestion review', 'Needs clarification');
  assert.match(view.text(), /Possible value difference · Pressure rating · Needs clarification/);
});

test('L36.2 separates empty results, provider errors, cancellation and invalid responses', async t => {
  const view = mount(t);
  await readyAnalysis(view);
  view.click(analyzeAction);
  const abandoned = view.calls.at(-1);
  view.click('Cancel comparison analysis');
  assert.ok(abandoned.options.signal.aborted);
  abandoned.resolve({ model, findings: [finding] });
  await tick();
  assert.match(view.text(), /Comparison analysis cancelled/);
  assert.doesNotMatch(view.text(), /Unreviewed AI suggestion/);
  for (const [status, code, message] of [[503, 'OLLAMA_UNAVAILABLE', /local Ollama service is unavailable/],
    [503, 'MODEL_UNAVAILABLE', /model is unavailable or not ready/], [504, undefined, /analysis timed out/]]) {
    view.click(analyzeAction);
    view.calls.at(-1).reject(new view.ApiError(status, code));
    await tick();
    assert.match(view.text(), message);
    assert.doesNotMatch(view.text(), /private provider detail|completed with no candidate findings/);
  }
  view.click(analyzeAction);
  view.calls.at(-1).resolve({ model, findings: [{ ...finding, evidence: [newHit, secondHit] }] });
  await tick();
  assert.match(view.text(), /response could not be verified/);
  assert.doesNotMatch(view.text(), /Replacement revision excerpt/);
  view.click(analyzeAction);
  view.calls.at(-1).resolve({ model, findings: [] });
  await tick();
  assert.match(view.text(), /completed with no candidate findings/);
  view.click(analyzeAction);
  view.calls.at(-1).reject(new view.ApiError(409));
  await tick();
  assert.match(view.text(), /context or evidence changed/);
  assert.doesNotMatch(view.text(), /10 bar|8 bar|completed with no candidate findings/);
  assert.equal(view.buttons(analyzeAction)[0].disabled, true);
});

test('L36.2 invalidates on evidence loss and recovery, manual edits, model changes and unmount', async t => {
  const view = mount(t);
  await readyAnalysis(view);
  view.click(analyzeAction);
  view.calls.at(-1).resolve({ model, findings: [finding] });
  await tick();
  assert.match(view.text(), /Unreviewed AI suggestion/);
  view.click('Revalidate comparison evidence');
  const recheck = view.calls.at(-1);
  assert.equal(view.buttons(analyzeAction)[0].disabled, true);
  assert.doesNotMatch(view.text(), /Unreviewed AI suggestion/);
  recheck.resolve({ items: [firstHit, secondHit] });
  await tick();
  assert.match(view.text(), /context or evidence changed/);
  assert.doesNotMatch(view.text(), /Unreviewed AI suggestion/);

  view.click(analyzeAction);
  const oldEntry = view.calls.at(-1);
  view.click('Edit entry Pressure rating');
  view.enter('Entry interpretation', 'Revised interpretation');
  view.click('Save comparison entry');
  view.text();
  assert.ok(oldEntry.options.signal.aborted);
  oldEntry.resolve({ model, findings: [finding] });
  await tick();
  assert.doesNotMatch(view.text(), /Unreviewed AI suggestion/);

  view.click(analyzeAction);
  const oldModel = view.calls.at(-1);
  view.props.model = 'ollama/replacement:7b';
  view.text();
  assert.ok(oldModel.options.signal.aborted);
  oldModel.resolve({ model, findings: [finding] });
  await tick();
  assert.doesNotMatch(view.text(), /Unreviewed AI suggestion/);

  view.click(analyzeAction);
  const teardown = view.calls.at(-1);
  view.unmount();
  assert.ok(teardown.options.signal.aborted);
  teardown.resolve({ model: view.props.model, findings: [finding] });
  await tick();
  const fresh = mount(t);
  assert.doesNotMatch(fresh.text(), /Pressure rating|Unreviewed AI suggestion/);
  assert.equal(fresh.calls.length, 0);
});

test('L38.1 comparison progress reports records and counts documents separately from revisions', async t => {
  const view = mount(t);
  const snapshots = [];
  view.props.onProgress = progress => snapshots.push(progress);
  view.render();
  assert.deepEqual(snapshots.at(-1), { documents: 0, revisions: 0, passages: 0, entries: 0 });
  view.click('Open Cross-Document Comparison');
  view.render();
  assert.equal(snapshots.length, 1);
  view.select(first);
  view.props.sources = [newer, second];
  view.select(newer);
  await attach(view, newer, newHit);
  addEntry(view, 'Comparison-only entry', 'Difference observed', ['manual.pdf']);
  view.render();
  assert.deepEqual(snapshots.at(-1), { documents: 1, revisions: 2, passages: 1, entries: 1 });
});
