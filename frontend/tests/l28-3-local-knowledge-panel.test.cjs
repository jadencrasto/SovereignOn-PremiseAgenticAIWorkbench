const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const endpoint = '/api/chat/local-knowledge';
const pdf = { source_id: 'source/id', label: 'manual.pdf', revision: 2, bytes: 172, passages: 3,
  document: { format: 'pdf', status: 'ready', warnings: [] } };
const textSource = { source_id: 'notes', label: 'notes.md', revision: 1, bytes: 64, passages: 1 };
const inventory = (...sources) => ({ sources, max_sources: 8, max_source_bytes: 2048,
  max_document_bytes: 524288, document_formats: ['pdf', 'docx', 'xlsx'], retention: 'disposable' });
const file = (name = 'manual.pdf', size = 32) => ({ name, size });
const tick = () => new Promise(setImmediate);

class ApiError extends Error {
  constructor(status, detail = 'private backend detail') {
    super(detail);
    this.status = status;
    this.data = { detail };
  }
}

function fixture(t, request, initial = inventory(pdf), onTemplateInventory) {
  let cursor = 0;
  let focus;
  const hooks = [], pendingEffects = [], cleanups = [];
  const calls = [], notices = [];
  let current = initial;
  let revisions = 0;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = initial;
      return [hooks[index], value => { hooks[index] = value; }];
    },
    useRef: initial => hooks[cursor++] ??= { current: initial },
    useCallback: callback => hooks[cursor++] ??= callback,
    useEffect(effect, deps) {
      const index = cursor++;
      if (!hooks[index] || deps.some((dep, offset) => dep !== hooks[index][offset])) {
        pendingEffects.push(() => { cleanups[index]?.(); cleanups[index] = effect(); });
      }
      hooks[index] = deps;
    },
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const original = { window: global.window, BroadcastChannel: global.BroadcastChannel };
  global.window = { addEventListener: (_, callback) => { focus = callback; }, removeEventListener() {} };
  global.BroadcastChannel = class {
    postMessage(message) { notices.push(message); }
    close() {}
  };
  const filename = path.resolve(__dirname, '../src/components/chat/LocalKnowledgePanel.tsx');
  const mod = new Module(filename, module);
  const client = {
    ApiError,
    async apiRequest(url, options) {
      calls.push({ url, ...options });
      return request ? request(url, options, () => current) : current;
    },
  };
  mod.require = name => ({ react, 'react/jsx-runtime': { jsx, jsxs: jsx }, '../../api/client': client,
    './DocumentComparison': { DocumentComparison: 'DocumentComparison' },
    './MaintenanceInvestigation': { MaintenanceInvestigation: 'MaintenanceInvestigation' } })[name];
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, filename);
  const props = { available: true, active: false, selection: null, onTemplateInventory,
    onRevision: () => { revisions++; } };
  const render = () => { cursor = 0; return mod.exports.LocalKnowledgePanel(props); };
  const commit = () => { render(); pendingEffects.splice(0).forEach(effect => effect()); };
  t.after(() => { cleanups.forEach(cleanup => cleanup?.()); Object.assign(global, original); });
  commit();
  return { props, render, commit, calls, notices, revisions: () => revisions, focus: () => focus(),
    setInventory: value => { current = value; } };
}

function nodes(value) {
  if (Array.isArray(value)) return value.flatMap(nodes);
  return value && typeof value === 'object' ? [value, ...nodes(value.props.children)] : [];
}

function text(value) {
  if (Array.isArray(value)) return value.map(text).join('');
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return text(value?.props?.children ?? []);
}

const action = (view, name) => nodes(view.render()).find(node => node.type === 'button' &&
  (node.props['aria-label'] || text(node)) === name);
const choose = (view, selected, label) => {
  const input = nodes(view.render()).find(node => node.props.type === 'file' && node.props['aria-label'] === label);
  input.props.onChange({ target: { files: [selected], value: selected.name } });
};

