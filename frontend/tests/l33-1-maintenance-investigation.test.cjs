const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const source = { source_id: 'a'.repeat(32), revision: 1, digest: 'b'.repeat(64), label: 'manual.pdf', passages: 1,
  document: { format: 'pdf', status: 'partial', warnings: ['Page unavailable'] } };
const reference = { source_id: source.source_id, revision: source.revision, digest: source.digest, passage: 0,
  excerpt_digest: 'c'.repeat(64) };
const hit = { reference, citation: { ...reference, label: source.label, line: 1,
  passage_id: source.source_id + '_chunk_0', excerpt: 'Record P-204 vibration.',
  document_locator: { format: 'pdf', page: 2, block: 3 } }, extraction: source.document };
const tick = () => new Promise(setImmediate);

function hookFixture() {
  let cursor = 0;
  const slots = [], effects = [], setters = [];
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      setters[i] ??= value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; };
      return [slots[i], setters[i]];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useId() { return 'investigation-fixture'; },
    useEffect(effect, deps) {
      const i = cursor++;
      if (!effects[i] || deps.some((value, index) => value !== effects[i].deps[index])) {
        effects[i]?.cleanup?.();
        effects[i] = { deps, cleanup: effect() };
      }
    },
  };
  return { react, reset: () => { cursor = 0; }, unmount: () => effects.forEach(effect => effect.cleanup?.()) };
}

function mount(t, { integrated = false, savedLibrary = false } = {}) {
  const parent = hookFixture(), child = hookFixture(), calls = [];
  const { react } = parent;
  const jsx = (type, props) => ({ type, props });
  class ApiError extends Error { constructor(status, code) { super('private detail'); this.status = status; this.code = code; } }
  const apiRequest = (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve, reject }));
  const file = path.resolve(__dirname, '../src/components/chat/MaintenanceInvestigation.tsx');
  const mod = new Module(file, module);
  const compile = filename => ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const jsxRuntime = { jsx, jsxs: jsx };
  const reportFile = path.join(path.dirname(file), 'InvestigationReport.tsx');
  const report = new Module(reportFile, module);
  report.require = () => jsxRuntime;
  report._compile(compile(reportFile), reportFile);
  const timelineFile = path.join(path.dirname(file), 'MaintenanceTimeline.tsx');
  const timeline = new Module(timelineFile, module);
  timeline.require = () => jsxRuntime;
  timeline._compile(compile(timelineFile), timelineFile);
  const evidenceFile = path.join(path.dirname(file), 'InvestigationEvidence.tsx');
  const evidence = new Module(evidenceFile, module);
  evidence.require = name => ({ 'react/jsx-runtime': jsxRuntime, '../../api/client': { apiRequest } })[name];
  evidence._compile(compile(evidenceFile), evidenceFile);
  const templatesFile = path.join(path.dirname(file), 'investigationTemplates.ts');
  const templates = new Module(templatesFile, module);
  templates.require = () => evidence.exports;
  templates._compile(compile(templatesFile), templatesFile);
  const templateFormFile = path.join(path.dirname(file), 'InvestigationTemplateForm.tsx');
  const templateForm = new Module(templateFormFile, module);
  templateForm.require = name => ({ 'react/jsx-runtime': jsxRuntime, './investigationTemplates': templates.exports,
    './InvestigationEvidence': evidence.exports })[name];
  templateForm._compile(compile(templateFormFile), templateFormFile);
  const conclusionFile = path.join(path.dirname(file), 'InvestigationConclusion.tsx');
  const conclusion = new Module(conclusionFile, module);
  conclusion.require = name => ({ 'react/jsx-runtime': jsxRuntime, './InvestigationEvidence': evidence.exports })[name];
  conclusion._compile(compile(conclusionFile), conclusionFile);
  const suggestionsFile = path.join(path.dirname(file), 'ConclusionSuggestions.tsx');
  const suggestions = new Module(suggestionsFile, module);
  suggestions.require = name => ({ react, 'react/jsx-runtime': jsxRuntime, '../../api/client': { ApiError, apiRequest },
    './InvestigationEvidence': evidence.exports })[name];
  suggestions._compile(compile(suggestionsFile), suggestionsFile);
  const historicalFile = path.join(path.dirname(file), 'HistoricalInvestigations.tsx');
  const historical = new Module(historicalFile, module);
  historical.require = name => ({ react, 'react/jsx-runtime': jsxRuntime, '../../api/client': { ApiError, apiRequest },
    './InvestigationEvidence': evidence.exports })[name];
  historical._compile(compile(historicalFile), historicalFile);
  const comparisonFile = path.join(path.dirname(file), 'HistoricalComparison.tsx');
  const historicalComparison = new Module(comparisonFile, module);
  historicalComparison.require = name => ({ react, 'react/jsx-runtime': jsxRuntime, '../../api/client': { ApiError, apiRequest },
    './InvestigationEvidence': evidence.exports })[name];
  historicalComparison._compile(compile(comparisonFile), comparisonFile);
  const persistenceFile = path.join(path.dirname(file), 'InvestigationPersistence.tsx');
  const persistence = new Module(persistenceFile, module);
  persistence.require = name => ({ react, 'react/jsx-runtime': jsxRuntime, '../../api/client': { ApiError, apiRequest } })[name];
  persistence._compile(compile(persistenceFile), persistenceFile);
  const associationsFile = path.join(path.dirname(file), 'InvestigationAssociations.tsx');
  const associations = new Module(associationsFile, module);
  associations.require = name => ({ react, 'react/jsx-runtime': jsxRuntime, '../../api/client': { ApiError, apiRequest },
    './InvestigationEvidence': evidence.exports })[name];
  associations._compile(compile(associationsFile), associationsFile);
  const savedPlanFile = path.join(path.dirname(file), 'SavedInvestigationPlan.tsx');
  const savedPlan = new Module(savedPlanFile, module);
  savedPlan.require = name => ({ react, 'react/jsx-runtime': jsxRuntime, '../../api/client': { ApiError, apiRequest },
    './InvestigationConclusion': conclusion.exports, './InvestigationEvidence': evidence.exports })[name];
  savedPlan._compile(compile(savedPlanFile), savedPlanFile);
  const savedSuggestionsFile = path.join(path.dirname(file), 'SavedConclusionSuggestions.tsx');
  const savedSuggestions = new Module(savedSuggestionsFile, module);
  savedSuggestions.require = name => ({ react, 'react/jsx-runtime': jsxRuntime, '../../api/client': { ApiError, apiRequest },
    './InvestigationEvidence': evidence.exports })[name];
  savedSuggestions._compile(compile(savedSuggestionsFile), savedSuggestionsFile);
  const finalReportFile = path.join(path.dirname(file), 'SavedFinalInvestigationReport.tsx');
  const finalReport = new Module(finalReportFile, module);
  finalReport.require = name => ({ react, 'react/jsx-runtime': jsxRuntime, '../../api/client': { ApiError, apiRequest },
    './InvestigationConclusion': conclusion.exports, './InvestigationEvidence': evidence.exports,
    './InvestigationPersistence': persistence.exports })[name];
  finalReport._compile(compile(finalReportFile), finalReportFile);
  mod.require = name => ({ react, 'react/jsx-runtime': jsxRuntime, '../../api/client': { ApiError, apiRequest },
    './InvestigationAssociations': associations.exports, './InvestigationPersistence': persistence.exports, './HistoricalComparison': historicalComparison.exports, './HistoricalInvestigations': historical.exports, './ConclusionSuggestions': suggestions.exports, './InvestigationConclusion': conclusion.exports, './InvestigationReport': report.exports, './MaintenanceTimeline': timeline.exports, './InvestigationEvidence': evidence.exports,
    './investigationTemplates': templates.exports, './InvestigationTemplateForm': templateForm.exports,
    './SavedInvestigationPlan': savedPlan.exports,
    './SavedConclusionSuggestions': savedSuggestions.exports,
    './SavedFinalInvestigationReport': finalReport.exports,
    './CrossDocumentConsistency': { CrossDocumentConsistency: 'CrossDocumentConsistency' } })[name];
  mod._compile(compile(file), file);
  const loadChild = (name, imports) => {
    const filename = path.join(path.dirname(file), name + '.tsx');
    const component = new Module(filename, module);
    component.require = name => ({ react: child.react, 'react/jsx-runtime': jsxRuntime,
      '../../api/client': { ApiError, apiRequest }, './InvestigationEvidence': evidence.exports, ...imports })[name];
    component._compile(compile(filename), filename);
    return component.exports;
  };
  const comparisonComponent = integrated && loadChild('CrossDocumentConsistency', {
    './ConsistencyAnalysis': loadChild('ConsistencyAnalysis'),
  }).CrossDocumentConsistency;
  const props = { sources: [source], checking: false };
  let comparisonTree;
  const render = () => {
    parent.reset();
    if (savedLibrary) return persistence.exports.InvestigationLibrary({
      citationHandoff: props.citationHandoff,
      children: (session, key) => jsx('investigation-session', { session, key }),
    });
    const tree = mod.exports.MaintenanceInvestigation(props);
    comparisonTree = undefined;
    if (comparisonComponent) {
      const marker = nodes(tree).find(node => node.type === 'CrossDocumentConsistency');
      if (marker) {
        child.reset();
        comparisonTree = comparisonComponent(marker.props);
      }
    }
    return tree;
  };
  const children = value => value?.type === 'CrossDocumentConsistency' ? comparisonTree :
    typeof value?.type === 'function' ? value.type(value.props) : value?.props?.children;
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) :
    value && typeof value === 'object' ? [value, ...nodes(children(value))] : [];
  const text = value => Array.isArray(value) ? value.map(text).join('') :
    value && typeof value === 'object' ? text(children(value)) : ['string', 'number'].includes(typeof value) ? String(value) : '';
  const action = (label, index = 0) => nodes(render()).filter(node => node.type === 'button' &&
    (text(node) === label || node.props['aria-label'] === label))[index]?.props;
  const disabledByFieldset = label => nodes(render()).some(node => node.type === 'fieldset' && node.props.disabled &&
    nodes(children(node)).some(child => child.type === 'button' && text(child) === label));
  const panels = () => nodes(render()).filter(node => node.type === 'section' && node.props.id?.startsWith('investigation-fixture-'));
  const activePanel = () => panels().find(node => !node.props.hidden);
  const comparison = () => nodes(render()).filter(node => node.type === 'CrossDocumentConsistency');
  const nav = () => nodes(render()).filter(node => node.type === 'button' && node.props['aria-controls']?.startsWith('investigation-fixture-'));
  const navLayout = () => nodes(render()).find(node => node.type === 'nav' && node.props['aria-label'] === 'Investigation work areas').props.className;
  const identity = () => nodes(render()).find(node => node.type === 'header');
  const go = label => nav().find(node => text(node) === label).props.onClick();
  const checklist = () => {
    const fieldset = nodes(render()).find(node => node.type === 'fieldset' &&
      [node.props.children].flat().some(child => child?.type === 'legend' && text(child) === 'Report review checklist'));
    return { disabled: fieldset.props.disabled, items: nodes(fieldset).filter(node => node.type === 'input').map(node => node.props) };
  };
  const controls = (label, checkbox = false) => nodes(render()).filter(node => node.type === 'label' && text(node).trimStart().startsWith(label))
      .flatMap(row => nodes(row).filter(node => ['input', 'textarea', 'select'].includes(node.type) &&
        (node.props.type === 'checkbox') === checkbox));
  const enter = (label, value, index = 0) => {
    const control = controls(label, typeof value === 'boolean')[index];
    control.props.onChange({ target: { value, checked: value === true } });
  };
  const create = () => {
    enter('Investigation title', 'Pump investigation');
    enter('Reported problem', 'Vibration was reported.');
    action('Create investigation').onClick();
  };
  const unmount = () => { parent.unmount(); child.unmount(); };
  t.after(unmount);
  return { props, calls, action, checklist, enter, create, unmount, ApiError, controls, disabledByFieldset,
    libraryText: () => text(render()),
    submitLibraryFilters: () => nodes(render()).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }),
    savedSession: () => nodes(render()).find(node => node.type === 'investigation-session').props, templates: templates.exports, conclusion: conclusion.exports,
    // Legacy workflow assertions inspect the mounted investigation panels. Navigation fixtures inspect only the active panel.
    text: () => text(identity()) + (activePanel()?.props.id.endsWith('-report') ? text(activePanel()) :
      text(panels().filter(node => !node.props.id.endsWith('-report')))),
    visibleText: () => text(activePanel()), activeNodes: () => nodes(activePanel()), activePanel, comparison, panels, nav, navLayout, go,
    templateForm: () => nodes(render()).find(node => node.type === templateForm.exports.InvestigationTemplateForm).props };
}

test('creation accepts missing equipment and preserves unknowns and human status', t => {
  const view = mount(t);
  assert.equal(view.action('Create investigation').disabled, true);
  view.create();
  assert.match(view.text(), /Reported symptomsUnspecified/);
  assert.match(view.text(), /Reported observations and measurements are unverified/);
  view.enter('Observed symptoms', 'Possible vibration');
  view.enter('Missing information', 'Collect a baseline reading');
  view.enter('Investigation status', 'Under review');
  assert.match(view.text(), /Reported symptomsPossible vibration/);
  assert.match(view.text(), /Missing informationCollect a baseline reading/);
  assert.equal(view.calls.length, 0);
});

test('search, inspect, collect once, revalidate, and remove exact evidence', async t => {
  const view = mount(t);
  view.create();
  view.enter('Equipment identifier', 'P-204');
  view.action('Use equipment identifier').onClick();
  view.action('Search passages').onClick();
  assert.equal(JSON.parse(view.calls[0].options.body).query, 'P-204');
  view.calls[0].resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /page 2, block 3/);
  assert.match(view.text(), /Extraction incomplete/);
  const add = view.action('Add passage');
  add.onClick();
  add.onClick();
  assert.match(view.text(), /1 collected · 0 verified at last check/);
  assert.deepEqual(JSON.parse(view.calls[1].options.body).references, [reference]);
  view.calls[1].resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /1 collected · 1 verified at last check/);
  view.enter('Investigator relevance note', 'Check during review');
  view.action('Remove passage').onClick();
  assert.match(view.text(), /0 collected/);
});

test('stale source loses current passages without substitution and errors remain distinct', async t => {
  const view = mount(t);
  view.create();
  view.enter('Search terms', 'vibration');
  view.action('Search passages').onClick();
  view.calls[0].resolve({ items: [hit] });
  await tick();
  view.action('Add passage').onClick();
  view.text();
  view.calls[1].resolve({ items: [hit] });
  await tick();
  view.props.sources = [{ ...source, revision: 2 }];
  assert.match(view.text(), /1 stale/);
  assert.doesNotMatch(view.text(), /Record P-204 vibration/);
  view.calls[2].resolve({ items: [null] });
  await tick();
  view.action('Search passages').onClick();
  view.calls[3].resolve({ items: [] });
  await tick();
  assert.match(view.text(), /No matching evidence/);
  view.action('Search passages').onClick();
  view.calls[4].reject(new view.ApiError(503));
  await tick();
  assert.match(view.text(), /Evidence retrieval is unavailable/);
  assert.doesNotMatch(view.text(), /private detail|No matching evidence/);
});

test('switching or unmounting the workspace aborts obsolete search results', async t => {
  const old = mount(t);
  old.create();
  old.enter('Search terms', 'old terms');
  old.action('Search passages').onClick();
  old.enter('Search terms', 'new terms');
  assert.ok(old.calls[0].options.signal.aborted);
  old.action('Search passages').onClick();
  old.unmount();
  assert.ok(old.calls[1].options.signal.aborted);
  old.calls.forEach(call => call.resolve({ items: [hit] }));
  await tick();
  const fresh = mount(t);
  assert.equal(fresh.action('Search passages'), undefined);
  assert.doesNotMatch(fresh.text(), /Record P-204/);
});

const model = 'ollama/fixture-review';
const analyzed = { model, findings: [{ evidence: 1, category: 'documented_check',
  explanation: 'The passage contains documented check wording.', uncertainty: 'Applicability is unconfirmed.' }],
missing: ['Measurements'], questions: ['What readings are already recorded?'] };

async function collect(view) {
  view.create();
  view.enter('Observed symptoms', 'Unverified vibration');
  view.enter('Search terms', 'vibration');
  view.action('Search passages').onClick();
  view.calls[0].resolve({ items: [hit] });
  await tick();
  view.action('Add passage').onClick();
  view.text();
  view.calls[1].resolve({ items: [hit] });
  await tick();
}

test('explicit analysis sends only verified selections and supports temporary review notes', async t => {
  const view = mount(t);
  assert.equal(view.action('Analyze investigation with local AI'), undefined);
  await collect(view);
  assert.equal(view.calls.length, 2);
  assert.equal(view.action('Analyze investigation with local AI').disabled, true);
  view.props.model = model;
  view.action('Analyze investigation with local AI').onClick();
  const payload = JSON.parse(view.calls[2].options.body);
  assert.equal(payload.model, model);
  assert.deepEqual(payload.references, [reference]);
  assert.equal(payload.context.measurements, '');
  assert.equal(payload.context.symptoms, 'Unverified vibration');
  assert.doesNotMatch(view.calls[2].options.body, /Record P-204 vibration/);
  view.calls[2].resolve(analyzed);
  await tick();
  assert.match(view.text(), /Documented check wording/);
  assert.match(view.text(), /Record P-204 vibration/);
  assert.match(view.text(), /Missing from reported fields.*Measurements/);
  assert.match(view.text(), /What readings are already recorded/);
  view.enter('Finding review', 'Reviewed');
  assert.equal(view.calls.length, 3);
});

test('model failure and cancellation preserve the investigation without late findings', async t => {
  const view = mount(t);
  view.props.model = model;
  await collect(view);
  view.action('Analyze investigation with local AI').onClick();
  view.calls[2].reject(new view.ApiError(504, 'MODEL_TIMEOUT'));
  await tick();
  assert.match(view.text(), /local model timed out/);
  assert.match(view.text(), /1 collected · 1 verified at last check/);
  view.action('Analyze investigation with local AI').onClick();
  view.action('Cancel analysis').onClick();
  assert.ok(view.calls[3].options.signal.aborted);
  view.calls[3].resolve(analyzed);
  await tick();
  assert.match(view.text(), /Analysis cancelled/);
  assert.doesNotMatch(view.text(), /Documented check wording/);
});

test('changing a selection or unmounting rejects obsolete investigation responses', async t => {
  const view = mount(t);
  view.props.model = model;
  await collect(view);
  view.action('Analyze investigation with local AI').onClick();
  view.action('Remove passage').onClick();
  view.text();
  assert.ok(view.calls[2].options.signal.aborted);
  view.calls[2].resolve(analyzed);
  await tick();
  assert.doesNotMatch(view.text(), /Documented check wording/);
  view.action('Add passage').onClick();
  view.text();
  view.calls[3].resolve({ items: [hit] });
  await tick();
  view.action('Analyze investigation with local AI').onClick();
  view.unmount();
  assert.ok(view.calls[4].options.signal.aborted);
  view.calls[4].resolve(analyzed);
  await tick();
  const next = mount(t);
  assert.equal(next.action('Analyze investigation with local AI'), undefined);
  assert.doesNotMatch(next.text(), /Documented check wording/);
});

test('L34.1 generates only on request and preserves unknowns and exact reported values without AI', async t => {
  const view = mount(t);
  assert.equal(view.action('Generate investigation report'), undefined);
  assert.match(view.text(), /title and reported problem.*before generating a report/);
  view.create();
  view.enter('User-provided measurements', '-2.50 bar; do not exceed');
  view.enter('Missing information', 'Earlier readings unknown');
  assert.doesNotMatch(view.text(), /Report generated/);
  view.action('Generate investigation report').onClick();
  assert.match(view.text(), /Maintenance Investigation Report/);
  assert.match(view.text(), /Report generated/);
  assert.match(view.text(), /Equipment identifierUnknown/);
  assert.match(view.text(), /-2.50 bar; do not exceed/);
  assert.match(view.text(), /Earlier readings unknown/);
  assert.match(view.text(), /No evidence passages were selected/);
  assert.match(view.text(), /No verified analysis output was available/);
  assert.equal(view.calls.length, 0);
  view.action('Return to investigation').onClick();
  assert.match(view.text(), /Pump investigation/);
  assert.doesNotMatch(view.text(), /Report generated/);
});

const otherSource = { ...source, source_id: 'd'.repeat(32), revision: 3, label: 'procedure.docx' };
const otherRef = { ...reference, source_id: otherSource.source_id, revision: otherSource.revision };
const otherHit = { ...hit, reference: otherRef, citation: { ...hit.citation, ...otherRef, label: otherSource.label,
  passage_id: otherRef.source_id + '_chunk_0', excerpt: 'WARNING: Do not exceed -4.25 bar.',
  document_locator: { format: 'docx', paragraph: 5 } } };

test('L34.1 revalidates multiple exact sources and reports distinct human review marks', async t => {
  const view = mount(t);
  view.props.model = model;
  view.props.sources = [source, otherSource];
  view.create();
  view.enter('Equipment identifier', 'P-204');
  view.enter('Equipment type or description', 'Pump');
  view.enter('Location or plant area', 'Plant A');
  view.enter('Observed symptoms', 'Vibration');
  view.enter('Time or operating context', 'During observation');
  view.enter('User-provided measurements', '-4.25 bar');
  view.enter('Investigator notes', 'Ask reviewer');
  view.enter('Unverified hypotheses', 'Unverified possibility');
  view.enter('Investigation status', 'Under review');
  view.enter('Search terms', 'P-204');
  view.action('Search passages').onClick();
  view.calls[0].resolve({ items: [hit, otherHit] });
  await tick();
  view.action('Add passage').onClick();
  view.action('Add passage').onClick();
  view.text();
  view.calls.at(-1).resolve({ items: [hit, otherHit] });
  await tick();
  view.enter('Investigator relevance note', 'Keep for review', 1);
  view.action('Analyze investigation with local AI').onClick();
  view.calls.at(-1).resolve({ ...analyzed, findings: [...analyzed.findings,
    { evidence: 2, category: 'precaution', explanation: 'Warning wording.', uncertainty: 'Applicability unknown.' }] });
  await tick();
  view.enter('Finding review', 'Reviewed');
  view.enter('Finding review', 'Needs further investigation', 1);
  view.action('Generate investigation report').onClick();
  assert.doesNotMatch(view.text(), /Do not exceed -4.25 bar/);
  assert.match(view.text(), /Revalidating exact investigation evidence/);
  const generation = view.calls.at(-1);
  assert.match(generation.url, /\/investigation\/evidence$/);
  assert.deepEqual(JSON.parse(generation.options.body).references, [reference, otherRef]);
  generation.resolve({ items: [hit, otherHit] });
  await tick();
  assert.match(view.text(), /Evidence 1 · manual.pdf · revision 1 · page 2, block 3/);
  assert.match(view.text(), /Evidence 2 · procedure.docx · revision 3 · paragraph 5/);
  assert.match(view.text(), /WARNING: Do not exceed -4.25 bar/);
  assert.match(view.text(), /Human review · Reviewed/);
  assert.match(view.text(), /Human review · Needs further investigation/);
  assert.match(view.text(), /Investigator relevance note · Keep for review/);
  assert.match(view.text(), /What readings are already recorded/);
  assert.equal(view.calls.filter(call => call.url.endsWith('/analyze')).length, 1);

  view.props.sources = [source, { ...otherSource, revision: 4 }];
  assert.match(view.text(), /Evidence 2 · procedure.docx · revision 3 · paragraph 5 · Stale or unavailable/);
  assert.doesNotMatch(view.text(), /WARNING: Do not exceed -4.25 bar|Warning wording/);
  assert.match(view.text(), /Findings are withheld/);
  view.props.sources = [source];
  assert.match(view.text(), /Evidence 2 · procedure.docx · revision 3 · paragraph 5 · Stale or unavailable/);
  assert.doesNotMatch(view.text(), /WARNING: Do not exceed -4.25 bar/);
});

