const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),ts=require('typescript'),React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
function load(relative,mocks={}){const f=path.resolve(__dirname,relative),m=new Module(f,module);m.filename=f;m.paths=Module._nodeModulePaths(path.dirname(f));const orig=m.require.bind(m);m.require=n=>Object.hasOwn(mocks,n)?mocks[n]:orig(n);m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,f);return m.exports}
const helpers=load('../src/api/capabilities.ts');let state;
const {DocumentsView}=load('../src/components/documents/DocumentsView.tsx',{'../../api/capabilities':helpers,'../../context/WorkbenchContext':{useWorkbench:()=>state},'./DropZone':{DropZone:()=>React.createElement('div',null,'UPLOAD CONTROL')},'./DocumentList':{DocumentList:()=>null},'./DocumentDetailModal':{DocumentDetailModal:()=>null},'../../api/documents':{}});
test('blocked document capability does not present indexing controls or a false empty index',()=>{state={capabilities:{capabilities:{document_rag:{state:'blocked',reason:'protected_document_storage_unverified'}}},documents:[],isDocsLoading:false};const html=renderToStaticMarkup(React.createElement(DocumentsView));assert.match(html,/blocked/);assert.match(html,/No documents can be indexed or searched/);assert.doesNotMatch(html,/UPLOAD CONTROL|Indexed Documents/)});
test('unknown status also fails closed',()=>{state={capabilities:null,documents:[],isDocsLoading:false};const html=renderToStaticMarkup(React.createElement(DocumentsView));assert.match(html,/unknown/);assert.doesNotMatch(html,/UPLOAD CONTROL/)});
test('document listing error is visible and cannot appear as an empty successful list',()=>{state={capabilities:{capabilities:{document_rag:{state:'available'}}},documents:[],isDocsLoading:false,documentsError:'Document listing is unavailable.',refreshDocuments(){}};const html=renderToStaticMarkup(React.createElement(DocumentsView));assert.match(html,/role="alert"/);assert.match(html,/Document listing is unavailable/);assert.doesNotMatch(html,/UPLOAD CONTROL|Indexed Documents|No Documents Indexed/)});

test('request-scoped file analysis is discoverable while indexing is blocked', () => {
  state = { capabilities: { text_file_understanding: true,
    capabilities: { document_rag: { state: 'blocked', reason: 'protected_document_storage_unverified' } } },
  documents: [] };
  const html = renderToStaticMarkup(React.createElement(DocumentsView));
  assert.match(html, /TXT, CSV or JSON/);
  assert.match(html, /request-scoped/);
  assert.match(html, /Open Chat to attach a file/);
  assert.doesNotMatch(html, /UPLOAD CONTROL|Indexed Documents/);
});

test('the Documents attachment action only opens Chat and offers no local registration in standard mode', () => {
  const calls = [];
  state = { capabilities: { text_file_understanding: true,
    capabilities: { document_rag: { state: 'blocked', reason: 'protected_document_storage_unverified' } } },
    documents: [], isDocsLoading: false, setActiveTab: tab => calls.push(tab) };
  const { DocumentsView: View } = load('../src/components/documents/DocumentsView.tsx', {
    react: { ...React, useState: value => [value, () => {}] }, '../../api/capabilities': helpers,
    '../../context/WorkbenchContext': { useWorkbench: () => state }, './DropZone': {}, './DocumentList': {},
    './DocumentDetailModal': {}, '../../api/documents': {},
  });
  function find(node) {
    if (Array.isArray(node)) return node.map(find).find(Boolean);
    if (node?.type === 'button' && node.props.children === 'Open Chat to attach a file') return node;
    return node?.props && find(node.props.children);
  }
  const tree = View();
  assert.deepEqual(calls, []);
  find(tree).props.onClick();
  assert.deepEqual(calls, ['chat']);
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Registered local sources.*local development profile/);
  assert.doesNotMatch(html, /Open Chat for local sources|type="file"/);
});

test('capability and library loading are distinct from a verified empty library', () => {
  state = { capabilities: null, isCheckingHealth: true, documents: [] };
  assert.match(renderToStaticMarkup(React.createElement(DocumentsView)), /Checking file analysis availability/);
  state = { capabilities: { capabilities: { document_rag: { state: 'available' } } },
    isDocsLoading: true, documents: [] };
  const html = renderToStaticMarkup(React.createElement(DocumentsView));
  assert.match(html, /Loading the document library/);
  assert.doesNotMatch(html, /UPLOAD CONTROL|Indexed Documents/);
});

test('local knowledge discards a superseded source list and uses advertised extractors', async t => {
  const slots = [];
  const pending = [];
  let cursor = 0;
  let focus;
  let setup;
  const windowBefore = global.window;
  const broadcastBefore = global.BroadcastChannel;
  global.window = { addEventListener: (_, fn) => { focus = fn; }, removeEventListener() {} };
  global.BroadcastChannel = undefined;
  let cleanup;
  t.after(() => {
    cleanup?.();
    global.window = windowBefore;
    global.BroadcastChannel = broadcastBefore;
  });
  const jsx = (type, props) => ({ type, props });
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = value; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useCallback(callback) { return slots[cursor++] ??= callback; },
    useEffect(effect) { setup ??= effect; },
  };
  const { LocalKnowledgePanel } = load('../src/components/chat/LocalKnowledgePanel.tsx', {
    react: hooks, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '../../api/client': { apiRequest: (_, { signal }) => new Promise(resolve => pending.push({ signal, resolve })) },
    './DocumentComparison': { DocumentComparison: 'DocumentComparison' },
    './MaintenanceInvestigation': { MaintenanceInvestigation: 'MaintenanceInvestigation' },
  });
  const props = { available: true, active: false, selection: null, onRevision() {} };
  const render = () => { cursor = 0; return LocalKnowledgePanel(props); };
  const flatten = node => Array.isArray(node) ? node.map(flatten).join('') :
    node && typeof node === 'object' ? flatten(node.props.children) : String(node ?? '');
  render();
  cleanup = setup();
  focus();
  assert.equal(pending[0].signal.aborted, true);
  pending[1].resolve({ document_formats: ['pdf'], sources: [{ source_id: 'new', revision: 2,
    label: 'new.pdf', passages: 2, document: { format: 'pdf', status: 'partial', warnings: [] } }] });
  await new Promise(setImmediate);
  pending[0].resolve({ document_formats: ['xlsx'], sources: [{ source_id: 'old', label: 'old.xlsx' }] });
  await new Promise(setImmediate);
  const view = flatten(render());
  assert.match(view, /Import formats · TXT, MD, PDF\./);
  assert.match(view, /new.pdf.*Revision 2.*Partially extracted/);
  assert.match(view, /Unavailable parsers · DOCX, XLSX/);
  assert.doesNotMatch(view, /old\.xlsx|Indexed/);
});