test('unified investigation inherits the registered inventory and conversation boundary', async t => {
  const view = fixture(t, undefined, inventory(pdf, textSource));
  await tick();
  const workspace = () => nodes(view.render()).find(node => node.type === 'MaintenanceInvestigation');
  view.props.comparisonContext = 'conversation-one';
  assert.equal(workspace().key, 'investigation:conversation-one');
  assert.deepEqual(workspace().props.sources, [pdf, textSource]);
  view.props.comparisonContext = 'conversation-two';
  assert.equal(workspace().key, 'investigation:conversation-two');
  view.props.available = false;
  assert.equal(workspace(), undefined);
});

test('loading, empty inventory and a failed refresh are distinct', async t => {
  let fail = false;
  const view = fixture(t, (_, __, get) => {
    if (fail) throw new ApiError(503);
    return get();
  }, inventory());
  assert.match(text(view.render()), /Loading local sources/);
  await tick();
  assert.match(text(view.render()), /No local sources registered/);
  fail = true;
  action(view, 'Refresh source list').props.onClick();
  await tick();
  assert.match(text(view.render()), /Local sources could not be loaded/);
  assert.doesNotMatch(text(view.render()), /No local sources registered|private backend detail/);
  fail = false;
  action(view, 'Retry source list').props.onClick();
  await tick();
  assert.match(text(view.render()), /No local sources registered/);
});

test('ready sources show their reported revision, text size, passage count and format', async t => {
  const view = fixture(t, undefined, inventory(pdf, textSource));
  await tick();
  const page = text(view.render());
  assert.match(page, /manual\.pdfRevision 2 · 3 passagesPDF · Extracted/);
  assert.match(page, /Registered text size: 172 bytes/);
  assert.match(page, /notes\.mdRevision 1 · 1 passageMarkdown · Text available/);
  assert.match(page, /open a citation in the answer/);
  assert.doesNotMatch(page, /Partially extracted|indexed|100%/i);
});

test('partial extraction exposes the reported omissions with no invented coordinates', async t => {
  const view = fixture(t, undefined, inventory({ ...pdf, document: { format: 'pdf', status: 'partial', warnings: [
    'One or more pages had no extractable text. OCR is unavailable.',
    'Some paragraphs or cells could not be indexed without changing their structure.',
  ] } }));
  await tick();
  const page = text(view.render());
  assert.match(page, /Partially extracted.*Extraction details \(2 warnings\)/);
  assert.match(page, /Only the extracted portions/);
  assert.match(page, /One or more pages had no extractable text\. OCR is unavailable/);
  assert.match(page, /Some paragraphs or cells were excluded because extraction would change their structure/);
  assert.doesNotMatch(page, /Page [0-9]+|indexed/i);
});

test('a newly registered partial source can be opened in Chat using its saved ID without another request', async t => {
  const saved = { ...pdf, revision: 1, document: { format: 'pdf', status: 'partial', warnings: ['Images were excluded. OCR is unavailable.'] } };
  const chosen = [];
  const view = fixture(t, (_, options, get) => {
    if (!options.method) return get();
    view.setInventory(inventory(saved, { ...textSource, passages: 0 }));
    return saved;
  }, inventory());
  view.props.onAskSource = id => chosen.push(id);
  await tick();
  assert.equal(action(view, 'Ask about manual.pdf'), undefined);
  choose(view, file());
  await tick();
  assert.match(text(view.render()), /Partially extracted/);
  assert.equal(action(view, 'Ask about notes.md'), undefined);
  const calls = view.calls.length;
  action(view, 'Ask about manual.pdf').props.onClick();
  assert.deepEqual(chosen, [saved.source_id]);
  assert.equal(view.calls.length, calls);
});

test('unsupported uploads are rejected before a request', async t => {
  const view = fixture(t);
  await tick();
  choose(view, file('manual.csv'));
  assert.match(text(view.render()), /Unsupported file format/);
  assert.equal(view.calls.length, 1);
});