test('L34.1 withholds unavailable evidence and preserves its exact reference on refresh failure', async t => {
  const view = mount(t);
  await collect(view);
  view.action('Generate investigation report').onClick();
  view.calls[2].resolve({ items: [null] });
  await tick();
  assert.match(view.text(), /revision 1.*Stale or unavailable/);
  assert.match(view.text(), new RegExp(source.source_id));
  assert.doesNotMatch(view.text(), /Record P-204 vibration/);
  view.action('Revalidate evidence').onClick();
  view.calls[3].reject(new view.ApiError(503));
  await tick();
  assert.match(view.text(), /Evidence verification failed/);
  assert.doesNotMatch(view.text(), /Record P-204 vibration/);
  view.action('Revalidate evidence').onClick();
  view.calls[4].reject(new view.ApiError(403));
  await tick();
  assert.match(view.text(), /Unconfirmed/);
  assert.doesNotMatch(view.text(), /Record P-204 vibration|private detail/);
});

test('L34.1 report generation aborts on cancel, selection change and account workspace unmount', async t => {
  const view = mount(t);
  await collect(view);
  const remove = view.action('Remove passage').onClick;
  view.action('Generate investigation report').onClick();
  view.action('Cancel report generation').onClick();
  assert.ok(view.calls[2].options.signal.aborted);
  view.calls[2].resolve({ items: [hit] });
  await tick();
  assert.doesNotMatch(view.text(), /Report generated/);
  view.action('Generate investigation report').onClick();
  remove();
  view.text();
  assert.ok(view.calls[3].options.signal.aborted);
  view.action('Add passage').onClick();
  view.text();
  assert.doesNotMatch(view.text(), /Report generated|Revalidating exact investigation evidence/);
  view.calls[4].resolve({ items: [hit] });
  await tick();
  view.action('Generate investigation report').onClick();
  view.unmount();
  assert.ok(view.calls[5].options.signal.aborted);
  view.calls[5].resolve({ items: [hit] });
  await tick();
  const next = mount(t);
  assert.doesNotMatch(next.text(), /Report generated|Record P-204/);
});

test('L34.2 checklist requires explicit acknowledgements and clears on regeneration and correction', t => {
  const view = mount(t);
  view.create();
  view.action('Generate investigation report').onClick();
  assert.match(view.text(), /Report review status · Draft/);
  assert.equal(view.checklist().items.length, 3);
  assert.ok(view.checklist().items.every(item => !item.checked));
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  assert.match(view.text(), /Report review status · Review in progress/);
  for (let index = 1; index < 3; index++) {
    view.checklist().items[index].onChange({ currentTarget: { checked: true } });
  }
  assert.match(view.text(), /Report review status · Reviewed/);
  view.action('Regenerate report').onClick();
  assert.match(view.text(), /Report review status · Draft/);
  view.action('Return to investigation').onClick();
  view.enter('Reported problem', 'Intermittent vibration was reported.');
  assert.doesNotMatch(view.text(), /Report review status/);
  view.action('Generate investigation report').onClick();
  assert.match(view.text(), /Intermittent vibration was reported/);
  assert.ok(view.checklist().items.every(item => !item.checked));
  assert.equal(view.calls.length, 0);
});

test('L34.2 report blocks review on inventory loss, replacement, and removal until explicitly checked', async t => {
  const view = mount(t);
  await collect(view);
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  for (let index = 0; index < view.checklist().items.length; index++) {
    view.checklist().items[index].onChange({ currentTarget: { checked: true } });
  }
  assert.match(view.text(), /Report review status · Reviewed/);
  view.props.sources = undefined;
  assert.match(view.text(), /Report review status · Needs attention/);
  assert.equal(view.checklist().disabled, true);
  assert.doesNotMatch(view.text(), /Record P-204 vibration/);
  view.props.sources = [source];
  assert.match(view.text(), /Unconfirmed/);
  view.action('Revalidate evidence').onClick();
  assert.deepEqual(JSON.parse(view.calls.at(-1).options.body).references, [reference]);
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /Report review status · Draft/);
  assert.ok(view.checklist().items.every(item => !item.checked));
  view.props.sources = [{ ...source, digest: 'e'.repeat(64) }];
  assert.match(view.text(), /revision 1 · page 2, block 3 · Stale or unavailable/);
  view.props.sources = [];
  assert.match(view.text(), /Report review status · Needs attention/);
  assert.match(view.text(), new RegExp(`Source digest ${reference.digest} · Excerpt digest ${reference.excerpt_digest}`));
  assert.equal(view.checklist().disabled, true);
});

test('L34.2 mismatched passage, excerpt, locator and exact reference never appear in report evidence', async t => {
  const view = mount(t);
  await collect(view);
  view.action('Generate investigation report').onClick();
  const mismatches = [
    { ...hit, citation: { ...hit.citation, digest: 'e'.repeat(64) } },
    { ...hit, citation: { ...hit.citation, passage_id: 'different_passage' } },
    { ...hit, citation: { ...hit.citation, excerpt: 'Different excerpt' } },
    { ...hit, citation: { ...hit.citation, document_locator: { format: 'pdf', page: 9 } } },
    { ...hit, reference: { ...reference, passage: 2 } },
  ];
  for (const [index, mismatch] of mismatches.entries()) {
    if (index) view.action('Revalidate evidence').onClick();
    view.calls.at(-1).resolve({ items: [mismatch] });
    await tick();
    assert.match(view.text(), /page 2, block 3 · Unconfirmed/);
    assert.doesNotMatch(view.text(), /Record P-204 vibration|different_passage|Different excerpt|page 9/);
    assert.equal(view.checklist().disabled, true);
  }
});

test('L34.2 regeneration supersedes an outstanding check and cannot restore the older reply', async t => {
  const view = mount(t);
  await collect(view);
  view.action('Generate investigation report').onClick();
  const old = view.calls.at(-1);
  view.action('Regenerate report').onClick();
  const current = view.calls.at(-1);
  assert.notEqual(old, current);
  assert.ok(old.options.signal.aborted);
  current.resolve({ items: [null] });
  await tick();
  old.resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /Report review status · Needs attention/);
  assert.doesNotMatch(view.text(), /Record P-204 vibration/);
});

test('L34.2 a new analysis cannot inherit report acknowledgements or prior finding marks', async t => {
  const view = mount(t);
  view.props.model = model;
  await collect(view);
  const analyze = async result => {
    view.action('Analyze investigation with local AI').onClick();
    view.calls.at(-1).resolve(result);
    await tick();
  };
  const generate = async () => {
    view.action('Generate investigation report').onClick();
    view.calls.at(-1).resolve({ items: [hit] });
    await tick();
  };
  await analyze(analyzed);
  view.enter('Finding review', 'Reviewed');
  await generate();
  assert.match(view.text(), /Human review · Reviewed/);
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  view.action('Return to investigation').onClick();
  view.enter('Reported problem', 'A different observation was reported.');
  assert.doesNotMatch(view.text(), /Documented check wording/);
  await analyze({ ...analyzed, findings: [{ ...analyzed.findings[0], category: 'context_needed', explanation: 'Additional context is needed.' }] });
  await generate();
  assert.match(view.text(), /Human review · Unreviewed/);
  assert.match(view.text(), /Report review status · Draft/);
  assert.doesNotMatch(view.text(), /Human review · Reviewed|Documented check wording/);
  view.props.model = 'ollama/another-model';
  assert.doesNotMatch(view.text(), /Report review status|Additional context is needed/);
});

function addEvent(view, description, time = '', configure = () => {}) {
  view.action('Add event').onClick();
  view.enter('Event description', description);
  view.enter('Event date or time', time);
  configure(view);
  view.action('Save event').onClick();
}

test('L35.1 records, corrects and removes a reported event without a request', t => {
  const view = mount(t);
  view.create();
  assert.match(view.text(), /No maintenance events recorded/);
  view.action('Add event').onClick();
  assert.equal(view.action('Save event').disabled, true);
  view.action('Cancel event edit').onClick();
  addEvent(view, 'Pressure reading', 'around shift change', editor => {
    editor.enter('Event category', 'Measurement');
    editor.enter('Event measurement', '-2.50');
    editor.enter('Measurement unit', 'bar');
    editor.enter('Event context', 'Reported at handover');
    editor.enter('Approximate time', true);
    editor.enter('Conflicting or unresolved', true);
  });
  assert.match(view.text(), /Measurement · User-reported · unverified.*Approximate time · around shift change.*Conflicting or unresolved.*-2.50 bar.*Reported at handover/);
  view.action('Edit event Pressure reading').onClick();
  view.enter('Event date or time', '2026-12-09');
  view.enter('Approximate time', false);
  view.enter('Event annotation', 'Measurement source still unresolved');
  view.action('Save event').onClick();
  assert.match(view.text(), /Date-only events.*Date only · 2026-12-09.*Investigator annotation · Measurement source still unresolved/);
  view.action('Remove event Pressure reading').onClick();
  assert.match(view.text(), /No maintenance events recorded/);
  assert.equal(view.calls.length, 0);
});

test('L35.1 sorts explicit offsets and dates separately, preserving ties and uncertain original input', t => {
  const view = mount(t);
  view.create();
  addEvent(view, 'Later instant', '2026-12-09T12:31:00+05:30');
  addEvent(view, 'First equal instant', ' 2026-12-09T12:30+05:30 ');
  addEvent(view, 'Second equal instant', '2026-12-09T07:00Z');
  addEvent(view, 'Later date', '2026-12-09');
  addEvent(view, 'Earlier date', '2024-02-29');
  addEvent(view, 'No timestamp');
  addEvent(view, 'No known timezone', '2026-12-09T07:00');
  addEvent(view, 'Unknown zero offset', '2026-12-09T07:00-00:00');
  addEvent(view, 'Timezone abbreviation', '2026-12-09 07:00 IST');
  addEvent(view, 'Invalid February date', '2026-02-30T10:00Z');
  addEvent(view, 'Invalid clock', '2026-12-09T24:00Z');
  addEvent(view, 'Invalid offset', '2026-12-09T07:00+24:00');
  const text = view.text();
  assert.match(text, /Events with explicit offsets.*First equal instant.*Minute precision ·  2026-12-09T12:30\+05:30 .*Second equal instant.*Later instant.*Second precision/);
  assert.match(text, /Date-only events.*Earlier date.*Later date.*Undated or uncertain-time events/);
  assert.match(text, /No timestamp.*Time unknown.*No known timezone.*Timezone unknown.*Unknown zero offset.*Timezone unknown.*Timezone abbreviation.*Unrecognized or ambiguous time.*Invalid February date.*Invalid calendar date.*Invalid clock.*Invalid calendar date/);
  assert.match(text, /Invalid offset.*Invalid calendar date, clock time or offset · 2026-12-09T07:00\+24:00/);
  assert.equal(view.calls.length, 0);
});

const timelineEvidenceKey = `${reference.source_id}:${reference.revision}:${reference.digest}:${reference.passage}:${reference.excerpt_digest}`;
function addLinkedEvent(view) {
  addEvent(view, 'Prior inspection from log', '', editor => editor.enter('Supporting passage', timelineEvidenceKey));
}

test('L35.1 checks exact timeline passages explicitly and withholds them after inventory change or verification failure', async t => {
  const view = mount(t);
  await collect(view);
  addLinkedEvent(view);
  assert.equal(view.calls.length, 2);
  assert.match(view.text(), /Source-documented · investigator linked.*page 2, block 3 · Unconfirmed/);
  view.action('Revalidate timeline evidence').onClick();
  assert.deepEqual(JSON.parse(view.calls.at(-1).options.body).references, [reference]);
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /page 2, block 3 · Verified at last check.*Source digest.*Excerpt digest.*Record P-204 vibration/);
  view.action('Revalidate timeline evidence').onClick();
  view.calls.at(-1).reject(new view.ApiError(503));
  await tick();
  assert.match(view.text(), /page 2, block 3 · Unconfirmed.*excerpt is withheld.*Timeline evidence could not be verified/);
  view.props.sources = [{ ...source, revision: 2 }];
  assert.match(view.text(), /revision 1 · page 2, block 3 · Stale or unavailable/);
  assert.doesNotMatch(view.text(), /Record P-204 vibration/);
  view.action('Remove passage').onClick();
  assert.match(view.text(), /passage is no longer collected/);
  view.action('Edit event Prior inspection from log').onClick();
  view.enter('Supporting passage', '');
  view.action('Save event').onClick();
  assert.match(view.text(), /Prior inspection from logObservation · User-reported/);
});

test('L35.1 shows the ordered timeline in reports and loses checklist acknowledgements after event changes', async t => {
  const view = mount(t);
  await collect(view);
  addLinkedEvent(view);
  addEvent(view, 'Source-independent entry', '2026-10-02');
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /Report review status · Draft.*Maintenance event timeline.*Source-independent entry.*Prior inspection from log.*Verified at last check/);
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  assert.match(view.text(), /Review in progress/);
  view.action('Return to investigation').onClick();
  view.action('Remove passage').onClick();
  view.action('Edit event Source-independent entry').onClick();
  view.enter('Event description', 'Edited entry');
  view.action('Save event').onClick();
  assert.doesNotMatch(view.text(), /Report review status/);
  view.action('Generate investigation report').onClick();
  assert.match(view.text(), /Report review status · Needs attention.*Edited entry.*passage is no longer collected/);
  assert.doesNotMatch(view.text(), /Record P-204 vibration|Review in progress/);
  assert.equal(view.checklist().disabled, true);
});

test('L35.1 event changes and workspace replacement abort obsolete timeline checks', async t => {
  const old = mount(t);
  await collect(old);
  addLinkedEvent(old);
  old.action('Revalidate timeline evidence').onClick();
  const deleted = old.calls.at(-1);
  old.action('Remove event Prior inspection from log').onClick();
  old.text();
  assert.ok(deleted.options.signal.aborted);
  addLinkedEvent(old);
  old.action('Revalidate timeline evidence').onClick();
  const abandoned = old.calls.at(-1);
  old.unmount();
  assert.ok(abandoned.options.signal.aborted);
  deleted.resolve({ items: [hit] });
  abandoned.resolve({ items: [hit] });
  await tick();
  const fresh = mount(t);
  fresh.create();
  assert.match(fresh.text(), /No maintenance events recorded/);
  assert.doesNotMatch(fresh.text(), /Prior inspection from log|Report review status/);
  assert.equal(fresh.calls.length, 0);
});

const eventBasics = ['Event description reviewed', 'Timestamp precision and uncertainty reviewed'];
function acknowledgeEvent(view, index = 0, additional = []) {
  for (const label of [...eventBasics, ...additional]) view.enter(label, true, index);
}

test('L35.2 conditional acknowledgements require a deliberate Reviewed action', t => {
  const view = mount(t);
  view.create();
  addEvent(view, 'Recorded reading', '', editor => {
    editor.enter('Event measurement', '7.5');
    editor.enter('Measurement unit', 'mm/s');
    editor.enter('Conflicting or unresolved', true);
  });
  assert.match(view.text(), /Event review · Unreviewed/);
  assert.doesNotMatch(view.text(), /Evidence association inspected/);
  assert.equal(view.action('Mark event reviewed').disabled, true);
  acknowledgeEvent(view, 0, ['Measurement and units reviewed']);
  assert.equal(view.action('Mark event reviewed').disabled, true);
  view.enter('Conflicting or unresolved information acknowledged', true);
  assert.match(view.text(), /Event review · Unreviewed/);
  view.action('Mark event reviewed').onClick();
  assert.match(view.text(), /Event review · Reviewed/);
  view.action('Flag for clarification').onClick();
  assert.match(view.text(), /Event review · Needs clarification/);
  view.action('Clear event review').onClick();
  assert.match(view.text(), /Event review · Unreviewed/);
  assert.equal(view.action('Mark event reviewed').disabled, true);
});

test('L35.2 edits clear only the changed event review and show explicit multi-event time conflicts in reports', t => {
  const view = mount(t);
  view.create();
  addEvent(view, 'First observation', '2026-12-09T07:00Z', editor => editor.enter('Ordering uncertain or time conflict', true));
  addEvent(view, 'Second observation', '2026-12-09T12:30+05:30', editor => editor.enter('Ordering uncertain or time conflict', true));
  for (const index of [0, 1]) {
    acknowledgeEvent(view, index, ['Conflicting or unresolved information acknowledged']);
    view.action('Mark event reviewed', index).onClick();
  }
  view.action('Edit event First observation').onClick();
  view.action('Save event').onClick();
  assert.match(view.text(), /2 reviewed · 0 unreviewed/);
  view.action('Edit event First observation').onClick();
  view.enter('Event annotation', 'Time was entered from a recollection');
  view.action('Save event').onClick();
  assert.match(view.text(), /1 reviewed · 1 unreviewed/);
  assert.equal(view.action('Mark event reviewed').disabled, true);
  view.action('Generate investigation report').onClick();
  assert.match(view.text(), /2 total events · 2 user-reported · 0 source-documented/);
  assert.match(view.text(), /2 with uncertain time or ordering/);
  assert.match(view.text(), /First observation.*07:00Z.*Ordering uncertain.*Event review · Unreviewed.*Second observation.*12:30\+05:30.*Ordering uncertain.*Event review · Reviewed/);
  assert.equal(view.calls.length, 0);
});

test('L35.2 linked review fails closed on excerpt-digest and locator mismatches and needs explicit review after recovery', async t => {
  const view = mount(t);
  await collect(view);
  addLinkedEvent(view);
  acknowledgeEvent(view);
  assert.equal(view.action('Mark event reviewed').disabled, true);
  const check = async item => {
    view.action('Revalidate timeline evidence').onClick();
    assert.deepEqual(JSON.parse(view.calls.at(-1).options.body).references, [reference]);
    view.calls.at(-1).resolve({ items: [item] });
    await tick();
  };
  await check(hit);
  acknowledgeEvent(view, 0, ['Evidence association inspected']);
  view.action('Mark event reviewed').onClick();
  assert.match(view.text(), /Event review · Reviewed/);
  await check({ ...hit, reference: { ...reference, excerpt_digest: 'd'.repeat(64) } });
  assert.match(view.text(), /page 2, block 3 · Unconfirmed.*Event review · Unreviewed/);
  await check({ ...hit, citation: { ...hit.citation, document_locator: { format: 'pdf', page: 9 } } });
  assert.doesNotMatch(view.text(), /revision 1 · page 9|Event review · Reviewed/);
  await check(hit);
  assert.match(view.text(), /Verified at last check.*Event review · Unreviewed/);
  assert.equal(view.action('Mark event reviewed').disabled, true);
});

test('L35.2 evidence loss invalidates the report and a successful recheck still requires regeneration', async t => {
  const view = mount(t);
  await collect(view);
  addLinkedEvent(view);
  view.action('Revalidate timeline evidence').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  acknowledgeEvent(view, 0, ['Evidence association inspected']);
  view.action('Mark event reviewed').onClick();
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /1 reviewed · 0 unreviewed/);
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  view.props.sources = undefined;
  assert.match(view.text(), /Report review status · Needs attention/);
  assert.doesNotMatch(view.text(), /Record P-204 vibration|Event review · Reviewed/);
  view.props.sources = [source];
  view.action('Revalidate evidence').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /Report review status · Needs attention.*Regenerate the report/);
  assert.equal(view.checklist().disabled, true);
  view.action('Regenerate report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /Report review status · Draft/);
  assert.match(view.text(), /0 reviewed · 1 unreviewed/);
  assert.ok(view.checklist().items.every(item => !item.checked));
});

test('L35.2 unrelated edits preserve confirmed linked review, while replacement, removal and detachment invalidate it', async t => {
  const view = mount(t);
  await collect(view);
  addEvent(view, 'Reported event', '2026-12-09');
  addLinkedEvent(view);
  const checkAndReview = async () => {
    view.action('Revalidate timeline evidence').onClick();
    view.calls.at(-1).resolve({ items: [hit] });
    await tick();
    acknowledgeEvent(view, 1);
    view.enter('Evidence association inspected', true);
    view.action('Mark event reviewed', 1).onClick();
    assert.match(view.text(), /Prior inspection from log.*Verified at last check.*Event review · Reviewed/);
  };
  await checkAndReview();
  view.action('Edit event Reported event').onClick();
  view.enter('Event date or time', '2026-12-08');
  view.action('Save event').onClick();
  assert.match(view.text(), /Prior inspection from log.*Verified at last check.*Event review · Reviewed/);

  view.props.sources = [{ ...source, revision: 2, digest: 'f'.repeat(64) }];
  assert.match(view.text(), /revision 1 · page 2, block 3 · Stale or unavailable.*Event review · Unreviewed/);
  view.props.sources = [];
  assert.match(view.text(), /1 stale or unavailable associations/);
  view.props.sources = [source];
  assert.match(view.text(), /page 2, block 3 · Unconfirmed/);
  assert.equal(view.action('Mark event reviewed', 1).disabled, true);
  await checkAndReview();
  view.action('Remove passage').onClick();
  assert.match(view.text(), /passage is no longer collected.*Event review · Unreviewed/);
  assert.equal(view.action('Mark event reviewed', 1).disabled, true);
});

test('L37.1 catalog defines bounded and versioned templates with compatible shared fields', t => {
  const { templates } = mount(t);
  const catalog = templates.INVESTIGATION_TEMPLATES;
  assert.deepEqual(catalog.map(({ id, version }) => [id, version]), [
    ['general-equipment', 1], ['centrifugal-pump', 1], ['electric-motor', 1], ['heat-exchanger', 1], ['pressure-vessel', 1],
  ]);
  assert.equal(templates.DEFAULT_TEMPLATE_ID, 'general-equipment');
  const shared = new Map();
  for (const template of catalog) {
    assert.ok(template.name && template.category && template.description);
    assert.ok(template.sections.length > 0 && template.sections.length <= 4);
    assert.equal(new Set(template.sections.map(section => section.id)).size, template.sections.length);
    const fields = template.sections.flatMap(section => section.fields);
    assert.ok(fields.length <= 20);
    assert.equal(new Set(fields.map(field => field.id)).size, fields.length);
    for (const field of fields) {
      assert.match(field.id, /^[a-z][a-z-]*$/);
      assert.ok(field.label && field.description && field.version === 1 && field.maxLength <= 1000);
      assert.ok(['short-text', 'observation', 'date-time-text', 'status', 'measurement'].includes(field.kind));
      if (field.kind === 'measurement') assert.deepEqual([field.maxLength, field.unitMaxLength], [64, 48]);
      if (field.kind === 'status') assert.ok(field.options.every(option => option.length <= field.maxLength));
      if (shared.has(field.id)) assert.equal(shared.get(field.id), field);
      shared.set(field.id, field);
    }
  }
  assert.ok(shared.size <= 48);
  assert.deepEqual(catalog[3].sections.slice(1, 3).map(section => section.id), ['side-a', 'side-b']);
  assert.ok(catalog[4].sections.find(section => section.id === 'observations').fields.some(field => field.id === 'vessel-pressure'));
  const original = shared.get('pump-discharge-pressure');
  assert.notEqual(templates.fieldKey(original), templates.fieldKey({ ...original, version: 2 }));
  assert.notEqual(templates.fieldKey(original), templates.fieldKey({ ...original, kind: 'short-text' }));
});

test('L37.1 preserves numeric text and original units, bounds inputs and distinguishes explicit value states', t => {
  const view = mount(t);
  const { EMPTY_VALUE, invalidMeasurement, updateTemplateValue, INVESTIGATION_TEMPLATES } = view.templates;
  const field = INVESTIGATION_TEMPLATES[1].sections.flatMap(section => section.fields).find(field => field.id === 'pump-discharge-pressure');
  assert.equal(EMPTY_VALUE.state, 'unentered');
  for (const state of ['unknown', 'unavailable', 'notApplicable', 'unentered']) {
    assert.equal(updateTemplateValue(field, EMPTY_VALUE, { kind: 'state', state }).state, state);
  }
  const input = updateTemplateValue(field, EMPTY_VALUE, { kind: 'raw', text: ' -002.500 ' });
  const reading = updateTemplateValue(field, input, { kind: 'unit', text: ' bar(g) ' });
  assert.deepEqual(reading, { state: 'known', raw: ' -002.500 ', unit: ' bar(g) ' });
  assert.equal(invalidMeasurement(field, reading), false);
  for (const raw of ['NaN', 'Infinity', '1e999', 'bad -2.5', '1+2']) {
    const invalid = updateTemplateValue(field, reading, { kind: 'raw', text: raw });
    assert.equal(invalid.raw, raw);
    assert.equal(invalidMeasurement(field, invalid), true);
  }
  const unknown = updateTemplateValue(field, reading, { kind: 'state', state: 'unknown' });
  assert.deepEqual(unknown, { ...reading, state: 'unknown' });
  assert.equal(updateTemplateValue(field, reading, { kind: 'raw', text: '1'.repeat(70) }).raw.length, 64);
  assert.equal(updateTemplateValue(field, reading, { kind: 'unit', text: 'u'.repeat(60) }).unit.length, 48);
  const notes = INVESTIGATION_TEMPLATES[0].sections[2].fields[0];
  assert.equal(updateTemplateValue(notes, EMPTY_VALUE, { kind: 'raw', text: 'a'.repeat(1100) }).raw.length, 1000);
});

test('L37.1 switches and removes templates while preserving compatible inputs and original core fields', t => {
  const view = mount(t);
  assert.match(view.text(), /General Equipment Investigation · Version 1/);
  view.enter('Equipment identifier', 'P-037');
  view.enter('Equipment type or description', 'Site item 44');
  view.enter('Reported problem', 'Reported vibration');
  view.enter('Manufacturer value', 'Fixture manufacturer');
  view.enter('Reported operating state value', 'Standby');
  view.enter('Reported intervention date or time value', 'Around shift change');
  view.enter('Select investigation template', 'centrifugal-pump@1');
  assert.match(view.text(), /Centrifugal Pump Investigation · Version 1/);
  for (const [label, expected] of [['Equipment identifier', 'P-037'], ['Equipment type or description', 'Site item 44'],
    ['Reported problem', 'Reported vibration'], ['Manufacturer value', 'Fixture manufacturer'],
    ['Reported operating state value', 'Standby'], ['Reported intervention date or time value', 'Around shift change']]) {
    assert.equal(view.controls(label).length, 1);
    assert.equal(view.controls(label)[0].props.value, expected);
  }
  view.enter('Discharge pressure value', 'bad reading');
  view.enter('Discharge pressure unit', 'bar(g)');
  assert.match(view.text(), /Enter a finite number/);
  assert.equal(view.controls('Discharge pressure value')[0].props['aria-invalid'], true);
  view.enter('Suction pressure status', 'unavailable');
  view.enter('Measured vibration status', 'notApplicable');
  view.enter('Select investigation template', 'electric-motor@1');
  assert.equal(view.controls('Measured vibration status')[0].props.value, 'notApplicable');
  assert.equal(view.controls('Observed motor voltage status')[0].props.value, 'unentered');
  assert.equal(view.controls('Discharge pressure value').length, 0);
  assert.match(view.text(), /Retained values from other templates.*Discharge pressure · Centrifugal Pump Investigation · Version 1.*bad reading · unit bar\(g\).*Not available/);
  view.enter('Select investigation template', '');
  assert.match(view.text(), /Retained values from other templates.*Fixture manufacturer/);
  view.enter('Select investigation template', 'centrifugal-pump@1');
  assert.equal(view.controls('Discharge pressure value')[0].props.value, 'bad reading');
  assert.equal(view.controls('Discharge pressure unit')[0].props.value, 'bar(g)');
  view.enter('Discharge pressure status', 'unknown');
  assert.match(view.text(), /Earlier entry retained · bad reading · unit bar\(g\)/);
  view.enter('Discharge pressure status', 'known');
  assert.equal(view.controls('Discharge pressure value')[0].props.value, 'bad reading');
  assert.equal(view.calls.length, 0);
});

test('L37.1 template values survive a report round trip without populating the timeline', t => {
  const view = mount(t);
  view.create();
  view.enter('Select investigation template', 'heat-exchanger@1');
  view.enter('Side A designation and service value', 'Reported cooling stream');
  view.enter('Side A inlet temperature value', '0012.500');
  view.enter('Side A inlet temperature unit', '°C');
  assert.match(view.text(), /No maintenance events recorded/);
  view.action('Generate investigation report').onClick();
  assert.match(view.text(), /Maintenance Investigation Report/);
  assert.match(view.text(), /Equipment-Specific Investigation Details.*Reported cooling stream.*0012\.500 · unit °C/);
  assert.doesNotMatch(view.text(), /Maintenance event timeline|Report review status · Reviewed/);
  view.action('Return to investigation').onClick();
  assert.match(view.text(), /Heat Exchanger Investigation · Version 1/);
  assert.equal(view.controls('Side A inlet temperature value')[0].props.value, '0012.500');
  assert.equal(view.controls('Side A inlet temperature unit')[0].props.value, '°C');
  assert.equal(view.calls.length, 0);
});

test('L37.1 template edits stay outside analysis requests and disappear at investigation teardown', async t => {
  const view = mount(t);
  view.props.model = model;
  await collect(view);
  view.enter('Select investigation template', 'pressure-vessel@1');
  view.enter('Vessel service or contents value', 'Template-only fixture context');
  view.enter('User-provided measurements', 'Legacy investigator reading');
  assert.equal(view.calls.length, 2);
  view.action('Analyze investigation with local AI').onClick();
  const pending = view.calls[2];
  assert.equal(JSON.parse(pending.options.body).context.measurements, 'Legacy investigator reading');
  assert.doesNotMatch(pending.options.body, /Template-only fixture context|pressure-vessel/);
  view.enter('Select investigation template', 'general-equipment@1');
  assert.match(view.text(), /Retained values from other templates.*Template-only fixture context/);
  assert.equal(pending.options.signal.aborted, false);
  view.unmount();
  assert.equal(pending.options.signal.aborted, true);
  pending.resolve(analyzed);
  await tick();
  const replacement = mount(t);
  assert.match(replacement.text(), /General Equipment Investigation · Version 1/);
  assert.doesNotMatch(replacement.text(), /Template-only fixture context|Retained values from other templates|Documented check wording/);
});

test('L37.2 validates catalog identity, isolates malformed rows and preserves invalid measurement text', t => {
  const { templates } = mount(t);
  const catalog = templates.INVESTIGATION_TEMPLATES;
  for (const definition of catalog) assert.equal(templates.inspectTemplate(definition, {}).issue, undefined);
  assert.equal(templates.inspectTemplate(null, {}).issue, undefined);
  for (const identity of [{ id: 'missing-template', version: 1 }, { id: 'centrifugal-pump', version: 2 }]) {
    assert.match(templates.inspectTemplate(identity, {}).issue, /ID or version is unavailable/);
  }
  const pump = catalog[1];
  const field = pump.sections[1].fields.find(item => item.id === 'pump-discharge-pressure');
  const duplicate = { ...pump, sections: [...pump.sections, { id: 'duplicate', label: 'Duplicate', fields: [field] }] };
  assert.match(templates.inspectTemplate(pump, {}, [duplicate]).issue, /duplicate field IDs/);
  const id = templates.fieldKey(field);
  const row = { field, template: pump, value: { state: 'known', raw: '2.5 not a number', unit: 'bar(g)' } };
  let inspection = templates.inspectTemplate(pump, { [id]: row, 'invented@1:measurement': row });
  assert.equal(inspection.isolated, 1);
  const value = inspection.sections.flatMap(section => section.fields).find(item => item.field.id === field.id);
  assert.equal(value.value.raw, row.value.raw);
  assert.match(value.warning, /finite number/);
  for (const corrupt of [{ ...row, template: { id: pump.id, version: 3 } },
    { ...row, value: { ...row.value, unit: 'x'.repeat(49) } }, { ...row, value: { ...row.value, raw: 'x'.repeat(65) } },
    { ...row, associations: [hit, hit] }]) {
    inspection = templates.inspectTemplate(pump, { [id]: corrupt });
    assert.equal(inspection.isolated, 1);
  }
});

test('L37.2 projects exact values, field states, warnings and retained values into the deterministic report', t => {
  const view = mount(t);
  view.create();
  view.enter('Select investigation template', 'electric-motor@1');
  view.enter('Observed motor current value', '027.500');
  view.enter('Observed motor current unit', 'A');
  view.enter('Select investigation template', 'centrifugal-pump@1');
  view.enter('Discharge pressure value', '-002.500');
  view.enter('Discharge pressure unit', 'bar(g)');
  view.enter('Suction pressure value', 'entered text');
  view.enter('Fluid temperature status', 'unknown');
  view.enter('Pump flow status', 'unavailable');
  view.enter('Measured vibration status', 'notApplicable');
  view.action('Generate investigation report').onClick();
  const text = view.text();
  assert.match(text, /Report overview.*Reported observations.*Equipment-Specific Investigation Details/);
  assert.match(text, /Centrifugal Pump Investigation · centrifugal-pump · Version 1/);
  assert.match(text, /Discharge pressureKnown value · Entered value -002\.500 · unit bar\(g\)/);
  assert.match(text, /Suction pressureInvalid input · Entered value entered text.*original text is retained/);
  assert.match(text, /Pump flowNot available.*Fluid temperatureUnknown.*Measured vibrationNot applicable/);
  assert.match(text, /Optional fields not entered.*Retained values from other templates.*Observed motor current · Electric Motor Investigation · Version 1.*027\.500 · unit A/);
  assert.doesNotMatch(text, /Maintenance event timeline|% complete|Report review status · Reviewed/);
  assert.equal(view.checklist().disabled, false);
  assert.equal(view.calls.length, 0);
});

test('L37.2 links and removes exact collected evidence independently of the field value', async t => {
  const view = mount(t);
  await collect(view);
  view.enter('Select investigation template', 'centrifugal-pump@1');
  view.enter('Discharge pressure value', '-2.5000');
  assert.equal(view.action('Remove association'), undefined);
  assert.equal(view.controls('Link Discharge pressure to manual.pdf', true).length, 1);
  view.enter('Link Discharge pressure to manual.pdf', true);
  const selected = view.controls('Link Discharge pressure to manual.pdf', true)[0].props;
  assert.ok(selected.checked && selected.disabled);
  selected.onChange({ target: { checked: true } });
  assert.equal(view.action('Remove association', 1), undefined);
  assert.match(view.text(), /revision 1 · page 2, block 3 · Verified at last check/);
  assert.match(view.text(), new RegExp(`Source digest ${reference.digest} · Excerpt digest ${reference.excerpt_digest}`));
  view.action('Revalidate template evidence').onClick();
  const verification = view.calls.at(-1);
  assert.deepEqual(JSON.parse(verification.options.body).references, [reference]);
  verification.resolve({ items: [hit] });
  await tick();
  view.action('Remove association').onClick();
  assert.equal(view.action('Remove association'), undefined);
  assert.equal(view.controls('Discharge pressure value')[0].props.value, '-2.5000');
  assert.equal(view.controls('Link Discharge pressure to manual.pdf', true)[0].props.checked, false);
});

test('L37.2 bounds links per field and across the investigation', async t => {
  const view = mount(t);
  const variants = [hit, ...[1, 2, 3].map(index => ({ ...hit,
    reference: { ...reference, passage: index }, citation: { ...hit.citation, passage_id: `${source.source_id}_chunk_${index}`,
      excerpt: `Synthetic passage ${index}`, document_locator: { format: 'pdf', page: index + 2 } } }))];
  view.create();
  view.enter('Search terms', 'pressure');
  view.action('Search passages').onClick();
  view.calls[0].resolve({ items: variants });
  await tick();
  for (let index = 0; index < variants.length; index++) view.action('Add passage').onClick();
  view.text();
  view.calls.at(-1).resolve({ items: variants });
  await tick();
  view.enter('Select investigation template', 'centrifugal-pump@1');
  for (const field of ['Discharge pressure', 'Suction pressure', 'Pump flow', 'Fluid temperature']) {
    const label = `Link ${field} to manual.pdf`;
    for (let index = 0; index < 3; index++) view.enter(label, true, index);
    const fourth = view.controls(label, true)[3].props;
    assert.equal(fourth.disabled, true);
    fourth.onChange({ target: { checked: true } });
    assert.equal(view.controls(label, true)[3].props.checked, false);
  }
  assert.equal(view.controls('Link Pump noise to manual.pdf', true)[0].props.disabled, true);
  assert.equal(view.action('Remove association', 12), undefined);
});

test('L37.2 report evidence mismatch fails closed and fresh verification requires new review', async t => {
  const view = mount(t);
  await collect(view);
  view.enter('Select investigation template', 'centrifugal-pump@1');
  view.enter('Link Discharge pressure to manual.pdf', true);
  view.action('Generate investigation report').onClick();
  const check = view.calls.at(-1);
  assert.deepEqual(JSON.parse(check.options.body).references, [reference]);
  check.resolve({ items: [{ ...hit, citation: { ...hit.citation, document_locator: { format: 'pdf', page: 99 } } }] });
  await tick();
  assert.match(view.text(), /page 2, block 3 · Unconfirmed.*original reference is retained/);
  assert.doesNotMatch(view.text(), /page 99|Record P-204 vibration/);
  assert.equal(view.checklist().disabled, true);
  view.action('Revalidate evidence').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /Verified at last check/);
  assert.equal(view.checklist().disabled, true);
  view.action('Regenerate report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.equal(view.checklist().disabled, false);
  assert.ok(view.checklist().items.every(item => !item.checked));
  view.action('Return to investigation').onClick();
  view.props.sources = [{ ...source, revision: 2, digest: 'd'.repeat(64) }];
  assert.match(view.text(), /revision 1 · page 2, block 3 · Stale or unavailable/);
  assert.doesNotMatch(view.text(), /Record P-204 vibration|revision 2 · page/);
  view.props.sources = [];
  assert.match(view.text(), /revision 1 · page 2, block 3 · Stale or unavailable/);
  view.action('Remove passage').onClick();
  assert.match(view.text(), /The passage is no longer collected/);
  assert.ok(view.action('Revalidate template evidence').disabled);
});

test('L37.2 edits invalidate previews and template switches abort obsolete requests', async t => {
  const view = mount(t);
  await collect(view);
  view.enter('Select investigation template', 'centrifugal-pump@1');
  view.enter('Discharge pressure value', '03.50');
  view.enter('Link Discharge pressure to manual.pdf', true);
  view.action('Revalidate template evidence').onClick();
  const obsolete = view.calls.at(-1);
  view.enter('Select investigation template', 'electric-motor@1');
  view.text();
  assert.ok(obsolete.options.signal.aborted);
  obsolete.resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /Retained values from other templates.*page 2, block 3 · Unconfirmed/);
  view.enter('Select investigation template', 'centrifugal-pump@1');
  const unit = view.controls('Discharge pressure unit')[0].props.onChange;
  view.action('Generate investigation report').onClick();
  const oldReport = view.calls.at(-1);
  unit({ target: { value: 'kPa' } });
  view.text();
  assert.ok(oldReport.options.signal.aborted);
  oldReport.resolve({ items: [hit] });
  await tick();
  assert.doesNotMatch(view.text(), /Report review checklist/);
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /Entered value 03\.50 · unit kPa/);
  assert.ok(view.checklist().items.every(item => !item.checked));
  view.action('Return to investigation').onClick();
  view.action('Revalidate template evidence').onClick();
  const abandoned = view.calls.at(-1);
  view.unmount();
  assert.ok(abandoned.options.signal.aborted);
  abandoned.resolve({ items: [hit] });
  await tick();
  const fresh = mount(t);
  assert.doesNotMatch(fresh.text(), /03\.50|manual\.pdf.*Verified at last check|Retained values/);
  assert.equal(fresh.controls('Link Discharge pressure to manual.pdf', true).length, 0);
});

test('L37.2 status, selection and association edits reset preview review without clearing timeline review', async t => {
  const view = mount(t);
  await collect(view);
  view.enter('Select investigation template', 'centrifugal-pump@1');
  view.enter('Link Discharge pressure to manual.pdf', true);
  addEvent(view, 'Independent event');
  acknowledgeEvent(view);
  view.action('Mark event reviewed').onClick();

  async function changeWhileGenerating(change) {
    view.action('Generate investigation report').onClick();
    const obsolete = view.calls.at(-1);
    change();
    view.text();
    assert.ok(obsolete.options.signal.aborted);
    obsolete.resolve({ items: [hit] });
    await tick();
    assert.doesNotMatch(view.text(), /Report review checklist/);
    view.go('Timeline');
    assert.match(view.visibleText(), /Event review · Reviewed/);
  }

  const updateStatus = view.controls('Suction pressure status')[0].props.onChange;
  await changeWhileGenerating(() => updateStatus({ target: { value: 'unknown' } }));
  const switchTemplate = view.controls('Select investigation template')[0].props.onChange;
  await changeWhileGenerating(() => switchTemplate({ target: { value: 'electric-motor@1' } }));
  const remove = view.action('Remove association').onClick;
  await changeWhileGenerating(remove);
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.text(), /Report review status · Draft/);
  assert.match(view.text(), /Event review · Reviewed/);
  assert.ok(view.checklist().items.every(item => !item.checked));
});

test('exposes nine accessible investigation work areas in one workspace without starting work', t => {
  const view = mount(t);
  view.create();
  view.enter('Equipment identifier', 'ID-38');
  view.enter('Equipment type or description', 'Fixture pump');
  view.enter('Location or plant area', 'Area test');
  view.enter('Investigator notes', 'Investigator-only note');
  assert.match(view.visibleText(), /Fixture pump.*Area test.*Investigator-only note/);
  assert.match(view.navLayout(), /flex-wrap/);
  assert.match(view.visibleText(), /General Equipment Investigation · Version 1/);
  for (const [label, key] of [['Overview', 'overview'], ['Equipment details', 'equipment'], ['Evidence', 'evidence'],
    ['Troubleshooting', 'troubleshooting'], ['Timeline', 'timeline'], ['Historical Investigations', 'historical'], ['Conclusion and Actions', 'conclusion'], ['Report', 'report'], ['Document comparison', 'comparison']]) {
    view.go(label);
    assert.equal(view.panels().length, 9);
    assert.equal(view.panels().filter(panel => !panel.props.hidden).length, 1);
    assert.equal(view.activePanel().props.id, `investigation-fixture-${key}`);
    const active = view.nav().filter(node => node.props['aria-current'] === 'location');
    assert.equal(active.length, 1);
    assert.equal(active[0].props['aria-controls'], view.activePanel().props.id);
    assert.equal(view.activeNodes().find(node => node.props.id === view.activePanel().props['aria-labelledby']).props.tabIndex, -1);
    assert.equal(view.comparison().length, 1);
  }
  view.go('Overview');
  assert.match(view.visibleText(), /No comparison selections or entries recorded/);
  assert.match(view.visibleText(), /No current analysis/);
  assert.match(view.visibleText(), /Report not generated/);
  assert.equal(view.calls.length, 0);
});

test('L38.1 counts unique passages and leaves comparison progress separate from the investigation', async t => {
  const view = mount(t);
  await collect(view);
  view.go('Equipment details');
  view.enter('Manufacturer value', 'Entered manufacturer');
  view.enter('Link Manufacturer to manual.pdf', true);
  view.enter('Link Reported operating state to manual.pdf', true);
  view.go('Document comparison');
  const [comparison] = view.comparison();
  assert.deepEqual(comparison.props.sources, [source]);
  comparison.props.onProgress({ documents: 1, revisions: 2, passages: 3, entries: 1 });
  view.go('Overview');
  assert.match(view.visibleText(), /1 collected · 1 verified at last check · 0 stale or unavailable · 0 unconfirmed/);
  assert.match(view.visibleText(), /1 collected passage linked to template fields/);
  assert.match(view.visibleText(), /1 selected source document · 2 revisions · 3 collected passages · 1 comparison entry/);
  view.go('Equipment details');
  assert.equal(view.controls('Manufacturer value')[0].props.value, 'Entered manufacturer');
  assert.ok(view.controls('Link Manufacturer to manual.pdf', true)[0].props.checked);
  view.go('Evidence');
  assert.match(view.visibleText(), /manual.pdf · revision 1 · page 2, block 3/);
  view.go('Overview');
  view.go('Evidence');
  assert.match(view.visibleText(), /manual.pdf · revision 1 · page 2, block 3/);
  assert.equal(view.calls.length, 2);
});

test('L38.1 preserves running analysis, timeline review and report checklist through navigation', async t => {
  const view = mount(t);
  view.props.model = model;
  await collect(view);
  view.go('Timeline');
  addEvent(view, 'Manual timeline event');
  acknowledgeEvent(view);
  view.action('Mark event reviewed').onClick();
  view.go('Troubleshooting');
  view.action('Analyze investigation with local AI').onClick();
  const pending = view.calls.at(-1);
  view.go('Overview');
  assert.match(view.visibleText(), /Analysis running/);
  assert.equal(pending.options.signal.aborted, false);
  pending.resolve(analyzed);
  await tick();
  assert.match(view.visibleText(), /1 AI suggestion · 1 unreviewed/);
  view.go('Troubleshooting');
  view.enter('Finding review', 'Reviewed');
  view.go('Report');
  assert.match(view.visibleText(), /Report not generated/);
  view.action('Generate investigation report').onClick();
  const reportEvidence = view.calls.at(-1);
  view.go('Overview');
  assert.match(view.visibleText(), /Checking report evidence/);
  assert.equal(reportEvidence.options.signal.aborted, false);
  reportEvidence.resolve({ items: [hit] });
  await tick();
  assert.match(view.visibleText(), /Report preview available · 0 of/);
  view.go('Report');
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  view.action('Return to investigation').onClick();
  assert.match(view.visibleText(), /1 of \d+ acknowledgements recorded/);
  assert.match(view.visibleText(), /1 event · 1 reviewed/);
  assert.match(view.visibleText(), /1 AI suggestion · 0 unreviewed/);
  view.go('Report');
  assert.equal(view.checklist().items[0].checked, true);
  assert.match(view.visibleText(), /Report review status · Review in progress/);
  for (let i = 1; i < view.checklist().items.length; i++) view.checklist().items[i].onChange({ currentTarget: { checked: true } });
  view.go('Overview');
  assert.match(view.visibleText(), /Report reviewed/);
  view.go('Report');
  assert.ok(view.checklist().items.every(item => item.checked));
  view.go('Equipment details');
  view.enter('Investigator notes', 'Actual snapshot change');
  view.go('Overview');
  assert.match(view.visibleText(), /Report requires regeneration/);
  assert.equal(view.calls.length, 4);
});