for (const [status, detail, expected] of [
  [415, 'The file signature does not match its declared format.', /type or signature/],
  [422, 'The document is malformed or contains unsupported or unsafe content.', /could not be read/],
  [422, 'The document has no supported extractable content. Scanned PDFs require OCR.', /No usable evidence was extracted/],
  [503, 'The local parser for this format is unavailable.', /extractor.*currently unavailable/],
  [422, 'private C:\\files\\trace', /could not be read/],
]) {
  test(`upload failure ${status} renders ${expected} without a saved source or backend detail`, async t => {
    const view = fixture(t, (_, options, get) => {
      if (options.method) throw new ApiError(status, detail);
      return get();
    }, inventory());
    await tick();
    choose(view, file());
    await tick();
    const page = text(view.render());
    assert.match(page, expected);
    assert.match(page, /No local sources registered/);
    assert.doesNotMatch(page, /registered at revision|private|C:\\files/);
    assert.equal(view.revisions(), 0);
  });
}

test('a new import reports only the acknowledged revision and refreshes the inventory', async t => {
  const saved = { ...pdf, revision: 1 };
  const view = fixture(t, (_, options, get) => {
    if (!options.method) return get();
    assert.equal(options.method, 'POST');
    view.setInventory(inventory(saved));
    return saved;
  }, inventory());
  await tick();
  choose(view, file());
  await tick();
  assert.match(text(view.render()), /Source registered at revision 1.*manual\.pdfRevision 1/);
  assert.equal(view.calls.at(-1).url, endpoint);
  assert.equal(view.revisions(), 1);
});

test('replacement sends the expected revision, suppresses duplicate requests and invalidates old citations', async t => {
  let resolve;
  const view = fixture(t, (_, options, get) => options.method ? new Promise(done => { resolve = done; }) : get());
  await tick();
  choose(view, file(), 'Replace manual.pdf');
  choose(view, file(), 'Replace manual.pdf');
  assert.equal(view.calls.length, 2);
  assert.equal(view.calls[1].method, 'PUT');
  assert.equal(view.calls[1].url, `${endpoint}/sources/source%2Fid?filename=manual.pdf&revision=2`);
  assert.match(text(view.render()), /Reading manual\.pdf/);
  assert.doesNotMatch(text(view.render()), /updated to revision/);
  const saved = { ...pdf, revision: 3 };
  view.setInventory(inventory(saved));
  resolve(saved);
  await tick();
  assert.match(text(view.render()), /updated to revision 3.*Citations to revision 2 can no longer be verified/);
  assert.equal(view.calls.at(-1).url, endpoint);
  assert.equal(view.revisions(), 1);
  assert.deepEqual(view.notices, ['changed']);
});

test('an identical replacement keeps its revision and does not invalidate citations', async t => {
  const view = fixture(t, (_, options, get) => options.method ? pdf : get());
  await tick();
  choose(view, file(), 'Replace manual.pdf');
  await tick();
  assert.match(text(view.render()), /still matches revision 2/);
  assert.doesNotMatch(text(view.render()), /no longer be verified|updated to revision/);
  assert.equal(view.revisions(), 0);
  assert.deepEqual(view.notices, []);
});

test('stale replacement reloads the current revision and never reports success', async t => {
  const view = fixture(t, (_, options, get) => {
    if (options.method === 'PUT') {
      view.setInventory(inventory({ ...pdf, revision: 4 }));
      throw new ApiError(409, 'The source has changed. Refresh the corpus and try again.');
    }
    return get();
  });
  await tick();
  choose(view, file(), 'Replace manual.pdf');
  await tick();
  const page = text(view.render());
  assert.match(page, /Check the current revision.*manual\.pdfRevision 4/);
  assert.doesNotMatch(page, /updated to revision|still matches/);
  assert.equal(view.revisions(), 1);
});

test('removal sends the expected revision, updates the inventory and reports confirmed removal', async t => {
  const view = fixture(t, (_, options, get) => {
    if (!options.method) return get();
    assert.equal(options.method, 'DELETE');
    view.setInventory(inventory());
    return { removed: true };
  });
  await tick();
  action(view, 'Remove manual.pdf').props.onClick();
  await tick();
  assert.equal(view.calls[1].url, `${endpoint}/sources/source%2Fid?revision=2`);
  assert.match(text(view.render()), /No local sources registered.*Source removed/);
  assert.equal(view.calls.at(-1).url, endpoint);
  assert.equal(view.revisions(), 1);
});