test('L38.1 evidence checks survive section switches and are discarded on workspace replacement', async t => {
  const view = mount(t);
  await collect(view);
  view.go('Evidence');
  const disclosure = view.activeNodes().find(node => node.type === 'details' && typeof node.props.onToggle === 'function');
  disclosure.props.onToggle({ currentTarget: { open: true } });
  view.visibleText();
  const pending = view.calls.at(-1);
  view.go('Overview');
  assert.equal(pending.options.signal.aborted, false);
  assert.match(view.visibleText(), /1 unconfirmed/);
  view.go('Evidence');
  assert.equal(view.calls.length, 3);
  view.unmount();
  assert.ok(pending.options.signal.aborted);
  pending.resolve({ items: [hit] });
  await tick();
  const replacement = mount(t);
  assert.match(replacement.visibleText(), /0 collected/);
  assert.match(replacement.visibleText(), /Investigation not started/);
  assert.equal(replacement.calls.length, 0);
});

test('L38.2 A: a pump measurement, source link, timeline review and report checklist survive repeated navigation', async t => {
  const view = mount(t, { integrated: true });
  view.go('Equipment details');
  view.create();
  view.go('Equipment details');
  view.enter('Equipment identifier', 'P-204');
  view.enter('Select investigation template', 'centrifugal-pump@1');
  view.enter('Discharge pressure value', '-002.500');
  view.enter('Discharge pressure unit', 'bar(g)');
  view.go('Evidence');
  view.enter('Search terms', 'pump');
  view.action('Search passages').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  view.action('Add passage').onClick();
  view.visibleText();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  view.go('Equipment details');
  view.enter('Link Discharge pressure to manual.pdf', true);
  view.go('Timeline');
  addEvent(view, 'Reported pressure reading', '2026-12-03T08:00Z');
  acknowledgeEvent(view);
  view.action('Mark event reviewed').onClick();
  view.go('Report');
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  for (const area of ['Timeline', 'Troubleshooting', 'Evidence', 'Report', 'Equipment details', 'Overview', 'Document comparison', 'Evidence', 'Document comparison', 'Report']) {
    view.go(area);
    assert.equal(view.activePanel().props.id, view.nav().find(node => node.props['aria-current'] === 'location').props['aria-controls']);
  }
  assert.match(view.visibleText(), /-002\.500 · unit bar\(g\)/);
  assert.match(view.visibleText(), /manual\.pdf · revision 1 · page 2, block 3/);
  assert.match(view.visibleText(), /Reported pressure reading/);
  assert.equal(view.checklist().items[0].checked, true);
  assert.equal(view.comparison().length, 1);
  assert.equal(view.calls.length, 3);
  view.go('Equipment details');
  assert.equal(view.controls('Link Discharge pressure to manual.pdf', true)[0].props.checked, true);
  view.enter('Discharge pressure unit', 'kPa');
  view.go('Report');
  assert.match(view.visibleText(), /Report requires regeneration/);
});

test('L38.2 B: failed exact checks withdraw hidden report excerpts and require regeneration after recovery', async t => {
  const view = mount(t);
  await collect(view);
  view.enter('Select investigation template', 'centrifugal-pump@1');
  view.enter('Link Discharge pressure to manual.pdf', true);
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  view.go('Equipment details');
  view.action('Revalidate template evidence').onClick();
  const stale = view.calls.at(-1);
  assert.deepEqual(JSON.parse(stale.options.body).references, [reference]);
  stale.resolve({ items: [null] });
  await tick();
  view.go('Report');
  assert.match(view.visibleText(), /Needs attention/);
  assert.match(view.visibleText(), /page 2, block 3/);
  assert.doesNotMatch(view.visibleText(), /Record P-204 vibration/);
  assert.equal(view.checklist().disabled, true);
  view.action('Revalidate evidence').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.equal(view.checklist().disabled, true);
  view.action('Regenerate report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.equal(view.checklist().disabled, false);
  assert.ok(view.checklist().items.every(item => !item.checked));
});

test('L38.2 B: a superseded collection response cannot overwrite stricter report evidence', async t => {
  const view = mount(t);
  await collect(view);
  view.action('Revalidate collected evidence').onClick();
  view.visibleText();
  const obsolete = view.calls.at(-1);
  view.action('Generate investigation report').onClick();
  const report = view.calls.at(-1);
  assert.notEqual(report, obsolete);
  assert.equal(obsolete.options.signal.aborted, true);
  report.resolve({ items: [null] });
  await tick();
  obsolete.resolve({ items: [hit] });
  await tick();
  assert.equal(view.checklist().disabled, true);
  view.go('Evidence');
  assert.match(view.visibleText(), /unavailable/);
  assert.doesNotMatch(view.visibleText(), /Record P-204 vibration/);
});

test('L38.2 C and F: troubleshooting keeps pending work through navigation, excludes template data and rejects invalid replies', async t => {
  const view = mount(t);
  view.props.model = model;
  await collect(view);
  view.enter('Select investigation template', 'centrifugal-pump@1');
  view.enter('Discharge pressure value', '-24.501');
  view.go('Troubleshooting');
  view.action('Analyze investigation with local AI').onClick();
  const pending = view.calls.at(-1);
  assert.doesNotMatch(pending.options.body, /-24\.501|centrifugal-pump/);
  view.go('Timeline');
  assert.equal(pending.options.signal.aborted, false);
  pending.resolve(analyzed);
  await tick();
  view.go('Troubleshooting');
  view.enter('Finding review', 'Reviewed');
  view.go('Equipment details');
  view.enter('Reported problem', 'Changed observation.');
  view.go('Troubleshooting');
  assert.doesNotMatch(view.visibleText(), /Documented check wording/);
  view.action('Analyze investigation with local AI').onClick();
  view.calls.at(-1).resolve({ ...analyzed, questions: [{ nested: 'invalid' }] });
  await tick();
  assert.match(view.visibleText(), /invalid or incomplete response/);
  view.action('Analyze investigation with local AI').onClick();
  view.calls.at(-1).reject(new view.ApiError(503, 'OLLAMA_UNAVAILABLE'));
  await tick();
  assert.match(view.visibleText(), /local model service is unavailable/);
  view.action('Analyze investigation with local AI').onClick();
  const cancelled = view.calls.at(-1);
  view.action('Cancel analysis').onClick();
  assert.ok(cancelled.options.signal.aborted);
  cancelled.resolve(analyzed);
  await tick();
  assert.doesNotMatch(view.visibleText(), /Documented check wording/);
  assert.equal(view.controls('Discharge pressure value')[0].props.value, '-24.501');
});

const secondSource = { ...source, source_id: 'd'.repeat(32), revision: 4, digest: 'e'.repeat(64), label: 'specification.pdf' };
const secondRef = { ...reference, source_id: secondSource.source_id, revision: 4, digest: secondSource.digest };
const secondHit = { ...hit, reference: secondRef, citation: { ...hit.citation, ...secondRef, label: secondSource.label,
  excerpt: 'Reported pressure limit -2.500 bar(g).', passage_id: secondSource.source_id + '_chunk_0' } };

async function comparisonEntry(view) {
  view.go('Document comparison');
  view.action('Open Cross-Document Comparison').onClick();
  for (const item of [hit, secondHit]) {
    const ref = item.reference;
    const key = `${ref.source_id}:${ref.revision}:${ref.digest}`;
    view.enter('Registered source', key);
    view.action('Select source revision').onClick();
    view.enter('Passage search source', key);
    view.enter('Passage search terms', 'field reading');
    view.action('Search selected document').onClick();
    view.calls.at(-1).resolve({ items: [item] });
    await tick();
    view.action('Attach passage').onClick();
  }
  view.action('Add comparison entry').onClick();
  view.enter('Comparison topic', 'Reported readings');
  view.enter('Entry outcome', 'Difference observed');
  view.enter('manual.pdf', true);
  view.enter('specification.pdf', true);
  view.action('Save comparison entry').onClick();
  view.enter('Analyze entry Reported readings', true);
}

test('L38.2 D and E: mounted comparison owns its evidence and finding reviews and rejects obsolete work on replacement', async t => {
  const view = mount(t, { integrated: true });
  const inventory = [source, secondSource];
  view.props.sources = inventory;
  view.props.model = model;
  await collect(view);
  await comparisonEntry(view);
  const action = 'Analyze comparison with local AI';
  view.action(action).onClick();
  const pending = view.calls.at(-1);
  assert.deepEqual(JSON.parse(pending.options.body).entries[0].references, [reference, secondRef]);
  const finding = { finding_key: 'F1', entry_id: 1, finding_type: 'possible_scope_difference',
    summary: 'Different context', statement_a: hit.citation.excerpt, statement_b: secondHit.citation.excerpt,
    evidence_keys: ['E1', 'E2'], evidence: [hit, secondHit], possible_difference: 'Conditions may differ.',
    context_needed: 'Applicability unknown.', uncertainty: 'Needs inspection.', suggested_questions: [] };
  view.go('Evidence');
  assert.equal(pending.options.signal.aborted, false);
  assert.doesNotMatch(view.visibleText(), /Reported pressure limit|Different context/);
  pending.resolve({ model, findings: [finding] });
  await tick();
  view.go('Document comparison');
  view.enter('AI suggestion review', 'Accepted as investigation lead');
  view.go('Report');
  view.action('Generate investigation report').onClick();
  const report = view.calls.at(-1);
  assert.deepEqual(JSON.parse(report.options.body).references, [reference]);
  report.resolve({ items: [hit] });
  await tick();
  assert.doesNotMatch(view.visibleText(), /Different context|specification\.pdf/);
  view.go('Document comparison');
  assert.match(view.visibleText(), /Accepted as investigation lead/);
  assert.match(view.visibleText(), /Difference observed · Review Unreviewed/);
  view.go('Evidence');
  view.props.sources = [{ ...source, revision: 2, digest: 'f'.repeat(64) }, secondSource];
  view.visibleText();
  view.go('Document comparison');
  assert.match(view.visibleText(), /Selected revision unavailable/);
  assert.doesNotMatch(view.visibleText(), /Record P-204 vibration|Different context/);
  view.action('Revalidate comparison evidence').onClick();
  const oldCheck = view.calls.at(-1);
  view.unmount();
  assert.ok(oldCheck.options.signal.aborted);
  oldCheck.resolve({ items: [secondHit] });
  await tick();
  const replacement = mount(t, { integrated: true });
  assert.match(replacement.visibleText(), /Investigation not started/);
  replacement.go('Document comparison');
  assert.doesNotMatch(replacement.visibleText(), /Reported readings|Different context|specification\.pdf/);
  assert.equal(replacement.calls.length, 0);
});

test('L38.2 F: a mismatched locator and failed retry leave the report unconfirmed, with original identity intact', async t => {
  const view = mount(t);
  await collect(view);
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  view.go('Evidence');
  view.action('Revalidate collected evidence').onClick();
  view.visibleText();
  view.calls.at(-1).resolve({ items: [{ ...hit, citation: { ...hit.citation, document_locator: { format: 'pdf', page: 9 } } }] });
  await tick();
  assert.match(view.visibleText(), /Collected evidence could not be verified/);
  assert.doesNotMatch(view.visibleText(), /Record P-204 vibration|page 9/);
  view.go('Report');
  assert.match(view.visibleText(), /revision 1 · page 2, block 3.*Unconfirmed/);
  assert.match(view.visibleText(), /Vibration was reported/);
  assert.equal(view.checklist().disabled, true);
  view.action('Revalidate evidence').onClick();
  view.calls.at(-1).reject(new view.ApiError(503));
  await tick();
  assert.match(view.visibleText(), /Needs attention/);
  assert.doesNotMatch(view.visibleText(), /Record P-204 vibration/);
  assert.equal(view.checklist().disabled, true);
});

test('L38.2 E: report verification survives navigation and aborts on investigation teardown', async t => {
  const old = mount(t, { integrated: true });
  old.props.model = model;
  await collect(old);
  old.enter('Select investigation template', 'centrifugal-pump@1');
  old.enter('Discharge pressure value', '-04.500');
  old.enter('Link Discharge pressure to manual.pdf', true);
  addEvent(old, 'Transient event');
  old.go('Troubleshooting');
  old.action('Analyze investigation with local AI').onClick();
  old.calls.at(-1).resolve(analyzed);
  await tick();
  old.enter('Finding review', 'Reviewed');
  old.go('Document comparison');
  old.action('Open Cross-Document Comparison').onClick();
  old.enter('Comparison title', 'Transient comparison');
  old.go('Report');
  old.action('Generate investigation report').onClick();
  const pending = old.calls.at(-1);
  old.go('Overview');
  assert.match(old.visibleText(), /Checking report evidence/);
  assert.equal(pending.options.signal.aborted, false);
  old.unmount();
  assert.ok(pending.options.signal.aborted);
  pending.resolve({ items: [hit] });
  await tick();
  const next = mount(t, { integrated: true });
  assert.match(next.visibleText(), /Investigation not started.*0 collected.*No current analysis.*0 events.*Report not generated/);
  next.go('Equipment details');
  assert.equal(next.controls('Investigation title')[0].props.value, '');
  assert.match(next.visibleText(), /General Equipment Investigation/);
  next.go('Document comparison');
  assert.ok(next.action('Open Cross-Document Comparison'));
  assert.equal(next.calls.length, 0);
});

test('L38.2 A and C: explicit finding and timeline review changes invalidate their report projection only', async t => {
  const view = mount(t);
  view.props.model = model;
  await collect(view);
  addEvent(view, 'Timeline review fixture');
  view.action('Analyze investigation with local AI').onClick();
  view.calls.at(-1).resolve(analyzed);
  await tick();
  const generate = async () => {
    view.go('Report');
    view.action('Generate investigation report').onClick();
    view.calls.at(-1).resolve({ items: [hit] });
    await tick();
    view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  };
  await generate();
  view.go('Troubleshooting');
  view.enter('Finding review', 'Reviewed');
  view.go('Report');
  assert.match(view.visibleText(), /Report requires regeneration/);
  await generate();
  view.go('Timeline');
  acknowledgeEvent(view);
  view.action('Mark event reviewed').onClick();
  view.go('Report');
  assert.match(view.visibleText(), /Report requires regeneration/);
  view.go('Troubleshooting');
  assert.equal(view.controls('Finding review')[0].props.value, 'Reviewed');
  await generate();
  view.go('Troubleshooting');
  view.action('Analyze investigation with local AI').onClick();
  view.go('Report');
  assert.match(view.visibleText(), /Report requires regeneration/);
  view.go('Timeline');
  assert.match(view.visibleText(), /Event review · Reviewed/);
});

test('L38.2 F: unsupported template identity blocks report generation without falling back', t => {
  const view = mount(t);
  view.create();
  view.templateForm().onSelect({ id: 'centrifugal-pump', version: 99 });
  view.go('Report');
  assert.equal(view.action('Generate investigation report').disabled, true);
  view.action('Generate investigation report').onClick();
  assert.match(view.visibleText(), /ID or version is unavailable/);
  assert.doesNotMatch(view.visibleText(), /Report overview/);
  assert.equal(view.calls.length, 0);
});

const conclusionArea = 'Conclusion and Actions';

function addConclusion(view, category, description, configure = () => {}) {
  view.action('Add conclusion').onClick();
  view.enter('Conclusion category', category);
  view.enter('Conclusion description', description);
  configure(view);
  assert.equal(view.action('Save conclusion').disabled, false);
  view.action('Save conclusion').onClick();
}

function prepareReview(view, id, state, note = '') {
  view.action(`Review conclusion ${id}`).onClick();
  view.enter('Conclusion review state', state);
  if (note) view.enter('Review note', note);
}

function acceptConclusion(view, id) {
  prepareReview(view, id, 'Accepted for this investigation');
  assert.equal(view.action('Save conclusion review').disabled, true);
  view.enter('I reviewed the entry', true);
  assert.equal(view.action('Save conclusion review').disabled, false);
  view.action('Save conclusion review').onClick();
}

test('L39.1 creates, edits and removes all categories with stable identity and explicit independent review', t => {
  const view = mount(t);
  view.create();
  view.go(conclusionArea);
  const categories = view.conclusion.conclusionCategories;
  categories.forEach((category, i) => addConclusion(view, category, `  Fixture ${i}\nObservation  `));
  acceptConclusion(view, 1);
  prepareReview(view, 2, 'Accepted for this investigation');
  view.enter('I reviewed the entry', true);
  assert.equal(view.action('Save conclusion review').disabled, true);
  view.action('Cancel conclusion or action edit').onClick();
  prepareReview(view, 3, 'Rejected');
  view.action('Save conclusion review').onClick();
  prepareReview(view, 4, 'Needs clarification');
  assert.equal(view.action('Save conclusion review').disabled, true);
  view.enter('Review note', 'Need context from both sources');
  view.action('Save conclusion review').onClick();
  assert.match(view.visibleText(), /Conclusion 3 · Rejected.*Conclusion 4 · Needs clarification.*Discrepancy unresolved.*Need context from both sources/s);
  for (let id = 1; id <= categories.length; id++) {
    view.action(`Edit conclusion ${id}`).onClick();
    assert.equal(view.controls('Conclusion description')[0].props.value, `  Fixture ${id - 1}\nObservation  `);
    view.enter('Context, uncertainty', `Edited ${id}`);
    if (id === 4) view.enter('Explanation of discrepancy', 'Records cover different dates.');
    view.action('Save conclusion').onClick();
    assert.match(view.visibleText(), new RegExp(`Conclusion ${id} · Unreviewed.*Edited ${id}`, 's'));
    if (id === 1) assert.match(view.visibleText(), /Conclusion 3 · Rejected/);
  }
  acceptConclusion(view, 4);
  for (let id = 1; id <= categories.length; id++) {
    view.action(`Remove conclusion ${id}`).onClick();
    if (id === 1) {
      view.action('Cancel conclusion or action edit').onClick();
      assert.ok(view.action('Edit conclusion 1'));
      view.action('Remove conclusion 1').onClick();
    }
    view.action('Confirm removal').onClick();
    assert.equal(view.action(`Edit conclusion ${id}`), undefined);
  }
  assert.match(view.visibleText(), /No conclusion entries recorded/);
  assert.equal(view.calls.length, 0);
});

test('L39.1 exact association validation rejects duplicate, uncollected and over-limit selections', t => {
  const { conclusion } = mount(t);
  const initial = { entries: [], actions: [] };
  const make = evidence => ({ kind: 'entry', input: { category: 'Supported findings', description: 'Synthetic', context: '',
    origin: 'User-reported', resolution: '', evidence } });
  const edit = (evidence, choices = [hit]) => conclusion.applyPlanEdit(initial, make(evidence), 1, choices, () => false);
  const forged = { ...hit, reference: { ...reference, passage: 99 } };
  const spoofedLocator = { ...hit, citation: { ...hit.citation, document_locator: { format: 'pdf', page: 10 } } };
  assert.equal(edit([forged]), initial);
  assert.equal(edit([hit, hit]), initial);
  const unique = Array.from({ length: 5 }, (_, passage) => ({ ...hit, reference: { ...reference, passage } }));
  assert.equal(edit(unique, unique), initial);
  const accepted = edit([spoofedLocator]);
  assert.equal(accepted.entries[0].evidence[0], hit);
  assert.deepEqual(accepted.entries[0].evidence[0].reference, reference);
  assert.deepEqual(accepted.entries[0].evidence[0].citation.document_locator, hit.citation.document_locator);
});

test('L39.1 lost evidence removes acceptance and excerpts from a hidden report, and late results cannot restore them', async t => {
  const view = mount(t);
  await collect(view);
  view.go(conclusionArea);
  addConclusion(view, 'Supported findings', 'Investigator interpretation of vibration record.',
    fixture => fixture.enter('Link manual.pdf', true));
  acceptConclusion(view, 1);
  view.go('Report');
  view.action('Generate investigation report').onClick();
  assert.deepEqual(JSON.parse(view.calls.at(-1).options.body).references, [reference]);
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  assert.match(view.visibleText(), /Conclusion 1 · Accepted for this investigation/);
  view.go('Evidence');
  view.action('Revalidate collected evidence').onClick();
  view.visibleText();
  const obsolete = view.calls.at(-1);
  view.props.sources = [{ ...source, revision: 2 }];
  view.visibleText();
  assert.ok(obsolete.options.signal.aborted);
  view.calls.at(-1).resolve({ items: [null] });
  obsolete.resolve({ items: [hit] });
  await tick();
  view.go('Report');
  assert.match(view.visibleText(), /Conclusion 1 · Unreviewed.*revision 1 · page 2, block 3 · Stale or unavailable/s);
  assert.doesNotMatch(view.visibleText(), /Record P-204 vibration\./);
  assert.equal(view.checklist().disabled, true);
  view.go(conclusionArea);
  prepareReview(view, 1, 'Accepted for this investigation');
  view.enter('I reviewed the entry', true);
  assert.equal(view.action('Save conclusion review').disabled, true);
  view.action('Cancel conclusion or action edit').onClick();
  view.props.sources = [source];
  view.visibleText();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.visibleText(), /Conclusion 1 · Unreviewed/);
  view.go('Report');
  view.action('Revalidate evidence').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.equal(view.checklist().disabled, true);
  view.action('Regenerate report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.equal(view.checklist().disabled, false);
  assert.ok(view.checklist().items.every(item => !item.checked));
  assert.match(view.visibleText(), /Conclusion 1 · Unreviewed/);
  assert.ok(view.calls.every(call => !call.url.endsWith('/analyze')));
});

function recordAction(view, description, status, priority, linked = '') {
  view.action('Add investigative action').onClick();
  view.enter('Action description', description);
  view.enter('Responsible role', 'Investigation coordinator');
  if (linked) view.enter('Related conclusion', linked);
  else view.enter('Rationale', 'Review the available records.');
  view.enter('Action priority', priority);
  view.enter('Action status', status);
  view.enter('Due date', '2026-12-20');
  view.action('Save investigative action').onClick();
}

test('L39.1 keeps all action statuses and priorities independent and flags edited, rejected and removed relationships', t => {
  const view = mount(t);
  view.create();
  view.go(conclusionArea);
  addConclusion(view, 'Unresolved hypotheses', 'Initial inquiry');
  const statuses = view.conclusion.actionStatuses;
  statuses.forEach((status, i) => recordAction(view, `Synthetic action ${i}`, status, ['Low', 'Normal', 'High'][i % 3], i === 0 ? '1' : ''));
  acceptConclusion(view, 1);
  assert.match(view.visibleText(), /Action 2 · Proposed · Low priority/);
  view.action('Edit conclusion 1').onClick();
  view.enter('Conclusion description', 'Changed inquiry');
  view.action('Save conclusion').onClick();
  assert.match(view.visibleText(), /Conclusion 1 changed · Review this relationship/);
  view.action('Edit action 2').onClick();
  view.enter('Action notes', 'Independent note');
  view.enter('Independent action review', 'Reviewed for investigation');
  view.action('Save investigative action').onClick();
  assert.match(view.visibleText(), /Action review · Reviewed for investigation.*Conclusion 1 changed/s);
  prepareReview(view, 1, 'Rejected');
  view.action('Save conclusion review').onClick();
  assert.match(view.visibleText(), /Conclusion 1 rejected · Review this relationship/);
  view.action('Remove conclusion 1').onClick();
  view.action('Confirm removal').onClick();
  assert.match(view.visibleText(), /Conclusion 1 removed · Review this relationship/);
  view.go('Overview');
  for (const status of statuses) assert.match(view.visibleText(), new RegExp(`${status} 1`));
  view.go('Report');
  view.action('Generate investigation report').onClick();
  assert.match(view.visibleText(), /Action 2 · Proposed.*Accepted for investigation.*In progress.*Investigator marked completed.*Deferred.*Cancelled/s);
  assert.equal(view.calls.length, 0);
  view.go(conclusionArea);
  view.action('Remove action 2').onClick();
  view.action('Confirm removal').onClick();
  view.go('Report');
  assert.match(view.visibleText(), /Report requires regeneration/);
});

test('L39.1 report projection and checklist follow saved edits while navigation and separate comparison preserve state', async t => {
  const view = mount(t, { integrated: true });
  view.props.sources = [source, secondSource];
  await collect(view);
  view.go(conclusionArea);
  view.conclusion.conclusionCategories.forEach((category, i) => addConclusion(view, category, `Report category ${i}`,
    fixture => { if (i === 0) fixture.enter('Link manual.pdf', true); }));
  acceptConclusion(view, 1);
  recordAction(view, 'Review inspection records', 'Proposed', 'Normal', '1');
  view.go('Report');
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  for (const category of view.conclusion.conclusionCategories) assert.ok(view.visibleText().includes(category));
  assert.match(view.visibleText(), /Investigator conclusions and follow-up actions reviewed/);
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  const requestCount = view.calls.length;
  for (const area of ['Equipment details', 'Timeline', 'Evidence', 'Troubleshooting', 'Overview', 'Document comparison', conclusionArea, 'Report']) view.go(area);
  assert.equal(view.checklist().items[0].checked, true);
  assert.equal(view.calls.length, requestCount);
  await comparisonEntry(view);
  assert.doesNotMatch(view.visibleText(), /Report category|Review inspection records/);
  view.go(conclusionArea);
  assert.match(view.visibleText(), /Conclusion 1 · Accepted for this investigation/);
  assert.doesNotMatch(view.visibleText(), /Reported readings|specification\.pdf/);
  prepareReview(view, 1, 'Rejected');
  view.action('Save conclusion review').onClick();
  view.go('Report');
  assert.match(view.visibleText(), /Report requires regeneration/);
  view.action('Generate investigation report').onClick();
  const obsolete = view.calls.at(-1);
  view.unmount();
  assert.ok(obsolete.options.signal.aborted);
  obsolete.resolve({ items: [hit] });
  await tick();
  const fresh = mount(t, { integrated: true });
  fresh.create();
  fresh.go(conclusionArea);
  assert.match(fresh.visibleText(), /No conclusion entries recorded.*No investigative actions recorded/s);
  assert.equal(fresh.calls.length, 0);
});

test('L39.1 unconfirmed evidence clears an in-progress acknowledgement before an exact recovery', async t => {
  const view = mount(t);
  await collect(view);
  view.go(conclusionArea);
  addConclusion(view, 'Confirmed observations', 'Source-backed investigator record.', fixture => {
    fixture.enter('Observation origin', 'Registered-source-supported');
    fixture.enter('Link manual.pdf', true);
  });
  prepareReview(view, 1, 'Accepted for this investigation');
  view.enter('I reviewed the entry', true);
  assert.equal(view.action('Save conclusion review').disabled, false);
  view.go('Evidence');
  view.action('Revalidate collected evidence').onClick();
  view.visibleText();
  view.calls.at(-1).reject(new view.ApiError(503));
  await tick();
  view.go(conclusionArea);
  assert.match(view.visibleText(), /revision 1 · page 2, block 3 · Unconfirmed/);
  assert.doesNotMatch(view.visibleText(), /Record P-204 vibration\./);
  assert.equal(view.action('Save conclusion review').disabled, true);
  view.go('Evidence');
  view.action('Revalidate collected evidence').onClick();
  view.visibleText();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  view.go(conclusionArea);
  assert.match(view.visibleText(), /Verified at last check/);
  assert.equal(view.action('Save conclusion review').disabled, true);
  view.enter('I reviewed the entry', true);
  view.action('Save conclusion review').onClick();
  assert.match(view.visibleText(), /Conclusion 1 · Accepted for this investigation/);
});

const aiConclusionAction = 'Analyze investigation with local AI';

function startConclusionSuggestion(view) {
  view.go(conclusionArea);
  view.action(aiConclusionAction, 1).onClick();
  return view.calls.at(-1);
}

function suggestionReply(request, suggestions) {
  const body = JSON.parse(request.options.body);
  return { version: 1, request_id: body.request_id, model: body.model, suggestions };
}

function conclusionCandidate(category, key, fields = {}) {
  return { key, category, text: 'Server-constructed candidate.', evidence: [], context: null, origin: null,
    uncertainty: 'tentative', clarification: null, priority: null, role: null, ...fields };
}

test('L39.2 explicit scoped suggestions support all categories and require separate confirmed adoption', async t => {
  const view = mount(t, { integrated: true });
  view.props.sources = [source, secondSource];
  view.props.model = model;
  await collect(view);
  view.enter('Select investigation template', 'centrifugal-pump@1');
  view.enter('Discharge pressure value', '987.123');
  await comparisonEntry(view);
  assert.ok(view.calls.every(call => !call.url.includes('/analyze')));
  view.go(conclusionArea);
  assert.match(view.visibleText(), new RegExp(model));
  assert.equal(view.action(aiConclusionAction, 1).disabled, true);
  view.enter('Include for AI · manual.pdf', true);
  assert.equal(view.controls('Include for AI · specification.pdf', true).length, 0);
  const request = startConclusionSuggestion(view);
  const body = JSON.parse(request.options.body);
  assert.match(request.url, /investigation\/conclusions\/analyze$/);
  assert.deepEqual(body.references, [reference]);
  assert.doesNotMatch(request.options.body, /987\.123|specification|Reported readings/);
  view.go('Timeline');
  request.resolve(suggestionReply(request, [
    conclusionCandidate('observation', 'S1', { origin: 'User-reported',
      context: { field: 'problem', label: 'Reported problem', text: body.context.problem } }),
    conclusionCandidate('finding', 'S2', { evidence: [hit] }),
    conclusionCandidate('hypothesis', 'S3', { clarification: 'Review context.' }),
    conclusionCandidate('missing_information', 'S5', { clarification: 'Request records.' }),
    conclusionCandidate('action', 'S6', { priority: 'High', role: 'Records reviewer', clarification: 'Request records.' }),
  ]));
  await tick();
  view.go(conclusionArea);
  assert.match(view.visibleText(), /Current analysis.*Observation candidate.*Possible finding.*Unresolved hypothesis.*Missing information.*Proposed investigative action/s);
  for (const [key, review] of [['S1', 'Accepted for investigation'], ['S3', 'Rejected'], ['S5', 'Needs clarification'], ['S6', 'Accepted for investigation']]) {
    view.enter(`AI suggestion review ${key}`, review);
  }
  assert.match(view.visibleText(), /No conclusion entries recorded.*No investigative actions recorded/s);
  view.action('Adapt suggestion S1').onClick();
  view.enter('Conclusion description', 'Investigator adapted report.');
  assert.match(view.visibleText(), /No conclusion entries recorded/);
  view.action('Confirm and create conclusion').onClick();
  assert.match(view.visibleText(), /Conclusion 1 · Unreviewed.*Adapted from AI assistance.*Investigator adapted report/s);
  view.action('Adapt suggestion S6').onClick();
  assert.equal(view.controls('Action status').length, 0);
  view.action('Confirm and create investigative action').onClick();
  assert.match(view.visibleText(), /Action 2 · Proposed.*Adapted from AI assistance.*Action review · Unreviewed/s);
  view.go('Report');
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.visibleText(), /Adapted from AI assistance/);
  assert.doesNotMatch(view.visibleText(), /Unreviewed AI suggestion|certified root cause|approved for operation/);
  assert.equal(view.calls.filter(call => call.url.includes('/analyze')).length, 1);
});

test('L39.2 rejects mismatched evidence and exposes provider errors, cancellation and obsolete scope', async t => {
  const view = mount(t);
  view.props.model = model;
  await collect(view);
  view.go(conclusionArea);
  view.enter('Include for AI · manual.pdf', true);
  let request = startConclusionSuggestion(view);
  request.resolve(suggestionReply(request, [conclusionCandidate('finding', 'S1', { evidence: [secondHit] })]));
  await tick();
  assert.match(view.visibleText(), /could not be verified/);
  for (const [status, code, message] of [[503, 'OLLAMA_UNAVAILABLE', /service is unavailable/], [504, 'MODEL_TIMEOUT', /timed out/]]) {
    request = startConclusionSuggestion(view);
    request.reject(new view.ApiError(status, code));
    await tick();
    assert.match(view.visibleText(), message);
  }
  request = startConclusionSuggestion(view);
  view.action('Cancel suggestion analysis').onClick();
  assert.ok(request.options.signal.aborted);
  request.resolve(suggestionReply(request, [conclusionCandidate('finding', 'S1', { evidence: [hit] })]));
  await tick();
  assert.match(view.visibleText(), /cancelled/);
  request = startConclusionSuggestion(view);
  view.props.model = 'ollama/replacement';
  view.visibleText();
  assert.ok(request.options.signal.aborted);
  request.resolve(suggestionReply(request, [conclusionCandidate('finding', 'S1', { evidence: [hit] })]));
  await tick();
  assert.match(view.visibleText(), /invalidated/);
  request = startConclusionSuggestion(view);
  view.unmount();
  assert.ok(request.options.signal.aborted);
  request.resolve(suggestionReply(request, [conclusionCandidate('finding', 'S1', { evidence: [hit] })]));
  await tick();
  const fresh = mount(t);
  fresh.create();
  fresh.go(conclusionArea);
  assert.doesNotMatch(fresh.visibleText(), /Current analysis|Adapt suggestion/);
  assert.equal(fresh.calls.length, 0);
});

test('L39.2 accepts a distinct-document contradiction and cancels an obsolete adoption draft on evidence loss', async t => {
  const view = mount(t);
  view.props.model = model;
  view.props.sources = [source, secondSource];
  await collect(view);
  view.go('Evidence');
  view.action('Search passages').onClick();
  view.calls.at(-1).resolve({ items: [secondHit] });
  await tick();
  view.action('Add passage').onClick();
  view.visibleText();
  view.calls.at(-1).resolve({ items: [hit, secondHit] });
  await tick();
  view.go(conclusionArea);
  view.enter('Include for AI · manual.pdf', true);
  view.enter('Include for AI · specification.pdf', true);
  const request = startConclusionSuggestion(view);
  request.resolve(suggestionReply(request, [conclusionCandidate('contradiction', 'S1', { evidence: [hit, secondHit] })]));
  await tick();
  assert.match(view.visibleText(), /Potential inconsistency.*manual\.pdf.*specification\.pdf/s);
  view.enter('AI suggestion review S1', 'Accepted for investigation');
  view.action('Adapt suggestion S1').onClick();
  assert.ok(view.action('Confirm and create conclusion'));
  view.props.sources = [source, { ...secondSource, revision: 5 }];
  view.visibleText();
  assert.equal(view.action('Confirm and create conclusion'), undefined);
  assert.doesNotMatch(view.visibleText(), /Potential inconsistency|Reported pressure limit/);
  assert.match(view.visibleText(), /No conclusion entries recorded/);
});

const historicalArea = 'Historical Investigations';
const archive = { ...source, label: 'historical-report.pdf' };
const archiveHit = { ...hit, citation: { ...hit.citation, label: archive.label, excerpt:
  'Equipment ID: P-204\nEquipment type: Centrifugal pump\nReported symptoms: Vibration during startup\nFollow-up actions: Request existing meter log\nAction status: Proposed' } };
const sourceIdentity = item => `${item.source_id}:${item.revision}:${item.digest}`;

function designateHistory(view, item = archive) {
  view.go(historicalArea);
  view.enter('Registered revision to designate', sourceIdentity(item));
  view.action('Designate as historical report').onClick();
}

async function findHistory(view, found = archiveHit) {
  view.enter('Historical search terms', 'P-204');
  view.action('Search historical report').onClick();
  const request = view.calls.at(-1);
  assert.deepEqual(JSON.parse(request.options.body), {
    query: 'P-204', source: { source_id: found.reference.source_id, revision: found.reference.revision, digest: found.reference.digest },
  });
  request.resolve({ items: [found] });
  await tick();
}

async function linkHistory(view, found = archiveHit) {
  view.action('Link as historical reference').onClick();
  assert.equal(view.action('Verify and add historical reference').disabled, true);
  view.enter('Relevance dimension', 'Shared reported symptoms');
  view.enter('Historical relevance rationale', 'Both documents report startup vibration. Investigate whether conditions differ.');
  const before = view.calls.length;
  view.action('Verify and add historical reference').onClick();
  assert.equal(view.calls.length, before + 1);
  const check = view.calls.at(-1);
  assert.match(check.url, /investigation\/evidence$/);
  assert.deepEqual(JSON.parse(check.options.body), { references: [found.reference] });
  check.resolve({ items: [found] });
  await tick();
}

test('L40.1 discovers only explicitly designated exact revisions and profiles documented lines conservatively', async t => {
  const view = mount(t);
  view.props.sources = [archive, archive, secondSource];
  view.create();
  view.enter('Equipment identifier', 'P-204');
  view.enter('Observed symptoms', 'Centrifugal pump vibration');
  view.go(historicalArea);
  assert.match(view.visibleText(), /registered documents start unclassified/i);
  assert.match(view.visibleText(), /No historical reports have been designated/);
  assert.equal(view.action('Search historical report'), undefined);
  assert.equal(view.action('Designate as historical report').disabled, true);
  view.enter('Registered revision to designate', 'unregistered:7:private');
  view.action('Designate as historical report').onClick();
  assert.equal(view.action('Search historical report'), undefined);
  designateHistory(view);
  assert.match(view.visibleText(), /Historical report · historical-report\.pdf.*Revision 1/s);
  assert.doesNotMatch(view.visibleText(), /Historical report · specification\.pdf/);
  assert.equal(view.calls.length, 0);
  view.action('Use reported equipment ID').onClick();
  assert.equal(view.controls('Historical search terms')[0].props.value, 'P-204');
  await findHistory(view);
  assert.match(view.visibleText(), /Equipment type: Centrifugal pump.*Not documented in matching passages.*Action status: Proposed/s);
  assert.match(view.visibleText(), /page 2, block 3/);
  assert.match(view.visibleText(), new RegExp(reference.excerpt_digest));
  assert.doesNotMatch(view.visibleText(), /Action status: Completed|confirmed root cause/);
  view.action('Use reported symptoms').onClick();
  view.action('Search historical report').onClick();
  assert.equal(JSON.parse(view.calls.at(-1).options.body).query, 'Centrifugal pump vibration');
  view.calls.at(-1).resolve({ items: [] });
  await tick();
  assert.match(view.visibleText(), /No matching passages/);
  assert.equal(view.calls.length, 2);
});

test('L40.1 independently verifies links without seeding current evidence or changing a generated report', async t => {
  const view = mount(t, { integrated: true });
  view.props.sources = [source, secondSource];
  await collect(view);
  view.go('Report');
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  view.checklist().items[0].onChange({ currentTarget: { checked: true } });
  designateHistory(view, source);
  await findHistory(view, hit);
  assert.match(view.visibleText(), /No historical passages have been linked/);
  await linkHistory(view, hit);
  assert.match(view.visibleText(), /Verified at last historical check.*Shared reported symptoms.*Both documents report.*Relevance review · Unreviewed/s);
  assert.equal(view.action('Link as historical reference').disabled, true);
  view.action('Mark relevance reviewed').onClick();
  view.go('Overview');
  assert.match(view.visibleText(), /1 collected · 1 verified at last check/);
  view.go('Report');
  assert.equal(view.checklist().items[0].checked, true);
  assert.doesNotMatch(view.visibleText(), /Historical references|Both documents report startup/);
  const calls = view.calls.length;
  view.go('Document comparison');
  assert.match(view.visibleText(), /Open Cross-Document Comparison/);
  view.go(historicalArea);
  assert.match(view.visibleText(), /Relevance review · Reviewed/);
  assert.equal(view.calls.length, calls);

  view.action('Revalidate historical references').onClick();
  view.calls.at(-1).resolve({ items: [{ ...hit, citation: { ...hit.citation, document_locator: { format: 'pdf', page: 99 } } }] });
  await tick();
  assert.match(view.visibleText(), /Historical verification failed.*Unconfirmed.*Excerpt withheld/s);
  assert.doesNotMatch(view.visibleText(), /Record P-204 vibration|page 99/);
  assert.equal(view.action('Mark relevance reviewed').disabled, true);
  view.go('Overview');
  assert.match(view.visibleText(), /1 collected · 1 verified at last check/);
  view.go(historicalArea);
  view.action('Revalidate historical references').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.match(view.visibleText(), /Verified at last historical check.*Relevance review · Unreviewed/s);
  view.action('Remove historical reference').onClick();
  assert.match(view.visibleText(), /No historical passages have been linked/);
});

test('L40.1 never substitutes a replacement and suppresses obsolete scopes, cancellation and unmount', async t => {
  const view = mount(t);
  view.props.sources = [archive];
  view.create();
  designateHistory(view);
  await findHistory(view);
  await linkHistory(view);
  view.action('Mark relevance reviewed').onClick();
  view.action('Revalidate historical references').onClick();
  const obsolete = view.calls.at(-1);
  const replacement = { ...archive, revision: 2, digest: 'e'.repeat(64) };
  view.props.sources = [replacement];
  view.visibleText();
  assert.ok(obsolete.options.signal.aborted);
  obsolete.resolve({ items: [archiveHit] });
  await tick();
  assert.match(view.visibleText(), /historical-report\.pdf · Stale or unavailable.*Revision 1.*Excerpt withheld.*Relevance review · Unreviewed/s);
  assert.doesNotMatch(view.visibleText(), /Vibration during startup/);
  assert.equal(view.action('Search historical report').disabled, true);
  designateHistory(view, replacement);
  const next = { ...archiveHit, reference: { ...archiveHit.reference, revision: 2, digest: replacement.digest },
    citation: { ...archiveHit.citation, revision: 2, digest: replacement.digest, excerpt: 'Reported symptoms: Different context.' } };
  await findHistory(view, next);
  assert.match(view.visibleText(), /Revision 2.*Different context.*Stale or unavailable/s);
  view.action('Search historical report').onClick();
  const cancelled = view.calls.at(-1);
  view.action('Cancel historical request').onClick();
  assert.ok(cancelled.options.signal.aborted);
  cancelled.resolve({ items: [next] });
  await tick();
  assert.match(view.visibleText(), /cancelled/);
  assert.doesNotMatch(view.visibleText(), /Different context/);
  view.action('Search historical report').onClick();
  const departed = view.calls.at(-1);
  view.unmount();
  assert.ok(departed.options.signal.aborted);
  departed.resolve({ items: [next] });
  await tick();
  const fresh = mount(t);
  fresh.create();
  fresh.go(historicalArea);
  assert.match(fresh.visibleText(), /No historical reports have been designated.*No historical passages have been linked/s);
  assert.equal(fresh.calls.length, 0);
});

test('L40.1 search rejects foreign or mismatched responses and does not expose authorization errors', async t => {
  const view = mount(t);
  view.props.sources = [archive, secondSource];
  view.create();
  designateHistory(view);
  view.enter('Historical search terms', 'record');
  view.action('Search historical report').onClick();
  view.calls.at(-1).resolve({ items: [secondHit] });
  await tick();
  assert.match(view.visibleText(), /search could not be confirmed/);
  assert.doesNotMatch(view.visibleText(), /Rated pressure|Inspect historical passage/);
  view.action('Search historical report').onClick();
  view.calls.at(-1).reject(new view.ApiError(403));
  await tick();
  assert.match(view.visibleText(), /search could not be confirmed/);
  assert.doesNotMatch(view.visibleText(), /private detail|Link as historical reference/);
  view.action('Search historical report').onClick();
  view.calls.at(-1).reject(new view.ApiError(409));
  await tick();
  assert.match(view.visibleText(), /exact report revision is unavailable/);
  assert.doesNotMatch(view.visibleText(), /No matching passages/);
});

test('L40.1 source removal invalidates only related links and withholds results from a pending association', async t => {
  const view = mount(t);
  view.props.sources = [archive, secondSource];
  view.create();
  designateHistory(view, archive);
  await findHistory(view);
  await linkHistory(view);
  view.action('Mark relevance reviewed').onClick();
  designateHistory(view, secondSource);
  await findHistory(view, secondHit);
  await linkHistory(view, secondHit);
  view.action('Mark relevance reviewed').onClick();

  view.props.sources = [secondSource];
  view.visibleText();
  assert.match(view.visibleText(), /historical-report\.pdf · Stale or unavailable.*Relevance review · Unreviewed.*specification\.pdf · Verified at last historical check.*Relevance review · Reviewed/s);
  view.action('Remove historical reference', 1).onClick();
  await findHistory(view, secondHit);
  view.action('Link as historical reference').onClick();
  view.enter('Historical relevance rationale', 'Explicit historical relevance.');
  view.action('Verify and add historical reference').onClick();
  const obsolete = view.calls.at(-1);
  view.props.sources = [];
  view.visibleText();
  assert.ok(obsolete.options.signal.aborted);
  obsolete.resolve({ items: [secondHit] });
  await tick();
  assert.doesNotMatch(view.visibleText(), /Explicit historical relevance|Reported pressure limit/);
  assert.equal(view.action('Remove historical reference', 1), undefined);
});

const crossAction = 'Analyze current investigation against historical references';

async function prepareHistoricalComparison(view) {
  view.props.sources = [source, secondSource];
  view.props.model = model;
  await collect(view);
  designateHistory(view, secondSource);
  await findHistory(view, secondHit);
  assert.equal(view.action(crossAction).disabled, true);
  assert.equal(view.controls('Include historical', true).length, 0);
  await linkHistory(view, secondHit);
  view.enter('Include current · manual.pdf', true);
  view.enter('Include historical · specification.pdf', true);
  assert.equal(view.action(crossAction).disabled, false);
}

function crossCandidate(category, key = 'S1', edits = {}) {
  return { key, category, summary: 'Server-generated comparison wording.', context: 'Review equipment and reported conditions.',
    limitation: 'Applicability remains unestablished.', current: [hit], historical: [secondHit], ...edits };
}

function crossResult(request, items, edits = {}) {
  const body = JSON.parse(request.options.body);
  return { version: 1, request_id: body.request_id, model: body.model, suggestions: items, ...edits };
}

function acknowledgeCross(view, key = 'S1', review = 'Accepted for investigation') {
  view.enter(`I reviewed both evidence roles for suggestion ${key}`, true);
  view.enter(`Historical suggestion review ${key}`, review);
}