test('an already removed source shows unavailable and reloads without claiming a successful removal', async t => {
  const view = fixture(t, (_, options, get) => {
    if (options.method === 'DELETE') {
      view.setInventory(inventory());
      throw new ApiError(404);
    }
    return get();
  });
  await tick();
  action(view, 'Remove manual.pdf').props.onClick();
  await tick();
  assert.match(text(view.render()), /No local sources registered.*no longer available/);
  assert.doesNotMatch(text(view.render()), /Source removed/);
});

test('an obsolete list response cannot overwrite a confirmed source update', async t => {
  let obsolete;
  let reads = 0;
  const view = fixture(t, (_, options, get) => {
    if (options.method === 'PUT') {
      const saved = { ...pdf, revision: 3 };
      view.setInventory(inventory(saved));
      return saved;
    }
    if (++reads === 2) {
      return new Promise(resolve => { obsolete = resolve; });
    }
    return get();
  });
  await tick();
  choose(view, file(), 'Replace manual.pdf');
  await tick();
  view.focus();
  await tick();
  assert.equal(view.calls[2].signal.aborted, true);
  obsolete(inventory(pdf));
  await tick();
  assert.match(text(view.render()), /manual\.pdfRevision 3/);
  assert.doesNotMatch(text(view.render()), /manual\.pdfRevision 2/);
});

test('focus rechecks eligibility and a late inventory response cannot replace the latest snapshot', async t => {
  const publications = [];
  const reads = [];
  const view = fixture(t, () => new Promise(resolve => reads.push(resolve)), inventory(pdf),
    rows => publications.push(rows));
  reads[0](inventory(pdf));
  await tick();
  view.focus();
  assert.equal(publications.at(-1), undefined);
  reads[1](inventory({ ...pdf }));
  await tick();
  assert.deepEqual(publications.at(-1), [pdf]);
  view.focus();
  view.focus();
  assert.equal(view.calls[2].signal.aborted, true);
  reads[3]({ ...inventory({ ...pdf }), document_formats: [] });
  await tick();
  assert.deepEqual(publications.at(-1), []);
  reads[2](inventory({ ...pdf }));
  await tick();
  assert.deepEqual(publications.at(-1), []);
});

test('an unconfirmed removal cannot be reported as a success', async t => {
  const view = fixture(t, (_, options, get) => options.method ? { removed: false } : get());
  await tick();
  action(view, 'Remove manual.pdf').props.onClick();
  await tick();
  const page = text(view.render());
  assert.match(page, /change could not be confirmed.*manual\.pdfRevision 2/);
  assert.doesNotMatch(page, /Source removed/);
  assert.equal(view.revisions(), 0);
});

test('an acknowledgement from an aborted mutation cannot replace status for the current context', async t => {
  let resolve;
  const view = fixture(t, (_, options, get) => options.method ? new Promise(done => { resolve = done; }) : get());
  await tick();
  choose(view, file(), 'Replace manual.pdf');
  const signal = view.calls.at(-1).signal;
  view.props.onRevision = () => assert.fail('obsolete mutation dispatched a revision notification');
  view.commit();
  assert.equal(signal.aborted, true);
  resolve({ ...pdf, revision: 3 });
  await tick();
  assert.match(text(view.render()), /manual\.pdfRevision 2/);
  assert.doesNotMatch(text(view.render()), /updated to revision|Reading manual\.pdf/);
  assert.equal(action(view, 'Remove manual.pdf').props.disabled, false);
});

test('workflow context labels exact selected revisions and only offers supported parsers', async t => {
  const view = fixture(t, undefined, { ...inventory(pdf, textSource), document_formats: ['pdf'] });
  await tick();
  view.props.active = true;
  view.props.selection = [pdf.source_id];
  view.props.investigationRetention = 'durable';
  const tree = view.render();
  assert.match(text(tree), /Registered source scope for the next task/);
  assert.match(text(tree), /manual\.pdf \(revision 2\)/);
  assert.match(text(tree), /image attachments are conversation inputs separate from the corpus/);
  assert.match(text(tree), /Unavailable parsers · DOCX, XLSX/);
  assert.equal(nodes(tree).filter(node => node.props.id === 'saved-investigations-entry').length, 1);
  const input = nodes(tree).find(node => node.type === 'input' && node.props.type === 'file');
  assert.equal(input.props.accept, '.txt,.md,.pdf');
});