test('L40.2 only explicit inference compares verified selections and retains roles across navigation', async t => {
  const view = mount(t, { integrated: true });
  await prepareHistoricalComparison(view);
  view.enter('Select investigation template', 'centrifugal-pump@1');
  view.enter('Discharge pressure value', '987.123');
  view.go('Overview');
  view.go(historicalArea);
  assert.match(view.visibleText(), /Current investigation · Pump investigation.*Current evidence · 1 verified of 1 selected.*Historical references · 1 verified of 1 selected/s);
  assert.match(view.visibleText(), /specification\.pdf · revision 4/);
  assert.ok(view.calls.every(call => !call.url.includes('/analyze')));
  view.action(crossAction).onClick();
  const request = view.calls.at(-1), body = JSON.parse(request.options.body);
  assert.match(request.url, /investigation\/historical-comparison\/analyze$/);
  assert.deepEqual(body.current.references, [reference]);
  assert.deepEqual(body.historical.references, [secondRef]);
  assert.deepEqual(body.historical.locations[0].document_locator, secondHit.citation.document_locator);
  assert.doesNotMatch(request.options.body, /987\.123|Both documents report|Record P-204 vibration/);
  view.go('Timeline');
  request.resolve(crossResult(request, [
    crossCandidate('similarity'), crossCandidate('difference', 'S2'), crossCandidate('recurring_pattern', 'S3'),
    crossCandidate('contradiction', 'S4'), crossCandidate('historical_approach', 'S5'), crossCandidate('missing_context', 'S6'),
  ]));
  await tick();
  view.go(historicalArea);
  assert.match(view.visibleText(), /Documented similarity.*Current evidence.*manual\.pdf.*Historical reference evidence.*specification\.pdf.*Potential recurring pattern.*Potential contradiction.*Historical investigative approach.*Missing comparison context/s);
  assert.equal(view.controls('Historical suggestion review S1')[0].props.disabled, true);
  view.enter('Historical suggestion review S1', 'Accepted for investigation');
  assert.equal(view.action('Adapt as conclusion S1').disabled, true);
  acknowledgeCross(view);
  acknowledgeCross(view, 'S2', 'Rejected');
  acknowledgeCross(view, 'S3', 'Needs clarification');
  view.go('Evidence');
  assert.doesNotMatch(view.visibleText(), /Reported pressure limit/);
  view.go(historicalArea);
  assert.match(view.visibleText(), /Documented similarity · Accepted for investigation.*Documented difference · Rejected.*Potential recurring pattern · Needs clarification/s);
  assert.equal(view.calls.filter(call => call.url.endsWith('/analyze')).length, 1);
});

test('L40.2 adoption requires investigator wording and new unreviewed records with attribution only in the report', async t => {
  const view = mount(t);
  await prepareHistoricalComparison(view);
  view.action(crossAction).onClick();
  const request = view.calls.at(-1);
  request.resolve(crossResult(request, [crossCandidate('similarity'), crossCandidate('historical_approach', 'S2')]));
  await tick();
  acknowledgeCross(view);
  acknowledgeCross(view, 'S2');
  view.go('Report');
  view.action('Generate investigation report').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.doesNotMatch(view.visibleText(), /Server-generated comparison wording|Historical attribution|specification\.pdf/);
  view.go(historicalArea);
  view.action('Adapt as conclusion S1').onClick();
  assert.equal(view.action('Confirm and create conclusion').disabled, true);
  assert.equal(view.controls('Conclusion description')[0].props.value, '');
  assert.equal(view.controls('Link manual.pdf', true)[0].props.checked, true);
  assert.equal(view.controls('Link specification.pdf', true).length, 0);
  view.enter('Conclusion description', 'Investigator-authored comparison.');
  view.enter('Link manual.pdf', false);
  assert.equal(view.action('Confirm and create conclusion').disabled, true);
  view.enter('Link manual.pdf', true);
  view.action('Confirm and create conclusion').onClick();
  assert.match(view.visibleText(), /Conclusion 1 · Unreviewed.*Historical attribution.*specification\.pdf.*Investigator-authored comparison/s);
  view.go(historicalArea);
  assert.match(view.visibleText(), /Documented similarity · Accepted for investigation/);
  view.action('Adapt as investigative action S2').onClick();
  assert.equal(view.action('Confirm and create investigative action').disabled, true);
  assert.equal(view.controls('Action status').length, 0);
  view.enter('Action description', 'Request the existing inspection record.');
  view.enter('Rationale', 'Identify applicability before investigating further.');
  view.enter('Responsible role', 'Records reviewer');
  view.action('Confirm and create investigative action').onClick();
  assert.match(view.visibleText(), /Action 2 · Proposed.*Historical attribution.*Action review · Unreviewed/s);
  view.go('Report');
  assert.match(view.visibleText(), /Report requires regeneration/);
  view.action('Generate investigation report').onClick();
  const generated = view.calls.at(-1);
  assert.deepEqual(JSON.parse(generated.options.body).references, [reference]);
  generated.resolve({ items: [hit] });
  await tick();
  assert.match(view.visibleText(), /Historical attribution.*specification\.pdf/s);
  assert.doesNotMatch(view.visibleText(), /Reported pressure limit|Server-generated comparison wording/);
});

test('L40.2 rejects wrong request, model and role and invalidates analysis on rationale, review, model and scope changes', async t => {
  const view = mount(t);
  await prepareHistoricalComparison(view);
  for (const [items, mismatch] of [
    [[crossCandidate('difference')], { request_id: '0'.repeat(32) }],
    [[crossCandidate('difference')], { model: 'ollama/other' }],
    [[crossCandidate('difference', 'S1', { current: [secondHit], historical: [hit] })], {}],
  ]) {
    view.action(crossAction).onClick();
    const request = view.calls.at(-1);
    request.resolve(crossResult(request, items, mismatch));
    await tick();
    assert.match(view.visibleText(), /comparison could not be verified/);
    assert.doesNotMatch(view.visibleText(), /Adapt as conclusion/);
  }
  view.action(crossAction).onClick();
  let request = view.calls.at(-1);
  request.resolve(crossResult(request, [crossCandidate('insufficient_evidence')]));
  await tick();
  assert.match(view.visibleText(), /Insufficient evidence · Unreviewed AI suggestion/);
  view.action('Mark relevance reviewed').onClick();
  assert.doesNotMatch(view.visibleText(), /Adapt as conclusion/);
  view.action(crossAction).onClick();
  request = view.calls.at(-1);
  view.action('Edit historical rationale').onClick();
  view.enter('Revised historical rationale', 'Changed investigator relevance.');
  view.action('Save historical rationale').onClick();
  view.visibleText();
  assert.ok(request.options.signal.aborted);
  request.resolve(crossResult(request, [crossCandidate('difference')]));
  await tick();
  assert.match(view.visibleText(), /comparison was invalidated/);
  view.action(crossAction).onClick();
  request = view.calls.at(-1);
  view.props.model = 'ollama/other';
  view.visibleText();
  assert.ok(request.options.signal.aborted);
  view.action(crossAction).onClick();
  request = view.calls.at(-1);
  view.unmount();
  assert.ok(request.options.signal.aborted);
  request.resolve(crossResult(request, [crossCandidate('difference')]));
  await tick();
  const fresh = mount(t);
  fresh.create();
  fresh.go(historicalArea);
  assert.equal(fresh.action(crossAction).disabled, true);
  assert.doesNotMatch(fresh.visibleText(), /Adapt as conclusion/);
  assert.equal(fresh.calls.length, 0);
});

test('L40.2 server-reported evidence changes revoke both proofs without restoring old reviews on recovery', async t => {
  const view = mount(t);
  await prepareHistoricalComparison(view);
  view.action(crossAction).onClick();
  const obsolete = view.calls.at(-1);
  obsolete.reject(new view.ApiError(409, 'HISTORICAL_EVIDENCE_CHANGED'));
  await tick();
  assert.match(view.visibleText(), /Revalidate both evidence roles/);
  assert.match(view.visibleText(), /specification\.pdf · Unconfirmed/);
  assert.doesNotMatch(view.visibleText(), /Reported pressure limit/);
  assert.equal(view.action(crossAction).disabled, true);
  view.go('Evidence');
  assert.match(view.visibleText(), /unconfirmed/);
  view.action('Revalidate collected evidence').onClick();
  view.visibleText();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  view.go(historicalArea);
  view.action('Revalidate historical references').onClick();
  view.calls.at(-1).resolve({ items: [secondHit] });
  await tick();
  assert.equal(view.action(crossAction).disabled, false);
  assert.doesNotMatch(view.visibleText(), /Adapt as conclusion/);
});

test('L40.2 current evidence removal and explicit cancellation stop pending comparisons', async t => {
  const view = mount(t);
  await prepareHistoricalComparison(view);
  view.action(crossAction).onClick();
  const cancelled = view.calls.at(-1);
  view.action('Cancel historical comparison').onClick();
  assert.ok(cancelled.options.signal.aborted);
  cancelled.resolve(crossResult(cancelled, [crossCandidate('difference')]));
  await tick();
  assert.match(view.visibleText(), /comparison cancelled/);
  assert.doesNotMatch(view.visibleText(), /Adapt as conclusion/);
  view.action(crossAction).onClick();
  const removed = view.calls.at(-1);
  view.go('Evidence');
  view.action('Remove passage').onClick();
  view.visibleText();
  assert.ok(removed.options.signal.aborted);
  removed.resolve(crossResult(removed, [crossCandidate('difference')]));
  await tick();
  view.go(historicalArea);
  assert.equal(view.action(crossAction).disabled, true);
  assert.match(view.visibleText(), /Historical references · 1 verified of 1 selected/);
  assert.doesNotMatch(view.visibleText(), /Adapt as conclusion/);
});

test('L40.2 a pending report cannot restore proof withdrawn by a comparison conflict', async t => {
  const view = mount(t);
  await prepareHistoricalComparison(view);
  view.action(crossAction).onClick();
  const comparison = view.calls.at(-1);
  view.go('Report');
  view.action('Generate investigation report').onClick();
  const report = view.calls.at(-1);
  comparison.reject(new view.ApiError(409, 'HISTORICAL_EVIDENCE_CHANGED'));
  await tick();
  assert.ok(report.options.signal.aborted);
  report.resolve({ items: [hit] });
  await tick();
  view.go('Evidence');
  assert.match(view.visibleText(), /unconfirmed/);
  view.go(historicalArea);
  assert.equal(view.action(crossAction).disabled, true);
});

const savedId = 'f'.repeat(32);
function persistedInvestigation(overrides = {}) {
  return {
    id: savedId, owner_id: 'synthetic-owner', version: 1, schema_version: 1, lifecycle: 'draft',
    created_at: '2026-12-10T10:00:00.000000+00:00', updated_at: '2026-12-10T10:00:00.000000+00:00',
    content: { title: 'Persisted pump', problem: 'Reported vibration', area: null,
      template: { id: 'centrifugal-pump', version: 1 } },
    ...overrides,
  };
}

test('L41.1 creation explicitly adopts the confirmed server record and saves with its expected version', async t => {
  const view = mount(t);
  const saved = [];
  view.props.session = { onPersisted: item => saved.push(item), onDirty() {} };
  view.go('Equipment details');
  view.enter('Investigation title', 'Persisted pump');
  view.enter('Reported problem', 'Reported vibration');
  view.enter('Select investigation template', 'centrifugal-pump@1');
  assert.equal(view.calls.length, 0);
  view.action('Create saved investigation').onClick();
  assert.match(view.text(), /Creating investigation/);
  assert.doesNotMatch(view.text(), /Saved to SQLite/);
  assert.deepEqual(JSON.parse(view.calls[0].options.body), {
    title: 'Persisted pump', problem: 'Reported vibration', template: { id: 'centrifugal-pump', version: 1 },
  });
  view.calls[0].resolve(persistedInvestigation());
  await tick();
  assert.equal(saved[0].id, savedId);
  assert.match(view.text(), /draft · Version 1.*Saved to SQLite/s);
  view.go('Equipment details');
  view.enter('Investigator notes', 'Follow up on the reported vibration');
  view.go('Timeline');
  view.go('Equipment details');
  assert.equal(view.calls.filter(call => !call.url.includes('/evidence')).length, 1);
  view.action('Save investigation changes').onClick();
  const save = view.calls.at(-1);
  assert.match(save.url, new RegExp(savedId + '$'));
  assert.equal(JSON.parse(save.options.body).expected_version, 1);
  assert.match(view.text(), /Version 1.*Saving investigation/s);
  save.resolve(persistedInvestigation({ version: 2,
    content: { ...persistedInvestigation().content, notes: 'Follow up on the reported vibration' } }));
  await tick();
  assert.match(view.text(), /Version 2.*Saved to SQLite/s);
});

test('L41.1 a stale save preserves local edits and reload requires explicit reconciliation', async t => {
  const view = mount(t);
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  const previousWindow = global.window;
  global.window = { confirm: () => false };
  t.after(() => { global.window = previousWindow; });
  assert.match(view.text(), /Loaded from SQLite/);
  assert.equal(view.controls('Investigation title')[0].props.value, 'Persisted pump');
  assert.match(view.text(), /Centrifugal Pump Investigation/);
  view.enter('Reported problem', 'Unsaved local description');
  view.action('Save investigation changes').onClick();
  view.calls.at(-1).reject(new view.ApiError(409, 'INVESTIGATION_VERSION_CONFLICT'));
  await tick();
  assert.match(view.text(), /Conflict.*Changes are unsaved/);
  assert.equal(view.controls('Reported problem')[0].props.value, 'Unsaved local description');
  assert.equal(view.action('Save investigation changes').disabled, true);
  view.action('Reload server version').onClick();
  assert.equal(view.calls.filter(call => !call.url.includes('/evidence')).length, 1);
  global.window.confirm = () => true;
  view.action('Reload server version').onClick();
  const reload = view.calls.at(-1);
  assert.equal(reload.options.method, 'GET');
  reload.resolve(persistedInvestigation({ version: 3, lifecycle: 'archived',
    content: { ...persistedInvestigation().content, problem: 'Authoritative server description' } }));
  await tick();
  assert.match(view.text(), /archived · Version 3.*Archived record · Read-only/s);
  assert.equal(view.controls('Reported problem')[0].props.value, 'Authoritative server description');
  assert.equal(view.action('Save investigation changes'), undefined);
  view.action('Restore investigation').onClick();
  const restore = view.calls.at(-1);
  assert.deepEqual(JSON.parse(restore.options.body), { expected_version: 3, operation: 'restore' });
  restore.resolve(persistedInvestigation({ version: 4, lifecycle: 'active',
    content: { ...persistedInvestigation().content, problem: 'Authoritative server description' } }));
  await tick();
  assert.match(view.text(), /active · Version 4/);
});

test('L41.1 unavailable persistence never creates a transient record and late replies are ignored on teardown', async t => {
  const view = mount(t);
  let adopted = 0;
  view.props.session = { onPersisted: () => { adopted++; }, onDirty() {} };
  view.enter('Investigation title', 'Unsaved draft');
  view.enter('Reported problem', 'Reported vibration');
  view.action('Create saved investigation').onClick();
  view.calls.at(-1).reject(new view.ApiError(422, 'INVESTIGATION_INVALID'));
  await tick();
  assert.match(view.text(), /Investigation content was rejected/);
  assert.equal(view.controls('Investigation title')[0].props.value, 'Unsaved draft');
  assert.doesNotMatch(view.text(), /Saved to SQLite|Investigation started/);
  view.action('Create saved investigation').onClick();
  const pending = view.calls.at(-1);
  view.unmount();
  assert.ok(pending.options.signal.aborted);
  pending.resolve(persistedInvestigation());
  await tick();
  assert.equal(adopted, 0);
  const replacement = mount(t);
  replacement.props.session = { onPersisted() {}, onDirty() {} };
  assert.equal(replacement.controls('Investigation title')[0].props.value, '');
  assert.equal(replacement.calls.length, 0);
});

test('L41.1 reload and conversation remount retrieve an opaque saved ID without creating a duplicate', async t => {
  const previousWindow = global.window;
  const baseUrl = 'http://127.0.0.1:8000/';
  global.window = {
    location: { href: baseUrl + '?investigation=' + savedId },
    history: { state: {}, replaceState(_state, _title, url) { global.window.location.href = url.href; } },
    addEventListener() {}, removeEventListener() {}, confirm: () => true,
  };
  t.after(() => { global.window = previousWindow; });
  const first = mount(t, { savedLibrary: true });
  first.savedSession();
  assert.equal(first.calls.length, 1);
  assert.match(first.calls[0].url, new RegExp('/local-investigations/' + savedId + '$'));
  assert.equal(first.calls[0].options.method, undefined);
  first.calls[0].resolve(persistedInvestigation());
  await tick();
  assert.equal(first.savedSession().session.initial.id, savedId);
  first.action('List saved investigations').onClick();
  assert.match(first.calls.at(-1).url, /limit=20&offset=0/);
  first.calls.at(-1).resolve({ items: [{ id: savedId, title: 'Persisted pump', lifecycle: 'draft', version: 1 }], next_offset: null });
  await tick();
  assert.equal(first.action('Persisted pump').disabled, true);
  first.unmount();
  const next = mount(t, { savedLibrary: true });
  next.savedSession();
  assert.equal(next.calls.length, 1);
  assert.equal(next.calls[0].url, first.calls[0].url);
  next.calls[0].resolve(persistedInvestigation({ version: 2 }));
  await tick();
  assert.equal(next.savedSession().session.initial.version, 2);
  assert.ok([...first.calls, ...next.calls].every(call => call.options.method === undefined));
});

function savedAssociation(item, role, id = 'a'.repeat(32), changes = {}) {
  const { passage_id, line, line_end, start, end, document_locator } = item.citation;
  return { id, version: 1, role, reference: item.reference, label: item.citation.label,
    location: { passage_id, line, line_end, start, end, document_locator }, rationale: role === 'historical' ? 'Compare reports.' : null,
    verification: 'verified', proof: item, review: 'unreviewed', reviewed_by: null, reviewed_at: null, ...changes };
}

async function loadSavedEvidence(view, items = [], version = 1) {
  view.visibleText();
  const request = view.calls.at(-1);
  assert.match(request.url, new RegExp('/evidence\\?expected_version=' + version + '$'));
  request.resolve({ version, items });
  await tick();
}

function citationHandoff(controller) {
  const { excerpt, ...identity } = hit.citation;
  return { owner: 'synthetic-owner', sessionId: 'chat', turnId: 'turn', attempt: 1, messageId: 'reply',
    signal: controller.signal, citation: { ...identity, start: 5, end: 27, line_end: 1 } };
}

test('citation destination requires explicit choice and preserves the existing dirty switch guard', async t => {
  const previousWindow = global.window;
  let allowSwitch = false;
  global.window = {
    location: { href: 'http://127.0.0.1:8000/?investigation=' + savedId }, history: { replaceState() {} },
    addEventListener() {}, removeEventListener() {}, confirm: () => allowSwitch,
  };
  t.after(() => { global.window = previousWindow; });
  const view = mount(t, { savedLibrary: true });
  const controller = new AbortController();
  view.props.citationHandoff = citationHandoff(controller);
  view.savedSession();
  view.calls[0].resolve(persistedInvestigation());
  await tick();
  assert.equal(view.savedSession().session.citationSearch, undefined);
  view.savedSession().session.onDirty(true);
  view.action('Choose an investigation for cited passage').onClick();
  view.calls.at(-1).resolve({ items: [{ id: savedId, title: 'Persisted pump', lifecycle: 'draft', version: 1 }],
    next_offset: null });
  await tick();
  view.action('Find cited passage in Persisted pump').onClick();
  assert.equal(view.calls.length, 2);
  assert.equal(view.savedSession().session.citationSearch, undefined);
  allowSwitch = true;
  view.action('Find cited passage in Persisted pump').onClick();
  view.calls.at(-1).resolve(persistedInvestigation());
  await tick();
  const destination = view.savedSession().session;
  assert.equal(destination.initialArea, 'evidence');
  assert.equal(destination.citationSearch, view.props.citationHandoff);
  assert.equal(destination.citationSearchAvailable, true);
  assert.ok(view.calls.every(call => !call.options.method));
  controller.abort();
  assert.equal(view.savedSession().session.citationSearchAvailable, false);
});

test('exact citation search uses the canonical hit and only Add passage attaches it', async t => {
  const view = mount(t);
  const controller = new AbortController();
  const cue = citationHandoff(controller);
  const initial = persistedInvestigation();
  const exact = { ...hit, citation: { ...hit.citation, start: 5, end: 27, line_end: 1 } };
  view.props.session = { initial, initialArea: 'evidence', citationSearch: cue, citationSearchAvailable: true,
    onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.enter('Search terms', 'vibration');
  view.action('Search passages').onClick();
  let request = view.calls.at(-1);
  assert.match(request.url, /\/investigation\/search$/);
  const { source_id, revision, digest } = source;
  assert.deepEqual(JSON.parse(request.options.body), { query: 'vibration', source: { source_id, revision, digest } });
  request.resolve({ items: [
    { ...exact, reference: { ...reference, revision: 2 } },
    { ...exact, reference: { ...reference, source_id: 'f'.repeat(32) } },
    { ...exact, reference: { ...reference, digest: 'f'.repeat(64) } },
    { ...exact, reference: { ...reference, passage: 1 } },
    { ...exact, citation: { ...exact.citation, start: 6 } },
    { ...exact, citation: { ...exact.citation, document_locator: { format: 'pdf', page: 3, block: 3 } } },
  ] });
  await tick();
  assert.match(view.visibleText(), /exact cited passage was not found/);
  assert.equal(view.action('Add passage'), undefined);
  assert.equal(view.calls.filter(call => call.url.endsWith('/evidence') && call.options.method === 'POST').length, 0);
  view.action('Search passages').onClick();
  request = view.calls.at(-1);
  request.resolve({ items: [exact] });
  await tick();
  view.action('Add passage').onClick();
  assert.deepEqual(JSON.parse(view.calls.at(-1).options.body), {
    expected_version: 1, role: 'current', reference, location: {
      passage_id: exact.citation.passage_id, line: 1, line_end: 1, start: 5, end: 27,
      document_locator: exact.citation.document_locator,
    },
  });
  view.calls.at(-1).resolve({ version: 2 });
  await tick();
  controller.abort();
  assert.equal(view.action('Search passages').disabled, true);
  assert.equal(view.action('Add passage'), undefined);
  view.action('Use ordinary evidence search').onClick();
  assert.equal(view.controls('Source scope')[0].props.value, '');
});

test('a revoked citation cue cannot publish a late search result', async t => {
  const view = mount(t);
  const controller = new AbortController();
  view.props.session = { initial: persistedInvestigation(), initialArea: 'evidence',
    citationSearch: citationHandoff(controller), citationSearchAvailable: true, onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.enter('Search terms', 'vibration');
  view.action('Search passages').onClick();
  const request = view.calls.at(-1);
  controller.abort();
  view.props.session.citationSearchAvailable = false;
  request.resolve({ items: [{ ...hit, citation: { ...hit.citation, start: 5, end: 27, line_end: 1 } }] });
  await tick();
  assert.equal(view.action('Add passage'), undefined);
  assert.match(view.visibleText(), /unavailable for exact search/);
});

test('L41.2 durable current collection sends exact association commands and uses authoritative versions', async t => {
  const view = mount(t);
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.go('Evidence');
  view.enter('Search terms', 'vibration');
  view.action('Search passages').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  view.action('Add passage').onClick();
  const attach = view.calls.at(-1);
  assert.match(attach.url, /local-investigations\/.+\/evidence$/);
  assert.deepEqual(JSON.parse(attach.options.body), { expected_version: 1, role: 'current', reference,
    location: { passage_id: hit.citation.passage_id, line: hit.citation.line, document_locator: hit.citation.document_locator } });
  assert.match(view.visibleText(), /No saved associations in this role/);
  attach.resolve({ version: 2 });
  await tick();
  const row = savedAssociation(hit, 'current');
  await loadSavedEvidence(view, [row], 2);
  assert.match(view.visibleText(), /Saved current evidence.*Verified at last check/s);
  view.action('Revalidate saved passage').onClick();
  const check = view.calls.at(-1);
  assert.deepEqual(JSON.parse(check.options.body), { expected_version: 2, expected_association_version: 1, operation: 'revalidate' });
  check.resolve({ version: 3 });
  await tick();
  await loadSavedEvidence(view, [{ ...row, version: 2, proof: null, verification: 'stale' }], 3);
  assert.match(view.visibleText(), /Stale or unavailable.*Excerpt withheld/s);
  view.action('Remove saved association').onClick();
  assert.deepEqual(JSON.parse(view.calls.at(-1).options.body),
    { expected_version: 3, expected_association_version: 2, operation: 'remove' });
});

test('L41.2 durable historical comparison submits association IDs and model edits invalidate in-flight results', async t => {
  const view = mount(t);
  view.props.model = model;
  view.props.sources = [source, secondSource];
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  const historical = savedAssociation(secondHit, 'historical', 'b'.repeat(32));
  const current = savedAssociation(hit, 'current');
  await loadSavedEvidence(view, [current, historical]);
  view.go(historicalArea);
  view.enter('Include saved current · manual.pdf', true);
  view.enter('Include saved historical · specification.pdf', true);
  view.action('Analyze saved investigation').onClick();
  const request = view.calls.at(-1), body = JSON.parse(request.options.body);
  assert.match(request.url, /historical-analysis$/);
  assert.deepEqual(body.current, [{ id: current.id, version: 1 }]);
  assert.deepEqual(body.historical, [{ id: historical.id, version: 1 }]);
  assert.doesNotMatch(request.options.body, /source_id|excerpt_digest|locator/);
  view.props.model = 'ollama/changed';
  view.visibleText();
  assert.ok(request.options.signal.aborted);
  request.resolve({ version: 1, request_id: body.request_id, model, snapshot_id: 'c'.repeat(32),
    suggestions: [crossCandidate('difference')] });
  await tick();
  assert.doesNotMatch(view.visibleText(), /Server-generated comparison wording/);
  view.action('Analyze saved investigation').onClick();
  const later = view.calls.at(-1);
  view.unmount();
  assert.ok(later.options.signal.aborted);
});

test('L41.2 conflict keeps historical rationale draft and cannot create a browser-only link', async t => {
  const view = mount(t);
  view.props.sources = [secondSource];
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  const row = savedAssociation(secondHit, 'historical');
  await loadSavedEvidence(view, [row]);
  view.go(historicalArea);
  view.enter('Saved historical rationale', 'Unsaved rationale after conflict.');
  view.action('Save historical rationale').onClick();
  view.calls.at(-1).reject(new view.ApiError(409, 'EVIDENCE_VERSION_CONFLICT'));
  await tick();
  assert.match(view.visibleText(), /Reload the server record/);
  view.action('Refresh saved evidence').onClick();
  await loadSavedEvidence(view, [row]);
  assert.equal(view.controls('Saved historical rationale')[0].props.value, 'Unsaved rationale after conflict.');
  assert.doesNotMatch(view.visibleText(), /Verify and add historical reference.*No historical passages have been linked/s);
  view.go('Report');
  view.action('Generate report input snapshot').onClick();
  const snapshot = view.calls.at(-1);
  assert.deepEqual(JSON.parse(snapshot.options.body), { expected_version: 1 });
  snapshot.resolve({ id: 'c'.repeat(32), investigation_id: savedId, version: 1,
    content: persistedInvestigation().content, evidence: [{ ...row, proof: null }] });
  await tick();
  assert.match(view.visibleText(), /Version 1 · Snapshot.*Historical reference identities.*specification\.pdf/s);
  assert.doesNotMatch(view.visibleText(), /Reported pressure limit/);
});

test('L41.2 Historical Investigations links an exact passage as a saved historical reference only after confirmation', async t => {
  const view = mount(t);
  view.props.sources = [secondSource];
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  designateHistory(view, secondSource);
  await findHistory(view, secondHit);
  view.action('Link as historical reference').onClick();
  view.enter('Historical relevance rationale', 'Compare site conditions.');
  view.action('Verify and add historical reference').onClick();
  const save = view.calls.at(-1);
  assert.match(save.url, /local-investigations\/.+\/evidence$/);
  assert.deepEqual(JSON.parse(save.options.body), { expected_version: 1, role: 'historical', reference: secondRef,
    location: { passage_id: secondHit.citation.passage_id, line: secondHit.citation.line,
      document_locator: secondHit.citation.document_locator }, rationale: 'Compare site conditions.' });
  assert.match(view.visibleText(), /No saved associations in this role/);
  save.resolve({ version: 2 });
  await tick();
  await loadSavedEvidence(view, [savedAssociation(secondHit, 'historical', 'b'.repeat(32), { rationale: 'Compare site conditions.' })], 2);
  assert.match(view.visibleText(), /Saved historical references.*Historical relevance · Compare site conditions/s);
  view.go('Evidence');
  assert.match(view.visibleText(), /No saved associations in this role/);
  assert.doesNotMatch(view.visibleText(), /Reported pressure limit/);
});

function savedPlanPage(version, conclusions = [], actions = [], investigation_id = savedId) {
  return { investigation_id, version, conclusions, actions };
}

function savedPlanReply(view, page) {
  view.visibleText();
  const request = view.calls.findLast(call => call.url.endsWith('/plan?expected_version=' + page.version));
  assert.ok(request);
  request.resolve(page);
  return tick();
}

function savedPlanConclusion(changes = {}) {
  return { id: 'e'.repeat(32), version: 1, review: 'unreviewed', review_note: '', reviewed_at: null, reviewed_by: null,
    content: { category: 'Supported findings', description: 'Investigator wording', origin: 'User-reported', context: '', resolution: '' },
    evidence: [], ...changes };
}

test('L42.1 saved conclusion loading, current association selection, review and navigation use authoritative versions', async t => {
  const view = mount(t);
  let dirty = false;
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty(value) { dirty = value; } };
  const association = savedAssociation(hit, 'current');
  await loadSavedEvidence(view, [association]);
  assert.equal(view.calls.length, 1);
  view.go('Conclusion and Actions');
  view.visibleText();
  assert.match(view.visibleText(), /Loading saved conclusions and actions/);
  await savedPlanReply(view, savedPlanPage(1));
  view.action('Add saved conclusion').onClick();
  view.enter('Conclusion category', 'Supported findings');
  view.enter('Investigator description', '  Investigator wording  ');
  view.enter('Current evidence · manual.pdf', true);
  const before = view.calls.length;
  view.go('Evidence');
  view.go('Conclusion and Actions');
  assert.equal(view.calls.length, before);
  assert.match(view.visibleText(), /Unsaved conclusion draft/);
  assert.equal(dirty, true);
  view.action('Save to investigation').onClick();
  const save = view.calls.at(-1);
  assert.match(save.url, /\/conclusions$/);
  assert.deepEqual(JSON.parse(save.options.body).evidence, [{ id: association.id, version: 1 }]);
  assert.equal(JSON.parse(save.options.body).content.description, '  Investigator wording  ');
  assert.doesNotMatch(save.options.body, /excerpt|locator|historical/);
  const row = savedPlanConclusion({ evidence: [{ ...association, proof: undefined }] });
  save.resolve({ investigation_id: savedId, version: 2, id: row.id, record_version: 1 });
  await tick();
  await savedPlanReply(view, savedPlanPage(2, [row]));
  assert.match(view.visibleText(), /Verified at last check/);
  assert.match(view.visibleText(), /Saved to SQLite/);
  assert.equal(dirty, false);
  view.action('Review').onClick();
  view.enter('Review decision', 'accepted');
  assert.equal(view.action('Save to investigation').disabled, true);
  view.enter('I acknowledge', true);
  view.action('Save to investigation').onClick();
  const review = view.calls.at(-1);
  assert.deepEqual(JSON.parse(review.options.body), { expected_version: 2, id: row.id, expected_record_version: 1,
    operation: 'review', review: 'accepted', note: '', acknowledge_limitations: true });
  review.reject(new view.ApiError(409, 'INVESTIGATION_VERSION_CONFLICT'));
  await tick();
  view.action('Reload investigation version').onClick();
  view.calls.at(-1).resolve(persistedInvestigation({ version: 3 }));
  await tick();
  await savedPlanReply(view, savedPlanPage(3, [{ ...row, version: 2 }]));
  view.action('Keep draft and use loaded version').onClick();
  assert.equal(view.controls('I acknowledge', true)[0].props.checked, false);
  assert.equal(view.action('Save to investigation').disabled, true);
  view.enter('I acknowledge', true);
  view.action('Save to investigation').onClick();
  assert.equal(JSON.parse(view.calls.at(-1).options.body).expected_record_version, 2);
  view.calls.at(-1).resolve({ investigation_id: savedId, version: 4, id: row.id, record_version: 3 });
  await tick();
  await savedPlanReply(view, savedPlanPage(4, [{ ...row, version: 3, review: 'accepted', reviewed_at: '2026-12-12T00:00:00+00:00' }]));
  assert.match(view.visibleText(), /Accepted for this investigation/);
  assert.doesNotMatch(view.visibleText(), /Analyze investigation with local AI/);
});

test('L42.1 saved action conflict keeps the draft until explicit reconciliation and rejects an obsolete response', async t => {
  const view = mount(t);
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.go('Conclusion and Actions');
  const row = { id: 'd'.repeat(32), version: 1, review: 'unreviewed', review_note: '', status: 'Proposed',
    reviewed_at: null, reviewed_by: null, relationship: 'unlinked', conclusion_id: null,
    content: { description: 'Ask for the log', role: 'Investigator', rationale: 'Verify timing', priority: 'Normal', due: '', notes: '' } };
  await savedPlanReply(view, savedPlanPage(1, [], [row]));
  view.action('Edit action').onClick();
  view.enter('Action description', 'Unsaved wording to reconcile');
  view.action('Save to investigation').onClick();
  view.calls.at(-1).reject(new view.ApiError(409, 'INVESTIGATION_VERSION_CONFLICT'));
  await tick();
  assert.match(view.visibleText(), /Conflict/);
  assert.equal(view.controls('Action description')[0].props.value, 'Unsaved wording to reconcile');
  view.action('Reload investigation version').onClick();
  view.calls.at(-1).resolve(persistedInvestigation({ version: 2 }));
  await tick();
  await savedPlanReply(view, savedPlanPage(2, [], [{ ...row, version: 2, content: { ...row.content, description: 'Server edit' } }]));
  assert.match(view.visibleText(), /Server edit/);
  assert.equal(view.action('Save to investigation').disabled, true);
  view.action('Keep draft and use loaded version').onClick();
  assert.equal(view.controls('Action description')[0].props.value, 'Unsaved wording to reconcile');
  view.action('Save to investigation').onClick();
  const save = view.calls.at(-1);
  assert.equal(JSON.parse(save.options.body).expected_record_version, 2);
  assert.equal(JSON.parse(save.options.body).expected_version, 2);
  view.unmount();
  assert.equal(save.options.signal.aborted, true);
  save.resolve({ investigation_id: savedId, version: 3, record_version: 3, id: row.id });
  await tick();
  const replacement = mount(t);
  replacement.props.session = { initial: persistedInvestigation({ id: 'b'.repeat(32), owner_id: 'replacement' }),
    onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(replacement);
  replacement.go('Conclusion and Actions');
  replacement.visibleText();
  replacement.calls.at(-1).resolve(savedPlanPage(1, [], [row], savedId));
  await tick();
  assert.doesNotMatch(replacement.visibleText(), /Ask for the log|Unsaved wording/);
  assert.match(replacement.visibleText(), /could not confirm/);
});

test('L42.1 saved action status is explicit and read-only mode shows stale evidence without excerpts', async t => {
  const view = mount(t);
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.go('Conclusion and Actions');
  await savedPlanReply(view, savedPlanPage(1));
  view.action('Add saved action').onClick();
  view.enter('Action description', 'Request the maintenance log');
  view.enter('Rationale', 'Verify when the observation was reported.');
  view.enter('Responsible role', 'Investigator');
  view.action('Save to investigation').onClick();
  const request = view.calls.at(-1);
  assert.match(request.url, /\/actions$/);
  const body = JSON.parse(request.options.body);
  assert.equal(body.operation, 'create');
  assert.equal(body.status, undefined);
  const action = { id: 'd'.repeat(32), version: 1, status: 'Proposed', review: 'unreviewed', review_note: '',
    content: body.content, conclusion_id: null, relationship: 'unlinked' };
  request.resolve({ investigation_id: savedId, id: action.id, version: 2, record_version: 1 });
  await tick();
  await savedPlanReply(view, savedPlanPage(2, [], [action]));
  view.action('Change action status').onClick();
  view.enter('Action status', 'Completed');
  view.action('Save to investigation').onClick();
  assert.deepEqual(JSON.parse(view.calls.at(-1).options.body), { expected_version: 2, expected_record_version: 1,
    id: action.id, operation: 'status', status: 'Completed' });
  const archive = mount(t);
  archive.props.session = { initial: persistedInvestigation({ lifecycle: 'archived' }), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(archive);
  archive.go('Conclusion and Actions');
  const row = savedPlanConclusion({ evidence: [{ ...savedAssociation(hit, 'historical'), verification: 'stale', proof: null }] });
  await savedPlanReply(archive, savedPlanPage(1, [row], [{ ...action, status: 'Completed' }]));
  assert.match(archive.visibleText(), /Historical reference.*Revision 1.*Stale or unavailable/s);
  assert.match(archive.visibleText(), /Investigator marked completed/);
  assert.doesNotMatch(archive.visibleText(), /Record P-204 vibration/);
  assert.equal(archive.action('Add saved conclusion'), undefined);
  assert.equal(archive.action('Change action status'), undefined);
});

function savedSuggestionRow(category = 'finding', id = '8'.repeat(32), changes = {}) {
  return { id, version: 1, category, text: 'Review the cited passage as a candidate.',
    clarification: null, context: null, uncertainty: 'tentative', review: 'unreviewed', review_note: '',
    reviewed_at: null, action_id: null, conclusion_id: null, evidence: [], ...changes };
}

function savedSuggestionBatch(association, version, suggestions, changes = {}) {
  return { id: '9'.repeat(32), provider: 'ollama', model: model.replace('ollama/', ''), selection: model,
    state: 'completed', current_version: version, created_at: '2026-12-12T00:00:00+00:00',
    evidence: [association], suggestions, ...changes };
}

async function savedSuggestionReloads(view, version, evidence, analyses, conclusions = [], actions = []) {
  view.visibleText();
  const find = (group, suffix = '') => view.calls.findLast(call =>
    call.url.endsWith('/' + group + '?expected_version=' + version + suffix));
  find('evidence')?.resolve({ version, items: evidence });
  find('plan')?.resolve(savedPlanPage(version, conclusions, actions));
  const history = find('suggestions', '&offset=0');
  assert.ok(history, 'a saved suggestion history request is pending');
  history.resolve({ investigation_id: savedId, version, analyses, next_offset: null });
  await tick();
}

test('L42.2 saved analysis is explicit and a reviewed finding requires investigator wording and confirmation for adoption', async t => {
  const view = mount(t);
  view.props.model = model;
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  const current = savedAssociation(hit, 'current');
  const historical = savedAssociation(secondHit, 'historical', 'b'.repeat(32));
  await loadSavedEvidence(view, [current, historical]);
  view.go('Conclusion and Actions');
  await savedPlanReply(view, savedPlanPage(1));
  const panel = view.visibleText();
  assert.match(panel, /Collect and verify current evidence|manual\.pdf/);
  assert.doesNotMatch(panel, /specification\.pdf/);
  assert.ok(view.calls.every(call => call.options.method !== 'POST'));
  assert.equal(view.action('Analyze saved evidence with local AI').disabled, true);
  view.enter('manual.pdf · Revision 1', true);
  view.action('Analyze saved evidence with local AI').onClick();
  const analysis = view.calls.at(-1), request = JSON.parse(analysis.options.body);
  assert.match(analysis.url, /\/suggestions\/analyze$/);
  assert.equal(request.model, model);
  assert.deepEqual(request.current, [{ id: current.id, version: 1 }]);
  assert.doesNotMatch(analysis.options.body, /excerpt|locator|problem|historical/);
  assert.match(view.visibleText(), /Analyzing with local Ollama/);
  const row = savedSuggestionRow('finding', undefined, { evidence: [{ id: current.id, version: 1, role: 'current' }] });
  analysis.resolve({ investigation_id: savedId, version: 2, request_id: request.request_id, model, analysis_id: '9'.repeat(32) });
  await tick();
  await savedSuggestionReloads(view, 2, [current, historical], [savedSuggestionBatch(current, 2, [row])]);
  assert.match(view.visibleText(), /Saved local AI suggestions/);
  assert.match(view.visibleText(), /Supported finding candidate.*Current evidence reference/s);
  assert.equal(view.action('Adapt as conclusion'), undefined);
  view.action('Review AI suggestion').onClick();
  view.enter('AI suggestion decision', 'accepted');
  assert.equal(view.action('Save AI suggestion review').disabled, true);
  view.enter('Acknowledge the limitations', true);
  view.action('Save AI suggestion review').onClick();
  assert.deepEqual(JSON.parse(view.calls.at(-1).options.body), {
    expected_version: 2, model, expected_suggestion_version: 1, review: 'accepted', note: '', acknowledge_limitations: true,
  });
  view.calls.at(-1).resolve({ investigation_id: savedId, version: 3, suggestion_id: row.id, suggestion_version: 2, plan_record: null });
  await tick();
  await savedSuggestionReloads(view, 3, [current], [savedSuggestionBatch(current, 3, [{ ...row, version: 2, review: 'accepted' }])]);
  assert.doesNotMatch(view.visibleText(), /Created Unreviewed conclusion/);
  view.action('Adapt as conclusion').onClick();
  view.enter('Investigator wording', 'The registered log documents a relevant observation.');
  assert.equal(view.action('Create new investigator record').disabled, true);
  view.enter('Confirm creation of a new investigator record', true);
  view.action('Create new investigator record').onClick();
  const adopt = view.calls.at(-1);
  assert.match(adopt.url, /adopt-conclusion$/);
  assert.deepEqual(JSON.parse(adopt.options.body), {
    expected_version: 3, model, expected_suggestion_version: 2, confirmed: true,
    description: 'The registered log documents a relevant observation.', context: '', resolution: '',
  });
  const created = savedPlanConclusion({ content: { ...savedPlanConclusion().content,
    description: 'The registered log documents a relevant observation.' } });
  adopt.resolve({ investigation_id: savedId, version: 4, suggestion_id: row.id, suggestion_version: 3,
    plan_record: { id: created.id, record_version: 1 } });
  await tick();
  await savedSuggestionReloads(view, 4, [current],
    [savedSuggestionBatch(current, 4, [{ ...row, version: 3, review: 'accepted', conclusion_id: created.id }])], [created]);
  assert.match(view.visibleText(), /Adopted · Conclusion.*Created Unreviewed conclusion|Created Unreviewed conclusion.*Adopted · Conclusion/s);
  assert.match(view.visibleText(), /The registered log documents a relevant observation\.Unreviewed/);
});

test('L42.2 obsolete model or account scope aborts analysis and historical rows cannot be reviewed', async t => {
  const view = mount(t);
  view.props.model = model;
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  const current = savedAssociation(hit, 'current');
  await loadSavedEvidence(view, [current]);
  view.go('Conclusion and Actions');
  await savedPlanReply(view, savedPlanPage(1));
  view.enter('manual.pdf · Revision 1', true);
  view.action('Analyze saved evidence with local AI').onClick();
  const pending = view.calls.at(-1);
  view.props.model = 'ollama/changed';
  view.visibleText();
  assert.equal(pending.options.signal.aborted, true);
  pending.resolve({ investigation_id: savedId, version: 2, request_id: JSON.parse(pending.options.body).request_id,
    model, analysis_id: '9'.repeat(32) });
  await tick();
  assert.doesNotMatch(view.visibleText(), /Saved local AI suggestions/);
  view.props.checking = true;
  view.action('Load saved suggestion history').onClick();
  const row = savedSuggestionRow('finding', undefined, { review: 'accepted', evidence: [{ id: current.id, version: 1, role: 'current' }] });
  await savedSuggestionReloads(view, 1, [{ ...current, verification: 'stale', proof: null }],
    [savedSuggestionBatch(current, 1, [row], { state: 'superseded' }),
      savedSuggestionBatch(current, 1, [row], { id: '7'.repeat(32), state: 'invalidated' })]);
  const text = view.visibleText();
  assert.match(text, /Superseded by another analysis.*Invalidated/s);
  assert.match(text, /Exact association version unavailable or unconfirmed/);
  assert.match(text, /Historical review/);
  assert.equal(view.action('Review AI suggestion'), undefined);
  view.action('Reload saved suggestion history').onClick();
  view.visibleText();
  const latest = view.calls.at(-1);
  view.unmount();
  assert.equal(latest.options.signal.aborted, true);
});

test('L42.2 saved rejection, clarification, conflict drafts, and action adoption stay separate', async t => {
  const view = mount(t);
  view.props.model = model;
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  const current = savedAssociation(hit, 'current');
  await loadSavedEvidence(view, [current]);
  view.go('Conclusion and Actions');
  await savedPlanReply(view, savedPlanPage(1));
  view.action('Load saved suggestion history').onClick();
  const row = savedSuggestionRow('action');
  await savedSuggestionReloads(view, 1, [current], [savedSuggestionBatch(current, 1, [row])]);
  assert.ok(view.action('Review AI suggestion'), view.visibleText());
  view.action('Review AI suggestion').onClick();
  view.enter('AI suggestion decision', 'needs_clarification');
  assert.equal(view.action('Save AI suggestion review').disabled, true);
  view.enter('Review note', 'Clarify which period to review.');
  view.action('Save AI suggestion review').onClick();
  view.calls.at(-1).reject(new view.ApiError(409, 'SUGGESTION_VERSION_CONFLICT'));
  await tick();
  assert.match(view.visibleText(), /Conflict/);
  assert.equal(view.controls('Review note')[0].props.value, 'Clarify which period to review.');
  view.action('Discard suggestion draft').onClick();
  view.action('Reload saved suggestion history').onClick();
  const rejected = { ...row, version: 2, review: 'rejected' };
  const accepted = { ...row, id: '6'.repeat(32), version: 2, review: 'accepted' };
  await savedSuggestionReloads(view, 1, [current], [savedSuggestionBatch(current, 1, [rejected, accepted])]);
  assert.match(view.visibleText(), /Rejected/);
  view.action('Adapt as action').onClick();
  view.enter('Investigator wording', 'Request the inspection register.');
  view.enter('Action rationale', 'Compare the record dates.');
  view.enter('Responsible role', 'Records reviewer');
  view.enter('Confirm creation of a new investigator record', true);
  view.action('Create new investigator record').onClick();
  const adoption = view.calls.at(-1);
  assert.match(adoption.url, /adopt-action$/);
  assert.doesNotMatch(adoption.options.body, /status|review.*accepted/);
  const id = '5'.repeat(32);
  adoption.resolve({ investigation_id: savedId, version: 2, suggestion_id: accepted.id, suggestion_version: 3,
    plan_record: { id, record_version: 1 } });
  await tick();
  const action = { id, version: 1, status: 'Proposed', review: 'unreviewed', review_note: '', relationship: 'unlinked',
    conclusion_id: null, content: JSON.parse(adoption.options.body).content };
  await savedSuggestionReloads(view, 2, [current],
    [savedSuggestionBatch(current, 2, [rejected, { ...accepted, version: 3, action_id: id }])], [], [action]);
  assert.match(view.visibleText(), /Proposed · Unreviewed/);
});

test('L42.2 failed or mismatched analysis responses never create a current suggestion', async t => {
  const view = mount(t);
  view.props.model = model;
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  const current = savedAssociation(hit, 'current');
  await loadSavedEvidence(view, [current]);
  view.go('Conclusion and Actions');
  await savedPlanReply(view, savedPlanPage(1));
  view.enter('manual.pdf · Revision 1', true);
  view.action('Analyze saved evidence with local AI').onClick();
  view.calls.at(-1).reject(new view.ApiError(504, 'MODEL_TIMEOUT'));
  await tick();
  await savedSuggestionReloads(view, 1, [current], [savedSuggestionBatch(current, 1, [], { state: 'failed' })]);
  assert.match(view.visibleText(), /The local model timed out.*Analysis failed/s);
  assert.equal(view.action('Review AI suggestion'), undefined);
  view.action('Analyze saved evidence with local AI').onClick();
  view.calls.at(-1).resolve({ investigation_id: '2'.repeat(32), version: 2, request_id: '3'.repeat(32), model,
    analysis_id: '9'.repeat(32) });
  await tick();
  await savedSuggestionReloads(view, 1, [current], []);
  assert.doesNotMatch(view.visibleText(), /Saved local AI suggestions|Current analysis/);
  assert.match(view.visibleText(), /could not confirm/);
});

test('L42.2 archived investigations can load suggestion history without exposing mutating controls', async t => {
  const view = mount(t);
  view.props.model = model;
  view.props.session = { initial: persistedInvestigation({ lifecycle: 'archived' }), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.go('Conclusion and Actions');
  await savedPlanReply(view, savedPlanPage(1));
  assert.equal(view.disabledByFieldset('Load saved suggestion history'), false);
  assert.equal(view.disabledByFieldset('Analyze saved evidence with local AI'), true);
  view.action('Load saved suggestion history').onClick();
  const association = savedAssociation(hit, 'current');
  await savedSuggestionReloads(view, 1, [], [savedSuggestionBatch(association, 1, [savedSuggestionRow()], { state: 'invalidated' })]);
  assert.match(view.visibleText(), /Invalidated/);
  assert.equal(view.action('Review AI suggestion'), undefined);
  assert.equal(view.action('Adapt as conclusion'), undefined);
});

const finalId = '1'.repeat(32);
const finalSnapshot = '2'.repeat(32);
const reportChecklistLabels = [
  'Investigation identity and saved details checked', 'Current evidence identities checked',
  'Historical references are separately labelled', 'Saved conclusions and their review states checked',
  'Actions and linked conclusion relationships checked', 'Missing information and limitations disclosed',
  'Adoption provenance checked and unadopted suggestions excluded', 'Stale or unconfirmed evidence is identified',
];

function savedFinalFixture(changes = {}) {
  const current = savedAssociation(hit, 'current');
  const historical = savedAssociation(secondHit, 'historical', 'b'.repeat(32), { verification: 'stale', proof: null });
  const evidence = [current, historical].map(({ proof, ...item }) => item);
  const conclusion = savedPlanConclusion({ evidence: [evidence[0]] });
  return { id: finalId, revision: 1, version: 1, snapshot_id: finalSnapshot, investigation_version: 1,
    current_investigation_version: 1, investigation_id: savedId, state: 'generated', currentness: 'current', current: true,
    generated_at: '2026-12-12T00:00:00+00:00', reviewed_at: null, checklist: null, review_note: null,
    input: { content: persistedInvestigation().content, lifecycle: 'draft', evidence },
    content: { schema_version: 1, conclusions: [conclusion], actions: [{ id: 'd'.repeat(32), version: 3,
      conclusion_id: conclusion.id, relationship: 'changed', review: 'reviewed', status: 'Completed',
      content: { description: 'Request dated logs', priority: 'High', role: 'Investigator' } }],
      adoption: [{ id: 'e'.repeat(32), analysis_id: 'f'.repeat(32), conclusion_id: conclusion.id,
        model: 'qwen-test', provider: 'ollama', adopted_at: '2026-12-12T00:00:00+00:00', model_digest: 'f'.repeat(64),
        actor: 'synthetic-owner' }],
      limitations: ['Timeline events and equipment-template field values are unavailable in the saved investigation.'] },
    ...changes };
}

async function savedFinalHistory(view, version, reports, current_id = reports[0]?.current ? reports[0].id : null) {
  view.visibleText();
  const pending = view.calls.findLast(call => call.url.endsWith('/reports?expected_version=' + version));
  assert.ok(pending, 'history request exists');
  pending.resolve({ investigation_id: savedId, version, current_id, items: reports, next_before: null });
  await tick();
  view.visibleText();
}

async function savedFinalDetail(view, version, report) {
  view.visibleText();
  const pending = view.calls.findLast(call => call.url.endsWith('/reports/' + report.id + '?expected_version=' + version));
  assert.ok(pending, 'report detail request exists');
  pending.resolve(report);
  await tick();
}

test('L43 saved final report displays role-specific evidence, plan status, and recorded checklist acknowledgement', async t => {
  const view = mount(t);
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  assert.ok(view.calls.every(call => !call.url.includes('/reports')));
  view.go('Report');
  await savedFinalHistory(view, 1, []);
  const report = savedFinalFixture();
  view.action('Generate final report').onClick();
  const generate = view.calls.at(-1);
  assert.match(generate.url, /\/local-investigations\/[^/]+\/reports$/);
  assert.deepEqual(JSON.parse(generate.options.body), { expected_version: 1 });
  generate.resolve(report);
  await tick();
  await savedFinalHistory(view, 1, [report]);
  await savedFinalDetail(view, 1, report);
  assert.match(view.visibleText(), /Current evidence register.*Verified at generation.*Historical evidence references.*Stale or unavailable at generation/s);
  assert.match(view.visibleText(), /Request dated logs.*Investigator marked completed.*Relationship changed/s);
  assert.match(view.visibleText(), /AI adoption provenance.*qwen-test.*Timeline events and equipment-template field values/s);
  assert.doesNotMatch(view.visibleText(), /Record P-204 vibration/);
  assert.equal(view.action('Acknowledge final report').disabled, true);
  for (const label of reportChecklistLabels) view.enter(label, true);
  const before = view.calls.length;
  view.go('Overview');
  view.go('Report');
  assert.equal(view.calls.length, before);
  assert.equal(view.action('Acknowledge final report').disabled, false);
  view.action('Acknowledge final report').onClick();
  const review = view.calls.at(-1);
  assert.match(review.url, /\/reports\/[^/]+\/review$/);
  const body = JSON.parse(review.options.body);
  assert.equal(body.expected_version, 1);
  assert.equal(body.expected_report_version, 1);
  assert.equal(body.decision, 'acknowledged');
  assert.equal(Object.values(body.checklist).filter(Boolean).length, 8);
  const decided = { ...report, version: 2, state: 'acknowledged', checklist: body.checklist, reviewed_version: 1,
    reviewed_at: '2026-12-12T00:10:00+00:00', reviewed_by: 'synthetic-owner' };
  review.resolve(decided);
  await tick();
  await savedFinalHistory(view, 1, [decided]);
  await savedFinalDetail(view, 1, decided);
  assert.match(view.visibleText(), /Recorded reviewAcknowledged · Reviewer synthetic-owner/);
  assert.equal(view.action('Acknowledge final report'), undefined);
});

test('L43 rejected reports retain notes and regeneration starts with an empty independent checklist', async t => {
  const view = mount(t);
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.go('Report');
  const first = savedFinalFixture();
  await savedFinalHistory(view, 1, [first]);
  await savedFinalDetail(view, 1, first);
  assert.equal(view.action('Reject final report').disabled, true);
  view.enter('Review note', 'Clarify the recorded scope.');
  view.action('Reject final report').onClick();
  assert.equal(JSON.parse(view.calls.at(-1).options.body).decision, 'rejected');
  const rejected = { ...first, version: 2, state: 'rejected', reviewed_version: 1, review_note: 'Clarify the recorded scope.',
    reviewed_at: '2026-12-12T00:05:00+00:00', reviewed_by: 'synthetic-owner', checklist: {} };
  view.calls.at(-1).resolve(rejected);
  await tick();
  await savedFinalHistory(view, 1, [rejected]);
  await savedFinalDetail(view, 1, rejected);
  assert.match(view.visibleText(), /Rejected · Regenerate before review.*Clarify the recorded scope/s);
  assert.equal(view.action('Acknowledge final report'), undefined);
  view.action('Regenerate final report').onClick();
  const second = savedFinalFixture({ id: '3'.repeat(32), revision: 2, snapshot_id: '4'.repeat(32) });
  view.calls.at(-1).resolve(second);
  await tick();
  await savedFinalHistory(view, 1, [second, { ...rejected, current: false, currentness: 'superseded' }]);
  await savedFinalDetail(view, 1, second);
  assert.match(view.visibleText(), /Report revision 2/);
  assert.equal(view.action('Acknowledge final report').disabled, true);
  assert.equal(view.controls(reportChecklistLabels[0], true)[0].props.checked, false);
});

test('L43 version conflicts retain unsaved review and stale reports cannot be acknowledged', async t => {
  const view = mount(t);
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.go('Report');
  const first = savedFinalFixture();
  await savedFinalHistory(view, 1, [first]);
  await savedFinalDetail(view, 1, first);
  view.enter('Review note', 'Unsaved report correction.');
  view.action('Reject final report').onClick();
  view.calls.at(-1).reject(new view.ApiError(409, 'REPORT_NOT_CURRENT'));
  await tick();
  assert.match(view.visibleText(), /Reload before retrying.*Unsaved report correction/s);
  view.action('Reload investigation for report review').onClick();
  view.calls.at(-1).resolve(persistedInvestigation({ version: 2 }));
  await tick();
  const stale = { ...first, current: false, currentness: 'stale', current_investigation_version: 2 };
  await savedFinalHistory(view, 2, [stale], null);
  await savedFinalDetail(view, 2, stale);
  assert.match(view.visibleText(), /Stale · Investigation has changed.*Unsaved report correction/s);
  assert.equal(view.action('Acknowledge final report'), undefined);
  assert.equal(view.action('Reject final report'), undefined);
  view.action('Reload report history').onClick();
  view.visibleText();
  const pending = view.calls.findLast(call => call.url.endsWith('/reports?expected_version=2'));
  view.unmount();
  assert.equal(pending.options.signal.aborted, true);
});

for (const lifecycle of ['draft', 'active', 'completed']) {
  test(`L43.1 ${lifecycle} saved investigations allow final report generation and review`, async t => {
    const view = mount(t);
    view.props.session = { initial: persistedInvestigation({ lifecycle }), onPersisted() {}, onDirty() {} };
    await loadSavedEvidence(view);
    if (lifecycle === 'completed') assert.equal(view.action('Save investigation changes'), undefined);

    view.go('Report');
    await savedFinalHistory(view, 1, []);
    assert.equal(view.action('Generate final report').disabled, false);
    view.action('Generate final report').onClick();
    const generate = view.calls.at(-1);
    assert.equal(generate.options.method, 'POST');
    assert.match(generate.url, /\/reports$/);
    assert.deepEqual(JSON.parse(generate.options.body), { expected_version: 1 });

    const fixture = savedFinalFixture();
    const report = { ...fixture, input: { ...fixture.input, lifecycle } };
    generate.resolve(report);
    await tick();
    await savedFinalHistory(view, 1, [report]);
    await savedFinalDetail(view, 1, report);
    for (const label of reportChecklistLabels) view.enter(label, true);
    view.enter('Review note', 'Review note for the current revision.');
    assert.equal(view.action('Acknowledge final report').disabled, false);
    assert.equal(view.action('Reject final report').disabled, false);
    assert.equal(view.disabledByFieldset('Acknowledge final report'), false);
  });
}

test('L43.1 busy investigation persistence blocks report mutations until reload completes', async t => {
  const view = mount(t);
  const initial = persistedInvestigation({ lifecycle: 'completed' });
  view.props.session = { initial, onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.go('Report');
  const fixture = savedFinalFixture();
  const report = { ...fixture, input: { ...fixture.input, lifecycle: initial.lifecycle } };
  await savedFinalHistory(view, 1, [report]);
  await savedFinalDetail(view, 1, report);
  for (const label of reportChecklistLabels) view.enter(label, true);
  view.enter('Review note', 'Keep this note during reload.');
  assert.equal(view.action('Acknowledge final report').disabled, false);

  view.action('Reload server version').onClick();
  const reload = view.calls.at(-1);
  assert.match(reload.url, /\/local-investigations\/[^/]+$/);
  assert.equal(reload.options.method, 'GET');
  assert.equal(view.action('Regenerate final report'), undefined);
  assert.equal(view.action('Acknowledge final report'), undefined);
  assert.equal(view.action('Reject final report'), undefined);
  assert.match(view.visibleText(), /Keep this note during reload/);

  reload.resolve(initial);
  await tick();
  assert.equal(view.action('Regenerate final report').disabled, false);
  assert.equal(view.action('Acknowledge final report').disabled, false);
  assert.equal(view.action('Reject final report').disabled, false);
});

test('L43 archived reports remain inspectable and disposable reports stay separate', async t => {
  const archive = mount(t);
  archive.props.session = { initial: persistedInvestigation({ version: 2, lifecycle: 'archived' }), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(archive, [], 2);
  archive.go('Report');
  const report = savedFinalFixture({ current: false, currentness: 'stale', current_investigation_version: 2 });
  await savedFinalHistory(archive, 2, [report], null);
  await savedFinalDetail(archive, 2, report);
  assert.match(archive.visibleText(), /history is available for inspection.*Report revision 1/s);
  assert.equal(archive.disabledByFieldset('Reload report history'), false);
  assert.equal(archive.action('Generate final report'), undefined);
  assert.equal(archive.action('Regenerate final report'), undefined);
  assert.equal(archive.action('Acknowledge final report'), undefined);
  assert.equal(archive.action('Reject final report'), undefined);

  const disposable = mount(t);
  disposable.create();
  disposable.go('Report');
  assert.ok(disposable.action('Generate investigation report'));
  assert.equal(disposable.action('Reload report history'), undefined);
  assert.ok(disposable.calls.every(call => !call.url.includes('/reports')));
});

test('L44.1 library loads owner counts, filters and pages, opens a work area, and resumes without remounting', async t => {
  const previousWindow = global.window;
  global.window = {
    location: { href: 'http://127.0.0.1:8000/' }, history: { replaceState() {} },
    addEventListener() {}, removeEventListener() {}, confirm: () => false,
  };
  t.after(() => { global.window = previousWindow; });
  const view = mount(t, { savedLibrary: true });
  assert.match(view.libraryText(), /Saved investigations/);
  assert.match(view.calls[0].url, /limit=20&offset=0/);
  const counts = { draft: 0, active: 4, completed: 0, archived: 1 };
  const row = { id: savedId, title: 'Pump P-204', lifecycle: 'archived', version: 2,
    equipment: 'P-204', area: 'Bay North', problem: 'Reported vibration',
    progress: { missing_information: true, evidence: 2, evidence_attention: 1, conclusions: 1, conclusion_attention: 1,
      actions: 1, action_attention: 1, actions_completed: 0, suggestions: 1, suggestion_attention: 1, report: 'stale' } };
  view.calls[0].resolve({ items: [row], lifecycle_counts: counts, next_offset: 20 });
  await tick();
  assert.match(view.libraryText(), /Total5.*Active4.*Archived1/s);
  assert.match(view.libraryText(), /Missing information recorded.*Evidence · 2 saved · 1 require attention.*Stale · Regenerate/s);
  view.action('Next page').onClick();
  assert.match(view.calls.at(-1).url, /offset=20/);
  view.calls.at(-1).resolve({ items: [], lifecycle_counts: counts, next_offset: null });
  await tick();
  view.enter('Search investigations', 'Bay North');
  view.enter('Lifecycle', 'archived');
  view.submitLibraryFilters();
  assert.match(view.calls.at(-1).url, /offset=0&lifecycle=archived&q=Bay\+North/);
  view.calls.at(-1).resolve({ items: [], lifecycle_counts: counts, next_offset: null });
  await tick();
  assert.match(view.libraryText(), /No saved investigations match/);
  view.submitLibraryFilters();
  view.calls.at(-1).resolve({ items: [row], lifecycle_counts: counts, next_offset: null });
  await tick();
  view.action('Report for Pump P-204').onClick();
  assert.match(view.calls.at(-1).url, new RegExp(savedId + '$'));
  view.calls.at(-1).resolve(persistedInvestigation({ lifecycle: 'archived', version: 2 }));
  await tick();
  const before = view.savedSession();
  assert.equal(before.session.initialArea, 'report');
  before.session.onDirty(true);
  view.action('List saved investigations').onClick();
  view.calls.at(-1).resolve({ items: [row], lifecycle_counts: counts, next_offset: null });
  await tick();
  view.action('Resume Persisted pump').onClick();
  assert.equal(view.savedSession().key, before.key);
  assert.equal(view.savedSession().session.initial.id, savedId);
});

test('L44.1 library handles a failed load, starts a saved draft workspace, and aborts on teardown', async t => {
  const previousWindow = global.window;
  global.window = { location: { href: 'http://127.0.0.1:8000/' }, history: { replaceState() {} },
    addEventListener() {}, removeEventListener() {} };
  t.after(() => { global.window = previousWindow; });
  const view = mount(t, { savedLibrary: true });
  view.libraryText();
  view.calls.at(-1).reject(new view.ApiError(403, 'AUTH'));
  await tick();
  assert.match(view.libraryText(), /Unauthorized/);
  view.action('New investigation workspace').onClick();
  assert.equal(view.savedSession().session.initial, undefined);
  assert.equal(view.savedSession().session.initialArea, 'equipment');
  assert.ok(view.calls.every(call => call.options.method === undefined));
  view.action('List saved investigations').onClick();
  const pending = view.calls.at(-1);
  view.unmount();
  assert.ok(pending.options.signal.aborted);
});

test('L44.2 a lost save response preserves the draft and checks the server without repeating the write', async t => {
  const view = mount(t);
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.enter('Reported problem', 'Updated problem stored on the server');
  const save = view.action('Save investigation changes');
  save.onClick();
  save.onClick();
  assert.equal(view.calls.filter(call => call.options.method === 'PUT').length, 1);
  const pending = view.calls.at(-1);
  pending.reject(new TypeError('connection lost'));
  await tick();
  assert.match(view.text(), /Save outcome unknown/);
  assert.equal(view.controls('Reported problem')[0].props.value, 'Updated problem stored on the server');
  assert.equal(view.action('Save investigation changes').disabled, true);
  view.action('Check server version and keep draft').onClick();
  const check = view.calls.at(-1);
  assert.equal(check.options.method, 'GET');
  check.resolve(persistedInvestigation({ version: 2,
    content: { ...persistedInvestigation().content, problem: 'Updated problem stored on the server' } }));
  await tick();
  assert.match(view.text(), /Version 2.*Server version checked/s);
  assert.equal(view.action('Save investigation changes').disabled, true);
  assert.equal(view.calls.filter(call => call.options.method === 'PUT').length, 1);
});

test('L44.2 a lost create response blocks a duplicate and keeps the unsaved draft', async t => {
  const view = mount(t);
  view.props.session = { onPersisted() {}, onDirty() {} };
  view.enter('Investigation title', 'Draft before response loss');
  view.enter('Reported problem', 'Vibration');
  view.action('Create saved investigation').onClick();
  view.calls.at(-1).reject(new view.ApiError(503, 'INVESTIGATION_UNAVAILABLE'));
  await tick();
  assert.match(view.text(), /Creation outcome unknown.*investigation library/s);
  assert.equal(view.controls('Investigation title')[0].props.value, 'Draft before response loss');
  assert.equal(view.action('Create saved investigation').disabled, true);
  view.action('Create saved investigation').onClick();
  assert.equal(view.calls.filter(call => call.options.method === 'POST').length, 1);
});

test('L44.2 invalid and inaccessible links can recover through the owner library', async t => {
  const previousWindow = global.window;
  global.window = { location: { href: 'http://127.0.0.1:8000/?investigation=invalid' },
    history: { replaceState() {} }, addEventListener() {}, removeEventListener() {}, confirm: () => true };
  t.after(() => { global.window = previousWindow; });
  const view = mount(t, { savedLibrary: true });
  view.libraryText();
  assert.match(view.libraryText(), /Investigation not found/);
  assert.equal(view.calls.length, 0);
  const otherId = 'a'.repeat(32);
  const rows = [{ id: savedId, title: 'Persisted pump', lifecycle: 'draft', version: 1 },
    { id: otherId, title: 'Other pump', lifecycle: 'draft', version: 1 }];
  view.action('List saved investigations').onClick();
  view.calls.at(-1).resolve({ items: rows, next_offset: null });
  await tick();
  view.action('Other pump').onClick();
  view.calls.at(-1).reject(new view.ApiError(404, 'NOT_FOUND'));
  await tick();
  assert.match(view.libraryText(), /Investigation not found/);
  assert.equal(view.savedSession().session.initial, undefined);
  view.action('Persisted pump').onClick();
  view.calls.at(-1).resolve(persistedInvestigation());
  await tick();
  const first = view.savedSession();
  view.action('List saved investigations').onClick();
  view.calls.at(-1).resolve({ items: rows, next_offset: null });
  await tick();
  view.action('Other pump').onClick();
  view.calls.at(-1).resolve(persistedInvestigation({ id: otherId, version: 2 }));
  await tick();
  assert.equal(view.savedSession().session.initial.id, otherId);
  assert.notEqual(view.savedSession().key, first.key);
});

test('L44.2 lost report generation response requires history reconciliation before another submission', async t => {
  const view = mount(t);
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.go('Report');
  await savedFinalHistory(view, 1, []);
  view.action('Generate final report').onClick();
  view.calls.at(-1).reject(new TypeError('response lost'));
  await tick();
  assert.equal(view.action('Generate final report').disabled, true);
  view.action('Generate final report').onClick();
  view.action('Reload report history').onClick();
  const report = savedFinalFixture();
  await savedFinalHistory(view, 1, [report]);
  await savedFinalDetail(view, 1, report);
  assert.match(view.visibleText(), /Report revision 1/);
  assert.equal(view.calls.filter(call => call.options.method === 'POST').length, 1);
});

test('L44.2 uncertain evidence attachment refreshes the authoritative association without replay', async t => {
  const view = mount(t);
  view.props.session = { initial: persistedInvestigation(), onPersisted() {}, onDirty() {} };
  await loadSavedEvidence(view);
  view.go('Evidence');
  view.enter('Search terms', 'vibration');
  view.action('Search passages').onClick();
  view.calls.at(-1).resolve({ items: [hit] });
  await tick();
  assert.equal(view.calls.some(call => call.url.endsWith('/evidence') && call.options.method === 'POST'), false);
  view.action('Add passage').onClick();
  const selected = JSON.parse(view.calls.at(-1).options.body);
  assert.equal(selected.expected_version, 1);
  assert.equal(selected.role, 'current');
  assert.deepEqual(selected.reference, hit.reference);
  view.calls.at(-1).reject(new TypeError('response lost'));
  await tick();
  assert.equal(view.action('Add passage').disabled, true);
  const association = savedAssociation(hit, 'current');
  view.action('Reload server version').onClick();
  view.calls.at(-1).resolve(persistedInvestigation({ version: 2 }));
  await tick();
  await loadSavedEvidence(view, [association], 2);
  assert.match(view.visibleText(), /Saved current evidence.*Verified at last check/s);
  assert.equal(view.calls.filter(call => call.url.endsWith('/evidence') && call.options.method === 'POST').length, 1);
});
