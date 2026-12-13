// Deterministic hook harness exercising production ChatView handlers, not React DOM.
const {test}=require('node:test'), assert=require('node:assert/strict'), fs=require('fs'), path=require('path'), Module=require('module'), ts=require('typescript');
let slots, cursor, requests, effects, textBlocked=false, textModel='fake', authRefreshes=0;
const React={createElement:(type,props,...children)=>({type,props:{...props,children}}),useState(initial){let i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],v=>{slots[i]=typeof v==='function'?v(slots[i]):v}]},useRef(initial){let i=cursor++;return slots[i]??=( {current:initial} )},useCallback(f){cursor++;return f},useEffect(effect){cursor++;effects.push(effect)}};
function MessageList(){} function ChatInput(){} function ChatHistorySidebar(){}
function LocalKnowledgePanel(){}
let createImpl=async()=>({session_id:'created-server-id'});
let visionModel = 'ollama/vision:7b';
let localMode = false;
let localOffline = false;
let localKnowledgeAvailable = false;
let historyImpl = async () => ({id:'server-session',title:'Conversation',messages:[]});
const api={createSession:signal=>createImpl(signal),fetchSessions:async()=>({count:0}),streamChat(payload,callbacks,signal){let resolve;let p=new Promise(r=>resolve=r);requests.push({payload,callbacks,signal,resolve});return p},guardChatCallbacks(callbacks,active){return new Proxy(callbacks,{get:(t,p)=>(...a)=>{if(active())t[p](...a)}})}};
api.fetchLocalImages = async () => ({images: []});
const defaultWorkflowPreview = async payload => ({
  objective: payload.message, sources: [], images: [], steps: ['Review source evidence', 'Prepare a draft for review'],
  output: 'XLSX draft', question: null, sources_to_choose: false, token: 'a'.repeat(64),
});
api.previewLocalWorkflow = defaultWorkflowPreview;
api.streamChatMultimodal = api.streamChat;
api.streamChatTextFile = (file, session_id, model, message, callbacks, signal, range) =>
  api.streamChat({ file, session_id, model, message, range }, callbacks, signal);
api.streamChatTextFiles = (batch, session_id, model, message, callbacks, signal, range) =>
  api.streamChat({ batch, session_id, model, message, range }, callbacks, signal);
const chatFile=path.resolve(__dirname,'../src/api/chat.ts');
const chatOut=ts.transpileModule(fs.readFileSync(chatFile,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
const chatMod=new Module(chatFile,module);chatMod.filename=chatFile;chatMod.paths=Module._nodeModulePaths(path.dirname(chatFile));const chatRequire=chatMod.require.bind(chatMod);chatMod.require=n=>n==='./client'?{}:chatRequire(n);chatMod._compile(chatOut,chatFile);
api.guardChatCallbacks=chatMod.exports.guardChatCallbacks;
const localTurnsFile=path.resolve(__dirname,'../src/components/chat/localTurns.ts');
const localTurnsMod=new Module(localTurnsFile,module);
localTurnsMod._compile(ts.transpileModule(fs.readFileSync(localTurnsFile,'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS},
}).outputText,localTurnsFile);
const mocks={react:React,'./MessageList':{MessageList},'./ChatInput':{ChatInput},'./ChatHistorySidebar':{ChatHistorySidebar,loadSession:async()=>({id:'server-session',title:'Conversation',messages:[]})},'../../context/AuthContext':{useAuth:()=>({user:{id:'a'},refreshUser:async()=>{authRefreshes++;}})},'../../api/chat':api,'../../context/WorkbenchContext':{useWorkbench:()=>({selectedModel:textModel,selectedVisionModel:visionModel,addToast(){},capabilities:{text_file_understanding:true},isCheckingHealth:false})},'../../api/capabilities':{capabilityFor:()=>({state:'available'}),chatDisabled:(_report,image)=>image?false:textBlocked,describeCapability:()=>'',permitsCapability:()=>false},'../../api/tasks':{},'lucide-react':{Clock:()=>null,Plus:()=>null}};
mocks['./localTurns']=localTurnsMod.exports;
mocks['./LocalKnowledgePanel']={LocalKnowledgePanel};
function LocalWorkflowSetup() {}
mocks['./LocalWorkflowSetup'] = { LocalWorkflowSetup };
mocks['./LocalWorkflowActivity'] = { LocalWorkflowActivity: () => null };
mocks['./WorkflowTemplates'] = { WorkflowTemplates: () => null };
function LocalDraftPanel(){}
mocks['./LocalDraftPanel']={LocalDraftPanel};
mocks['../../api/workflows']={workflowRequestMessage: (_error, fallback) => fallback};
function WorkflowClarification(){}
mocks['./WorkflowClarification']={WorkflowClarification};
mocks['./ChatHistorySidebar'].loadSession = id => historyImpl(id);
const mockWorkbench = mocks['../../context/WorkbenchContext'].useWorkbench;
mocks['../../context/WorkbenchContext'].useWorkbench = () => {
  const state = mockWorkbench();
  return localMode ? { ...state, runProfile: 'local_dev',
    capabilities: localOffline ? null : { run_profile: 'local_dev',
      local_knowledge: localKnowledgeAvailable ? { available: true, mode: 'bounded_lexical' } : undefined } } : state;
};
mocks['../../api/client'] = { sessionFetch: (...args) => fetch(...args) };
const file=path.resolve(__dirname,'../src/components/chat/ChatView.tsx');const out=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,esModuleInterop:true}}).outputText;const mod=new Module(file,module);mod.filename=file;mod.paths=Module._nodeModulePaths(path.dirname(file));let orig=mod.require.bind(mod);mod.require=n=>Object.hasOwn(mocks,n)?mocks[n]:orig(n);mod._compile(out,file);
function render(){cursor=0;effects=[];return mod.exports.ChatView()} function find(n,t){if(!n||typeof n!=='object')return;if(n.type===t)return n;for(let c of n.props?.children||[]){let x=find(c,t);if(x)return x}} function parts(){let tree=render();return {tree,input:find(tree,ChatInput).props,list:find(tree,MessageList).props,sidebar:find(tree,ChatHistorySidebar)?.props}} function setup(){slots=[];requests=[];parts();slots[3]='server-session';return parts()}
function button(node, label) {
  if (Array.isArray(node)) return node.map(child => button(child, label)).find(Boolean);
  if (node?.type === 'button' && (node.props.children.includes(label) || node.props.title === label)) return node.props;
  return node?.props ? button(node.props.children, label) : undefined;
}
function openHistory(tree) {
  const localSetup = find(tree, LocalWorkflowSetup);
  if (localSetup) localSetup.props.onHistory('conversations');
  else button(tree, 'Open Chat History').onClick();
}
test('only local development Chat mounts the conversation draft panel', () => {
  try {
    localMode = false;
    assert.equal(find(setup().tree, LocalDraftPanel), undefined);
    localMode = true;
    assert.equal(find(setup().tree, LocalDraftPanel).props.sessionId, 'server-session');
  } finally {
    localMode = false;
  }
});

function evidencePair(id) {
  return [{ id, role: 'user', content: `Question ${id}`, localTurn: { state: 'completed', assistant_id: `reply-${id}` } },
    { id: `reply-${id}`, role: 'assistant', content: 'Recorded evidence',
      localKnowledge: { state: 'grounded', citations: [] } }];
}

test('chat sends draft intent with the selected conversation evidence and restores the completed draft turn', async (t) => {
  localMode = localKnowledgeAvailable = true;
  const previousDocument = global.document;
  t.after(() => {
    localMode = localKnowledgeAvailable = false;
    historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [] });
    global.document = previousDocument;
  });
  const initial = setup();
  openHistory(initial.tree);
  parts().sidebar.onSelectSession({ id: 'server-session', title: 'Conversation',
    messages: [...evidencePair('first-evidence'), ...evidencePair('second-evidence')] });
  let focused = false;
  const panel = { open: false, querySelector: () => ({ focus: () => { focused = true; } }) };
  global.document = { getElementById: id => id === 'local-draft-panel' ? panel : null };
  find(parts().tree, LocalKnowledgePanel).props.onInventory(['policy-a']);
  find(parts().tree, LocalKnowledgePanel).props.setActive(true);
  const action = parts().list.renderDraftEvidenceAction;
  assert.equal(action('first-evidence'), null);
  action('reply-first-evidence').props.onClick();
  action('reply-first-evidence').props.onClick();
  action('reply-second-evidence').props.onClick();
  assert.deepEqual(find(parts().tree, LocalDraftPanel).props.selected, ['first-evidence', 'second-evidence']);
  assert.equal(panel.open && focused, true);
  assert.equal(requests.length, 0);
  await parts().input.onSendMessage('Create an XLSX comparison.');
  assert.equal(requests.length, 0);
  button(parts().tree, 'Start workflow').onClick();
  const [request] = requests;
  assert.equal(request.payload.message, 'Create an XLSX comparison.');
  assert.deepEqual(request.payload.draft_turn_ids, ['first-evidence', 'second-evidence']);
  assert.equal(request.payload.knowledge_source_ids, undefined);
  assert.equal(request.payload.workflow_preview, 'a'.repeat(64));
  historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [{
    id: 'draft-reply', role: 'assistant', content: 'Your evidence draft is ready to review in the Drafts panel.',
  }] });
  request.callbacks.onAgentStatus('drafting');
  request.callbacks.onDone('server-session', 'fake');
  request.resolve();
  await new Promise(setImmediate);
  assert.equal(parts().list.messages[0].id, 'draft-reply');
});

test('stale selected draft evidence blocks only dependent submissions and never falls back silently', async t => {
  localHarness(t);
  localKnowledgeAvailable = true;
  t.after(() => { localKnowledgeAvailable = false; });
  openHistory(parts().tree);
  const saved = evidencePair('source-turn');
  parts().sidebar.onSelectSession({ id: 'server-session', title: 'Conversation', messages: saved });
  find(parts().tree, LocalDraftPanel).props.onSelection(['source-turn']);
  assert.equal(parts().input.canSubmitMessage('Create a DOCX report.'), true);
  await parts().input.onSendMessage('Create a DOCX report.');
  assert.equal(button(parts().tree, 'Start workflow').disabled, false);
  historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [
    saved[0], { ...saved[1], withheld: true, localKnowledge: { state: 'unavailable', citations: [] } },
  ] });
  find(parts().tree, LocalKnowledgePanel).props.onRevision();
  assert.equal(parts().list.renderDraftEvidenceAction('reply-source-turn'), null);
  assert.equal(button(parts().tree, 'Start workflow').disabled, true);
  button(parts().tree, 'Dismiss preview').onClick();
  assert.equal(parts().input.canSubmitMessage('Create a DOCX report.'), false);
  assert.equal(parts().input.canSubmitMessage('Hello'), true);
  await parts().input.onSendMessage('Create a DOCX report.');
  assert.equal(requests.length, 0);
  await new Promise(setImmediate);
  assert.deepEqual(find(parts().tree, LocalDraftPanel).props.selected, ['source-turn']);
  parts().input.onClearSession();
  assert.equal(parts().list.renderDraftEvidenceAction, undefined);
});

for (const phase of ['preview', 'submission']) {
  test(`L31.2 reconciles a cross-session stale evidence rejection during ${phase}`, async t => {
    const savedPreview = api.previewLocalWorkflow;
    const savedDocument = global.document;
    const view = localHarness(t);
    t.after(() => {
      api.previewLocalWorkflow = savedPreview;
      global.document = savedDocument;
    });
    openHistory(view.tree);
    const [turn, reply] = evidencePair('old-turn');
    parts().sidebar.onSelectSession({ id: 'server-session', title: 'Original', messages: [turn, reply] });
    let focused = 0;
    const panel = { open: false, querySelector: () => ({ focus: () => focused++ }) };
    global.document = { getElementById: id => id === 'local-draft-panel' ? panel : null };
    parts().list.renderDraftEvidenceAction(reply.id).props.onClick();
    let historyReads = 0;
    historyImpl = async () => {
      historyReads++;
      return { id: 'server-session', title: 'Original', messages: [turn,
        { ...reply, content: '', withheld: true, localKnowledge: { state: 'unavailable', citations: [] } }] };
    };
    if (phase === 'preview') api.previewLocalWorkflow = async () => {
      throw Object.assign(new Error('private server detail'), { status: 409, code: 'LOCAL_DRAFT_EVIDENCE' });
    };
    await parts().input.onSendMessage('Create a DOCX report.');
    if (phase === 'submission') {
      button(parts().tree, 'Start workflow').onClick();
      assert.deepEqual(requests[0].payload.draft_turn_ids, ['old-turn']);
      requests[0].callbacks.onError('private server detail', { status: 409, code: 'LOCAL_DRAFT_EVIDENCE' });
      requests[0].resolve();
    }
    await new Promise(setImmediate);
    assert.equal(historyReads, 1);
    assert.equal(requests.length, phase === 'submission' ? 1 : 0);
    let state = parts();
    assert.match(JSON.stringify(state.tree), /server could not verify current evidence/);
    assert.doesNotMatch(JSON.stringify(state.tree), /private server detail|Resend same attempt|Saved recovery information for this attempt/);
    assert.equal(state.list.renderDraftEvidenceAction(reply.id), null);
    assert.deepEqual(find(state.tree, LocalDraftPanel).props.selected, ['old-turn']);
    button(state.tree, 'Review evidence in Drafts').onClick();
    state = parts();
    assert.equal(panel.open, true);
    assert.equal(focused, 2);
    assert.equal(state.input.canSubmitMessage('Create a DOCX report.'), false);
    assert.equal(state.input.canSubmitMessage('Hello'), true);
  });
}

test('L31.2 an old selection action and late evidence refresh cannot affect the newly opened conversation', async t => {
  const view = localHarness(t);
  openHistory(view.tree);
  const original = evidencePair('old-turn');
  parts().sidebar.onSelectSession({ id: 'server-session', title: 'Original', messages: original });
  const lateSelection = parts().list.renderDraftEvidenceAction('reply-old-turn').props.onClick;
  let finishRead;
  historyImpl = () => new Promise(resolve => { finishRead = resolve; });
  find(parts().tree, LocalKnowledgePanel).props.onRevision();
  const fresh = evidencePair('new-turn');
  parts().sidebar.onSelectSession({ id: 'new-session', title: 'New', messages: fresh });
  lateSelection();
  finishRead({ id: 'server-session', title: 'Original', messages: original });
  await new Promise(setImmediate);
  const state = parts();
  assert.deepEqual(state.list.messages.map(message => message.id), ['new-turn', 'reply-new-turn']);
  assert.deepEqual(find(state.tree, LocalDraftPanel).props.selected, []);
  assert.equal(state.list.renderDraftEvidenceAction('reply-old-turn'), null);
  assert.equal(requests.length, 0);
});

test('L31.2 a source notification arriving during preview refreshes history and blocks its stale token', async t => {
  const savedPreview = api.previewLocalWorkflow;
  t.after(() => { api.previewLocalWorkflow = savedPreview; });
  const view = localHarness(t);
  openHistory(view.tree);
  const [turn, reply] = evidencePair('old-turn');
  parts().sidebar.onSelectSession({ id: 'server-session', title: 'Original', messages: [turn, reply] });
  find(parts().tree, LocalDraftPanel).props.onSelection([turn.id]);
  let finishPreview;
  api.previewLocalWorkflow = () => new Promise(resolve => { finishPreview = resolve; });
  const pending = parts().input.onSendMessage('Create a DOCX report.');
  let historyReads = 0;
  historyImpl = async () => {
    historyReads++;
    return { id: 'server-session', title: 'Original', messages: [turn,
      { ...reply, withheld: true, localKnowledge: { state: 'unavailable', citations: [] } }] };
  };
  find(parts().tree, LocalKnowledgePanel).props.onRevision();
  assert.equal(historyReads, 0);
  finishPreview(await defaultWorkflowPreview({ message: 'Create a DOCX report.' }));
  await pending;
  assert.equal(historyReads, 1);
  assert.equal(button(parts().tree, 'Start workflow').disabled, true);
  assert.equal(requests.length, 0);
});

test('L31.2 selecting answers in Chat enforces the shared five-turn limit', t => {
  const previousDocument = global.document;
  t.after(() => { global.document = previousDocument; });
  global.document = { getElementById: () => null };
  const view = localHarness(t);
  openHistory(view.tree);
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  parts().sidebar.onSelectSession({ id: 'server-session', title: 'Original', messages: ids.flatMap(evidencePair) });
  for (const id of ids) parts().list.renderDraftEvidenceAction(`reply-${id}`).props.onClick();
  assert.deepEqual(find(parts().tree, LocalDraftPanel).props.selected, ids.slice(0, 5));
  assert.equal(requests.length, 0);
});
test('a stale server preview requires renewed review of the same selected sources', async t => {
  localMode = localKnowledgeAvailable = true;
  let previews = 0;
  api.previewLocalWorkflow = async command => {
    assert.deepEqual(command.knowledge_source_ids, ['policy-a', 'policy-b']);
    return {
      ...await defaultWorkflowPreview(command), output: 'Chat answer',
      sources: [{ label: 'Policy A', revision: ++previews }, { label: 'Policy B', revision: 1 }],
      token: String(previews).repeat(64),
    };
  };
  t.after(() => {
    localMode = localKnowledgeAvailable = false;
    api.previewLocalWorkflow = defaultWorkflowPreview;
  });
  const panel = find(setup().tree, LocalKnowledgePanel).props;
  panel.onInventory(['policy-a', 'policy-b']);
  panel.setActive(true);
  panel.setSelection(['policy-a', 'policy-b']);
  await parts().input.onSendMessage('Compare requirements in these two policy documents.');
  assert.equal(requests.length, 0);
  button(parts().tree, 'Start workflow').onClick();
  const first = requests[0];
  first.callbacks.onError('The sources changed.', { status: 409, code: 'LOCAL_WORKFLOW_PREVIEW_CHANGED' });
  first.resolve();
  await new Promise(setImmediate);
  assert.equal(button(parts().tree, 'Start workflow'), undefined);
  button(parts().tree, 'Review updated inputs').onClick();
  await new Promise(setImmediate);
  button(parts().tree, 'Start workflow').onClick();
  const second = requests[1];
  assert.equal(first.payload.turn_id, second.payload.turn_id);
  assert.equal(second.payload.workflow_preview, '2'.repeat(64));
  second.callbacks.onDone('server-session', 'fake');
  second.resolve();
  await new Promise(setImmediate);
});
test('conversational refinement sends the selected revision without unrelated knowledge scope', async t => {
  localMode = localKnowledgeAvailable = true;
  t.after(() => {
    localMode = localKnowledgeAvailable = false;
    historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [] });
  });
  const initial = setup().tree;
  find(initial, LocalKnowledgePanel).props.setActive(true);
  find(initial, LocalKnowledgePanel).props.setSelection(['unrelated-source']);
  const target = { id: 'selected-draft', revision: 3 };
  find(initial, LocalDraftPanel).props.onDraftTarget(target);
  const submission = parts().input.onSendMessage('Make it shorter.');
  const [request] = requests;
  assert.deepEqual(request.payload.draft_target, target);
  assert.equal(request.payload.message, 'Make it shorter.');
  assert.equal(request.payload.knowledge_source_ids, undefined);
  assert.equal(request.payload.workflow_preview, undefined);
  historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [{
    id: request.payload.turn_id, role: 'user', content: request.payload.message,
    localTurn: { state: 'completed', attempt: 1, model: 'fake', draft_target: target },
  }] });
  request.callbacks.onAgentStatus('drafting');
  request.callbacks.onDone('server-session', 'fake');
  request.resolve();
  await submission;
  assert.equal(find(parts().tree, LocalDraftPanel).props.reviewTurnId, request.payload.turn_id);
});
test('chat reconciles a previewed comparison into a same-turn clarification and evidence answer', async t => {
  localMode = localKnowledgeAvailable = true;
  api.previewLocalWorkflow = async command => ({
    ...await defaultWorkflowPreview(command), output: 'Chat answer', question: 'What should I compare or report?',
  });
  const continuations = [];
  api.streamLocalClarification = (command, reply, callbacks, signal) => {
    continuations.push({ command, reply });
    return api.streamChat(command, callbacks, signal);
  };
  t.after(() => {
    localMode = localKnowledgeAvailable = false;
    api.previewLocalWorkflow = defaultWorkflowPreview;
    delete api.streamLocalClarification;
    historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [] });
  });
  const initial = setup();
  await initial.input.onSendMessage('Compare these two policy documents.');
  assert.equal(requests.length, 0);
  button(parts().tree, 'Continue to clarification').onClick();
  const first = requests[0];
  const userMessage = {
    id: first.payload.turn_id, role: 'user', content: first.payload.message,
    localTurn: {
      state: 'waiting_clarification', attempt: 1, model: 'fake', plan_revision: 1,
      clarification: { revision: 1, count: 1, uses_image: false, question: 'What should I compare or report?',
        options: [{ id: 'requirements', label: 'Requirements' }] },
    },
  };
  historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [userMessage] });
  first.callbacks.onDone('server-session', 'fake');
  first.resolve();
  await new Promise(setImmediate);
  const clarify = find(parts().tree, WorkflowClarification).props;
  assert.equal(clarify.clarification.revision, 1);
  assert.equal(requests.length, 1);
  clarify.resume(['requirements']);
  assert.deepEqual(continuations.map(({ command, reply }) => [command.turn_id, command.attempt, reply]), [
    [first.payload.turn_id, 1, { revision: 1, selection: ['requirements'], usesImage: false }],
  ]);
  const continued = requests[1];
  continued.callbacks.onAgentStatus('retrieving_evidence');
  assert.equal(parts().list.messages.at(-1).localAgentStatus, 'retrieving_evidence');
  historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [
    { ...userMessage, localTurn: { state: 'completed', attempt: 1, assistant_id: 'grounded-answer' } },
    { id: 'grounded-answer', role: 'assistant', content: 'Cited answer',
      localKnowledge: { state: 'grounded', citations: [] } },
  ] });
  continued.callbacks.onDone('server-session', 'fake');
  continued.resolve();
  await new Promise(setImmediate);
  assert.equal(find(parts().tree, WorkflowClarification), undefined);
  assert.equal(parts().list.messages.at(-1).content, 'Cited answer');
  assert.equal(requests.length, 2);
});
test('chat adds an uploaded file to the paused turn and continues only after confirmation', async t => {
  localMode = localKnowledgeAvailable = true;
  const uploaded = [];
  const continuations = [];
  api.previewLocalWorkflow = async command => ({ ...await defaultWorkflowPreview(command), question: 'Which documents?' });
  api.uploadClarificationAttachment = async (turn, revision, kind, file, signal) => {
    uploaded.push({ turn, revision, kind, file, signal });
    if (uploaded.length === 1) throw new Error('The upload connection was lost.');
    return { turn: { ...paused.localTurn, plan_revision: 2, clarification: {
      ...paused.localTurn.clarification, revision: 2, options: [
        ...paused.localTurn.clarification.options, { id: 'second', label: file.name },
      ],
    } } };
  };
  api.streamLocalClarification = (command, reply, callbacks, signal) => {
    continuations.push({ command, reply });
    return api.streamChat(command, callbacks, signal);
  };
  t.after(() => {
    localMode = localKnowledgeAvailable = false;
    api.previewLocalWorkflow = defaultWorkflowPreview;
    delete api.streamLocalClarification;
    delete api.uploadClarificationAttachment;
    historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [] });
  });
  await setup().input.onSendMessage('Compare these maintenance documents and prepare a cited report.');
  button(parts().tree, 'Continue to clarification').onClick();
  const first = requests[0];
  const paused = {
    id: first.payload.turn_id, role: 'user', content: first.payload.message,
    localTurn: {
      model: 'fake', attempt: 1, plan_revision: 1, state: 'waiting_clarification',
      clarification: { reason: 'sources', revision: 1, count: 2, question: 'Which documents?', uses_image: false,
        options: [{ id: 'first', label: 'First document' }] },
    },
  };
  historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [paused] });
  first.callbacks.onDone('server-session', 'fake');
  first.resolve();
  await new Promise(setImmediate);
  const clarification = () => find(parts().tree, WorkflowClarification).props;
  const file = { name: 'Limits.pdf' };
  clarification().upload(file);
  await new Promise(setImmediate);
  assert.match(clarification().uploadError, /could not be uploaded/);
  clarification().retryUpload();
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  assert.equal(uploaded.length, 2);
  assert.deepEqual(uploaded.map(item => [item.turn.turn_id, item.revision, item.kind, item.file]), [
    [paused.id, 1, 'document', file], [paused.id, 1, 'document', file],
  ]);
  assert.equal(clarification().clarification.options.at(-1).label, 'Limits.pdf');
  clarification().resume(['first', 'second']);
  assert.deepEqual(continuations.map(({ command, reply }) => [command.turn_id, command.attempt, reply]), [
    [paused.id, 1, { revision: 2, selection: ['first', 'second'], usesImage: false }],
  ]);
  requests[1].resolve();
});

test('a second submission from the same render cannot replace the active stream', async () => {
  const { input } = setup();
  const first = input.onSendMessage('First question');
  const duplicate = input.onSendMessage('First question');
  const submittedCount = requests.length;
  requests[0].callbacks.onDelta('First answer');
  requests[0].callbacks.onDone('server-session', 'fake');
  requests.forEach(request => request.resolve());
  await Promise.all([first, duplicate]);

  assert.equal(submittedCount, 1);
  assert.deepEqual(parts().list.messages.map(message => message.content), ['First question', 'First answer']);
  assert.equal(parts().input.isStreaming, false);

  const next = parts().input.onSendMessage('Next question');
  assert.equal(requests.length, 2);
  requests[1].callbacks.onDone('server-session', 'fake');
  requests[1].resolve();
  await next;
});

test('local knowledge opt-in routes the question and displays only reconciled evidence', async (t) => {
  localMode = localKnowledgeAvailable = true;
  historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [
    { id: 'owned-answer', role: 'assistant', content: 'Verified answer', localKnowledge: { state: 'grounded', citations: [] } },
  ] });
  t.after(() => {
    localMode = localKnowledgeAvailable = false;
    historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [] });
  });
  const view = setup();
  const panel = find(view.tree, LocalKnowledgePanel).props;
  assert.equal(panel.active, false);
  panel.onInventory(['first-source', 'second-source']);
  panel.setActive(true);
  panel.setSelection([]);
  await parts().input.onSendMessage('What is the operating pressure?');
  assert.equal(requests.length, 0);
  panel.setSelection(['first-source', 'second-source']);
  const pending = parts().input.onSendMessage('From the manual in local sources, what is the operating limit?');
  assert.equal(requests[0].payload.message, 'According to my local sources, From the manual in local sources, what is the operating limit?');
  assert.deepEqual(requests[0].payload.knowledge_source_ids, ['first-source', 'second-source']);
  requests[0].resolve();
  await pending;
  assert.equal(parts().list.messages[0].localKnowledge.state, 'grounded');
  localKnowledgeAvailable = false;
  await parts().input.onSendMessage('What about the compressor?');
  assert.equal(requests.length, 1);
});

test('asking from a registered source focuses the current composer without submitting', async t => {
  localMode = localKnowledgeAvailable = true;
  const oldDocument = global.document;
  let focused = 0;
  global.document = { ...oldDocument, getElementById: id => id === 'chat-input-textarea' ? { focus: () => { focused++; } } : null };
  t.after(() => { localMode = localKnowledgeAvailable = false; global.document = oldDocument; });
  find(setup().tree, LocalKnowledgePanel).props.onInventory(['manual']);
  find(parts().tree, LocalKnowledgePanel).props.onAskSource('manual');
  assert.equal(focused, 1);
  assert.equal(requests.length, 0);
  const selected = find(parts().tree, LocalKnowledgePanel).props;
  assert.equal(selected.active, true);
  assert.deepEqual(selected.selection, ['manual']);
  const pending = parts().input.onSendMessage('What pressure is supported?');
  assert.deepEqual(requests[0].payload.knowledge_source_ids, ['manual']);
  requests[0].resolve();
  await pending;
  selected.onInventory([]);
  const unavailable = parts();
  assert.equal(unavailable.input.canSubmitMessage('What about pressure?'), false);
  await unavailable.input.onSendMessage('What about pressure?');
  assert.equal(requests.length, 1);
  find(unavailable.tree, LocalKnowledgePanel).props.setActive(false);
  assert.equal(parts().input.canSubmitMessage('General question'), true);
});

test('a source change withholds old evidence immediately and rejects a superseded history response', async t => {
  localMode = localKnowledgeAvailable = true;
  t.after(() => {
    localMode = localKnowledgeAvailable = false;
    historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [] });
  });
  const reads = [];
  const initial = setup();
  openHistory(initial.tree);
  const message = { id: 'answer', role: 'assistant', content: 'Old source excerpt',
    localKnowledge: { state: 'grounded', citations: [] } };
  parts().sidebar.onSelectSession({ id: 'server-session', title: 'Conversation', messages: [message] });
  historyImpl = () => new Promise(resolve => reads.push(resolve));
  const change = find(parts().tree, LocalKnowledgePanel).props.onRevision;
  change();
  assert.equal(parts().list.messages[0].withheld, true);
  assert.equal(parts().list.messages[0].content, '');
  change();
  reads[1]({ id: 'server-session', title: 'Conversation', messages: [{ ...message, content: '', withheld: true,
    localKnowledge: { state: 'unavailable', citations: [] } }] });
  await new Promise(setImmediate);
  reads[0]({ id: 'server-session', title: 'Conversation', messages: [message] });
  await new Promise(setImmediate);
  assert.equal(parts().list.messages[0].withheld, true);
  assert.equal(parts().list.messages[0].content, '');
  assert.equal(requests.length, 0);
});

test('retry rebuilds the original source selection from history and blocks stale scopes', () => {
  const turn = { id: 'existing-turn', content: 'What is the pressure?', localTurn: {
    state: 'cancelled', attempt: 1, model: 'ollama/test',
    knowledge_scope: { mode: 'selected', sources: [{ source_id: 'original', revision: 4 }] },
  } };
  const retry = localTurnsMod.exports.retryLocalSubmission;
  assert.deepEqual(retry('owned-session', turn), {
    session_id: 'owned-session', turn_id: 'existing-turn', attempt: 2, model: 'ollama/test',
    message: 'What is the pressure?', knowledge_source_ids: ['original'],
  });
  turn.localTurn.knowledge_scope_stale = true;
  assert.equal(retry('owned-session', turn), null);
});

test('workflow history opens the relevant draft and starts a reused task only after preview confirmation', async t => {
  localMode = true;
  const first = { id: 'original-task', role: 'user', content: 'Compare two documents.',
    localTurn: { state: 'completed', model: 'fake', attempt: 1, assistant_id: 'original-evidence' } };
  const evidence = { id: 'original-evidence', role: 'assistant', content: 'Source-backed answer' };
  const last = { id: 'later-task', role: 'user', content: 'Create a summary.',
    localTurn: { state: 'completed', model: 'fake', attempt: 1 } };
  historyImpl = async id => ({ id, title: 'Conversation', messages: [first, evidence, last] });
  t.after(() => {
    localMode = false;
    historyImpl = async () => ({ id: 'server-session', title: 'Conversation', messages: [] });
  });
  setup();
  openHistory(parts().tree);
  const workflows = parts().sidebar.workflows;
  const signal = new AbortController().signal;
  await workflows.onOpen({ session_id: 'old-conversation', id: first.id, attempt: 1, plan_revision: null }, 'draft', signal, 'exact-draft');
  assert.deepEqual(parts().list.messages.map(message => message.id), [first.id, evidence.id, last.id]);
  assert.equal(parts().list.focusMessageId, evidence.id);
  assert.equal(find(parts().tree, LocalDraftPanel).props.reviewTurnId, first.id);
  assert.equal(find(parts().tree, LocalDraftPanel).props.reviewDraftId, 'exact-draft');
  assert.equal(requests.length, 0);
  await workflows.onReuse({ turn_id: 'new-task', message: first.content, knowledge_source_ids: ['selected-source'] }, signal);
  await new Promise(setImmediate);
  assert.equal(requests.length, 0);
  button(parts().tree, 'Start workflow').onClick();
  const [request] = requests;
  assert.equal(request.payload.turn_id, 'new-task');
  assert.equal(request.payload.session_id, 'created-server-id');
  assert.deepEqual(request.payload.knowledge_source_ids, ['selected-source']);
  assert.equal(request.payload.attempt, 1);
  request.resolve();
  await new Promise(setImmediate);
});

test('local upload and visual question use the owned image ID and reconcile history', async (t) => {
  localMode = true;
  const image = new File(['synthetic'], 'sample.png', {type: 'image/png'});
  let finishUpload;
  api.uploadLocalImage = (session, file, signal) => {
    assert.equal(session, 'server-session');
    assert.equal(file, image);
    assert.equal(signal.aborted, false);
    return new Promise(resolve => { finishUpload = resolve; });
  };
  historyImpl = async () => ({id: 'server-session', title: 'Conversation', messages: [
    {id: 'visual-answer', role: 'assistant', content: 'Model-generated image observations', localVisual: true},
  ]});
  t.after(() => {
    localMode = false;
    delete api.uploadLocalImage;
    historyImpl = async () => ({id: 'server-session', title: 'Conversation', messages: []});
  });
  const pending = setup().input.onSendMessage('What is visible?', image);
  assert.equal(parts().input.isStreaming, true);
  assert.equal(requests.length, 0);
  finishUpload({attachment_id: 'owned-image'});
  await Promise.resolve();
  const request = requests[0];
  assert.equal(request.payload.image_id, 'owned-image');
  assert.equal(request.payload.model, 'ollama/vision:7b');
  assert.equal(request.payload.knowledge_source_ids, undefined);
  request.callbacks.onAgentStatus('analyzing_image');
  assert.equal(parts().list.messages[1].localAgentStatus, 'analyzing_image');
  request.resolve();
  await pending;
  assert.equal(parts().list.messages[0].localVisual, true);
});

test('image retry is pinned to an available attachment from the original turn', () => {
  const retry = localTurnsMod.exports.retryLocalSubmission;
  const message = {id: 'visual-turn', content: 'What is visible?', localTurn: {
    attempt: 1, state: 'cancelled', model: 'ollama/vision:7b', image_id: 'owned', tools_enabled: false,
  }, attachments: [{id: 'owned', localAvailable: true}]};
  assert.deepEqual(retry('server-session', message), {
    session_id: 'server-session', turn_id: 'visual-turn', attempt: 2, model: 'ollama/vision:7b',
    message: 'What is visible?', image_id: 'owned', tools_enabled: false,
  });
  message.attachments[0].localAvailable = false;
  assert.equal(retry('server-session', message), null);
});
test('image chat pins the selected vision model, shows progress and handles a terminal error', async (t) => {
  const { input } = setup();
  const image = Object.assign(new Blob(['synthetic'], { type: 'image/png' }), { name: 'sample.png' });
  const pending = input.onSendMessage('Describe', image);
  t.after(() => URL.revokeObjectURL(parts().list.messages[0].attachments[0].objectUrl));
  await input.onSendMessage('Describe', image);
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.equal(request.payload.image, image);
  assert.equal(request.payload.vision_model, 'ollama/vision:7b');
  assert.equal(parts().list.messages[1].imageProgress, 'uploading');
  request.callbacks.onAgentStatus('analyzing_image');
  assert.equal(parts().list.messages[1].imageProgress, 'analyzing_image');
  request.callbacks.onAgentStatus('reasoning');
  assert.equal(parts().list.messages[1].imageProgress, 'reasoning');
  request.callbacks.onError('The local vision model could not analyze the image.');
  request.resolve();
  await pending;
  const reply = parts().list.messages[1];
  assert.equal(reply.error, true);
  assert.equal(reply.content, '');
  assert.equal(reply.isStreaming, false);
});

test('auth-driven workbench unmount aborts image reception and drops late callbacks', async () => {
  const { input } = setup();
  const releasePreviews = effects[0]();
  const abortRequest = effects[1]();
  const image = Object.assign(new Blob(['synthetic'], { type: 'image/png' }), { name: 'sample.png' });
  const pending = input.onSendMessage('Describe', image);
  const preview = parts().list.messages[0].attachments[0].objectUrl;
  abortRequest();
  releasePreviews();
  assert.equal(require('node:buffer').resolveObjectURL(preview), undefined);
  const request = requests[0];
  assert.equal(request.signal.aborted, true);
  request.callbacks.onDelta('late image answer');
  request.callbacks.onDone('server-session', 'fake');
  request.resolve();
  await pending;
  assert.equal(parts().list.messages[1].content, '');
});

function syntheticImage() {
  return Object.assign(new Blob(['synthetic'], { type: 'image/png' }), { name: 'sample.png' });
}

test('a text-file turn honors model readiness and same-render duplicate protection', async () => {
  const { input } = setup();
  const file = { name: 'note.txt', type: 'text/plain', size: 16 };
  const range = { start: 2, end: 3 };
  textBlocked = true;
  try {
    await input.onSendTextFile('What color?', file, range);
    assert.deepEqual(requests, []);
    assert.equal(parts().input.textFileSupported, true);
    assert.equal(parts().input.imageBlocked, true);
    assert.match(parts().input.sendStatus, /Verify the selected text model/);
  } finally {
    textBlocked = false;
  }
  const pending = input.onSendTextFile('What color?', file, range);
  await input.onSendTextFile('Duplicate', file);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].payload, { file, session_id: 'server-session', model: 'fake', message: 'What color?', range });
  assert.equal(parts().list.messages[0].attachments[0].mimeType, 'text/plain');
  assert.equal(parts().list.messages[0].attachments[0].objectUrl, undefined);
  assert.equal(parts().list.messages[1].textFileAnswer, true);
  requests[0].callbacks.onError('The local model could not answer the text-file question.');
  requests[0].resolve();
  await pending;
  assert.match(parts().list.messages[1].errorMessage, /could not answer/);
  assert.equal(parts().input.isStreaming, false);
});

test('conversation switches abort a text-file question and suppress its late answer', async () => {
  const view = setup();
  const pending = view.input.onSendTextFile('What color?', { name: 'note.txt', type: 'text/plain', size: 16 });
  const request = requests[0];
  view.tree.props.children[0].props.children[0].props.children[0].props.onClick();
  parts().sidebar.onSelectSession({ id: 'other', title: 'Other', messages: [] });
  assert.equal(request.signal.aborted, true);
  request.callbacks.onDelta('late private answer');
  request.callbacks.onDone('server-session', 'fake');
  request.resolve();
  await pending;
  assert.deepEqual(parts().list.messages, []);
});

const csv = { name: 'readings.csv', type: 'text/csv', size: 54 };
const rowRange = { start: 2, end: 5 };

test('batch answer is revealed only after matching the terminal source identity', async () => {
  const { input } = setup();
  const batch = { files: [csv, { ...csv }], source: 2 };
  const pending = input.onSendTextFiles('Find the maximum', batch, rowRange);
  const { payload, callbacks, resolve } = requests[0];
  assert.deepEqual(payload, { batch, session_id: 'server-session', model: 'fake', message: 'Find the maximum', range: rowRange });
  callbacks.onDelta('Verified data row');
  assert.equal(parts().list.messages[1].content, '');
  callbacks.onDone('server-session', 'Deterministic file analysis', {
    attachment_id: 'source-2', filename: csv.name, mime_type: 'text/csv', size_bytes: csv.size,
  });
  resolve();
  await pending;
  assert.equal(parts().list.messages[1].fileSource, 2);
  assert.equal(parts().list.messages[1].content, 'Verified data row');
  assert.deepEqual(parts().list.messages[0].attachments.map(file => file.sourceNumber), [1, 2]);
});

test('a matching filename with a different source number cannot release a batch answer', async () => {
  const { input } = setup();
  const pending = input.onSendTextFiles('Find the maximum', { files: [csv, { ...csv }], source: 2 }, rowRange);
  const { callbacks, resolve } = requests[0];
  callbacks.onDelta('Withheld unmatched data');
  callbacks.onDone('server-session', 'Deterministic file analysis', {
    attachment_id: 'source-1', filename: csv.name, mime_type: 'text/csv', size_bytes: csv.size,
  });
  resolve();
  await pending;
  const reply = parts().list.messages[1];
  assert.match(reply.errorMessage, /could not be matched/);
  assert.equal(reply.content, '');
  assert.equal(reply.fileSource, undefined);
});

const txtLimits = { name: 'limits.txt', type: 'text/plain', size: 31 };
const measurements = { attachment_id: 'source-2', filename: csv.name, mime_type: 'text/csv', size_bytes: csv.size };
const limitSource = { role: 'limits', attachment_id: 'source-1', filename: txtLimits.name,
  mime_type: 'text/plain', size_bytes: txtLimits.size };

function thresholdPlan(format) {
  return { plan: { objective: `Compare TXT limits with ${format} readings`,
    steps: ['Extract TXT limits', format === 'JSON' ? 'Verify JSON fields and units' : 'Verify CSV columns and units',
      'Compare readings with limits'].map((description, index) => ({
      id: 'file_step_' + (index + 1), description, status: 'pending', requires_approval: false,
    })) } };
}

test('a cross-file result is released after checking both request-local identities', async () => {
  const { input } = setup();
  const pending = input.onSendTextFiles('Compare readings.csv against limits.txt.',
    { files: [txtLimits, csv], source: 2 }, rowRange);
  const { callbacks, resolve } = requests[0];
  const sources = [limitSource, { role: 'measurements', ...measurements }];
  callbacks.onPlanCreated(thresholdPlan('CSV'));
  callbacks.onDelta('One of three readings violated the limit.');
  assert.equal(parts().list.messages[1].content, '');
  callbacks.onDone('server-session', 'Deterministic file analysis', measurements, sources);
  resolve();
  await pending;
  assert.equal(parts().list.messages[1].content, 'One of three readings violated the limit.');
  assert.deepEqual(parts().list.messages[1].fileSources, sources);
});

for (const [scenario, limits] of [
  ['wrong source ordinal', { ...limitSource, attachment_id: 'source-2' }],
  ['unexpected filename', { ...limitSource, filename: 'another.txt' }],
  ['wrong role', { ...limitSource, role: 'measurements' }],
  ['wrong size', { ...limitSource, size_bytes: 500 }],
]) {
  test('cross-file evidence is withheld for ' + scenario, async () => {
    const { input } = setup();
    const pending = input.onSendTextFiles('Compare readings.csv against limits.txt.',
      { files: [txtLimits, csv], source: 2 }, rowRange);
    const { callbacks, resolve } = requests[0];
    callbacks.onDelta('Withheld private result');
    callbacks.onDone('server-session', 'Deterministic file analysis', measurements,
      [limits, { role: 'measurements', ...measurements }]);
    resolve();
    await pending;
    const reply = parts().list.messages[1];
    assert.match(reply.errorMessage, /could not be matched/);
    assert.equal(reply.content, '');
    assert.equal(reply.fileSources, undefined);
  });
}
const localFilePlan = {
  plan: { objective: 'Analyze the selected CSV rows', steps: [
    { id: 'file_step_1', description: 'Filter selected rows', status: 'pending', requires_approval: false },
    { id: 'file_step_2', description: 'Calculate percentage of valid readings', status: 'pending', requires_approval: false },
  ] },
};

test('JSON comparison completion verifies the selected format and request-local evidence', async () => {
  const { input } = setup();
  const jsonFile = { name: 'equipment.json', type: 'application/json', size: 31 };
  const batch = { files: [txtLimits, jsonFile], source: 2 };
  const pending = input.onSendTextFiles('Compare equipment.json against limits.txt.', batch);
  const { callbacks, resolve } = requests[0];
  const jsonSource = { role: 'measurements', attachment_id: 'source-2', filename: jsonFile.name,
    mime_type: 'application/json', size_bytes: jsonFile.size };
  callbacks.onPlanCreated(thresholdPlan('JSON'));
  callbacks.onDelta('JSON record index 1 at /equipment/1');
  assert.equal(parts().list.messages[1].content, '');
  callbacks.onDone('server-session', 'Deterministic file analysis', jsonSource, [limitSource, jsonSource]);
  resolve();
  await pending;
  assert.equal(parts().list.messages[1].content, 'JSON record index 1 at /equipment/1');
  assert.deepEqual(parts().list.messages[1].fileSources, [limitSource, jsonSource]);
  assert.equal(parts().list.messages[0].attachments[1].mimeType, 'application/json');
});

test('a cross-file plan cannot release a result with only its measurement descriptor', async () => {
  const { input } = setup();
  const pending = input.onSendTextFiles('Compare readings.csv against limits.txt.',
    { files: [txtLimits, csv], source: 2 }, rowRange);
  const { callbacks, resolve } = requests[0];
  callbacks.onPlanCreated(thresholdPlan('CSV'));
  callbacks.onTaskStatus('task_completed', '');
  callbacks.onDelta('Result missing its limits identity');
  callbacks.onDone('server-session', 'Deterministic file analysis', measurements);
  resolve();
  await pending;
  const result = parts().list.messages[1];
  assert.equal(result.content, '');
  assert.equal(result.plan, undefined);
  assert.equal(result.workflowStatus, 'interrupted');
  assert.match(result.errorMessage, /could not be matched/);
});

for (const [step, reason] of [
  [1, 'TXT line 3 repeats or conflicts with another limit for the same parameter.'],
  [2, 'The units on TXT line 2 and JSON field B cannot be compared.'],
]) {
  test('a threshold workflow marks step ' + step + ' failed and keeps only the earlier verified progress', async () => {
    const { input } = setup();
    const file = { name: 'equipment.json', type: 'application/json', size: 78 };
    const pending = input.onSendTextFiles('Compare equipment.json against limits.txt.', { files: [txtLimits, file], source: 2 });
    const { callbacks, resolve } = requests[0];
    const plan = thresholdPlan('JSON');
    callbacks.onPlanCreated(plan);
    if (step === 2) callbacks.onPlanStep({ step_id: 'file_step_1', status: 'completed', summary: 'Explicit limits verified in the selected TXT source: 1.' });
    callbacks.onPlanStep({ step_id: 'file_step_' + step, status: 'failed' });
    callbacks.onError(`Step ${step} (${plan.plan.steps[step - 1].description}) did not complete. ${reason}`,
      { code: 'TEXT_WORKFLOW_STEP_FAILED' });
    resolve();
    await pending;
    const result = parts().list.messages[1];
    assert.equal(result.content, '');
    assert.equal(result.workflowStatus, 'failed');
    assert.match(result.errorMessage, /did not complete/);
    assert.ok(result.errorMessage.includes(reason));
    assert.equal(result.plan.steps[step - 1].status, 'failed');
    assert.equal(result.plan.steps[0].summary !== undefined, step === 2);
    assert.equal(result.fileSources, undefined);
  });
}

test('switching conversations drops buffered JSON comparison evidence and clears the composer', async (t) => {
  const previous = global.sessionStorage;
  const writes = [];
  global.sessionStorage = { setItem: (...args) => writes.push(args), removeItem() {} };
  t.after(() => { global.sessionStorage = previous; });
  const { input, tree } = setup();
  const file = { name: 'equipment.json', type: 'application/json', size: 78 };
  const pending = input.onSendTextFiles('Compare equipment.json against limits.txt.', { files: [txtLimits, file], source: 2 });
  const { callbacks, resolve, signal } = requests[0];
  callbacks.onPlanCreated(thresholdPlan('JSON'));
  callbacks.onDelta('Private JSON result at /equipment/1');
  tree.props.children[0].props.children[0].props.children[0].props.onClick();
  parts().sidebar.onSelectSession({ id: 'other-session', title: 'Other chat', messages: [] });
  callbacks.onDone('server-session', 'Deterministic file analysis');
  resolve();
  await pending;
  assert.equal(signal.aborted, true);
  assert.notEqual(parts().input.key, input.key);
  assert.deepEqual(parts().list.messages, []);
  assert.ok(writes.every(([key]) => key === 'sovereign-active-conversation:a'));
  assert.doesNotMatch(JSON.stringify(writes), /Private JSON|equipment\.json/);
});

test('file plan retains previous verified steps on a terminal failure', async () => {
  const { input } = setup();
  const pending = input.onSendTextFile('Filter and calculate a percentage', csv, rowRange);
  const { callbacks, resolve } = requests[0];
  callbacks.onPlanCreated(localFilePlan);
  callbacks.onPlanStep({ step_id: 'file_step_1', status: 'completed', summary: 'Filter matched 2 selected rows.' });
  callbacks.onPlanStep({ step_id: 'file_step_2', status: 'failed' });
  callbacks.onError('Step 2 did not complete. Last verified step: Filter matched 2 selected rows.', { code: 'TEXT_WORKFLOW_STEP_FAILED' });
  resolve();
  await pending;
  const result = parts().list.messages[1];
  assert.equal(result.fileName, csv.name);
  assert.equal(result.plan.taskId, undefined);
  assert.equal(result.plan.steps[0].summary, 'Filter matched 2 selected rows.');
  assert.equal(result.plan.steps[1].status, 'failed');
  assert.equal(result.workflowStatus, 'failed');
  assert.equal(result.error, true);
  assert.match(result.errorMessage, /Last verified step/);
});

test('completion notification alone does not mark file analysis complete', async () => {
  const { input } = setup();
  const pending = input.onSendTextFile('Filter the rows', csv, rowRange);
  const { callbacks, resolve } = requests[0];
  callbacks.onPlanCreated(localFilePlan);
  callbacks.onTaskStatus('task_completed', '');
  assert.equal(parts().list.messages[1].workflowStatus, 'executing');
  assert.equal(parts().list.messages[1].model_used, undefined);
  callbacks.onDelta('Verified result');
  callbacks.onDone('server-session', 'Deterministic file analysis');
  resolve();
  await pending;
  assert.equal(parts().list.messages[1].workflowStatus, 'completed');
  assert.equal(parts().list.messages[1].model_used, 'Deterministic file analysis');
});

test('a rejected file follow-up asks for reattachment and context without sending old bytes', async () => {
  const { input } = setup();
  const pending = input.onSendMessage('Now show only those above 80.');
  const request = requests[0];
  assert.equal(request.payload.file, undefined);
  request.callbacks.onError('Old file unavailable', { code: 'TEXT_FILE_REATTACH_REQUIRED', status: 409 });
  request.resolve();
  await pending;
  assert.match(parts().list.messages[1].errorMessage, /Reattach.*restate any previous filters/);
});

test('revocation clears active file messages, aborts the stream, and resets the composer', async (t) => {
  const previous = global.sessionStorage;
  global.sessionStorage = { removeItem() {} };
  t.after(() => { global.sessionStorage = previous; });
  authRefreshes = 0;
  const { input } = setup();
  const pending = input.onSendTextFile('Analyze the file', csv, rowRange);
  const request = requests[0];
  request.callbacks.onError('Sign in again to ask about a text file.', { code: 'TEXT_FILE_AUTH_CHANGED' });
  request.callbacks.onDelta('late secret');
  request.resolve();
  await pending;
  assert.equal(request.signal.aborted, true);
  assert.equal(authRefreshes, 1);
  assert.notEqual(parts().input.key, input.key);
  assert.deepEqual(parts().list.messages, []);
});

test('reselecting the same conversation remounts the attachment composer', () => {
  const initial = setup();
  initial.tree.props.children[0].props.children[0].props.children[0].props.onClick();
  parts().sidebar.onSelectSession({ id: 'server-session', title: 'Same conversation', messages: [] });
  assert.notEqual(parts().input.key, initial.input.key);
  assert.equal(requests.length, 0);
});

test('a file request to an unavailable conversation drops the file turn without refreshing authentication', async (t) => {
  const previous = global.sessionStorage;
  global.sessionStorage = { removeItem() {} };
  t.after(() => { global.sessionStorage = previous; });
  authRefreshes = 0;
  const { input } = setup();
  const pending = input.onSendTextFile('Analyze the file', csv, rowRange);
  const request = requests[0];
  request.callbacks.onError('Conversation not found.', { status: 404 });
  request.callbacks.onDelta('late secret');
  request.resolve();
  await pending;
  assert.equal(request.signal.aborted, true);
  assert.equal(authRefreshes, 0);
  assert.deepEqual(parts().list.messages, []);
});

test('completing file analysis persists only the conversation selection in the browser', async (t) => {
  const saved = { session: global.sessionStorage, local: global.localStorage };
  const writes = [];
  global.sessionStorage = { setItem: (...args) => writes.push(args), removeItem() {} };
  global.localStorage = { setItem: (...args) => writes.push(args) };
  t.after(() => { global.sessionStorage = saved.session; global.localStorage = saved.local; });
  const { input } = setup();
  const pending = input.onSendTextFile('Analyze private measurements', csv, rowRange);
  const { callbacks, resolve } = requests[0];
  callbacks.onPlanCreated(localFilePlan);
  callbacks.onPlanStep({ step_id: 'file_step_1', status: 'completed', summary: 'Private intermediate' });
  callbacks.onTaskStatus('task_completed', '');
  callbacks.onDelta('Private file-derived answer');
  callbacks.onDone('server-session', 'Deterministic file analysis');
  resolve();
  await pending;
  parts();
  effects[3]();
  assert.deepEqual(writes, [['sovereign-active-conversation:a', 'server-session']]);
});

test('file network errors show retry guidance without raw diagnostics', async () => {
  const { input } = setup();
  const pending = input.onSendTextFile('Filter rows', csv, rowRange);
  const { callbacks, resolve } = requests[0];
  callbacks.onError('Unexpected transport failure at private-path', { code: 'STREAM_CONNECTION_LOST' });
  resolve();
  await pending;
  const reply = parts().list.messages[1];
  assert.match(reply.errorMessage, /connection was interrupted.*Reattach/);
  assert.doesNotMatch(reply.errorMessage, /private-path/);
});

test('CSV uses the existing submission lock and drops a late answer on logout', async () => {
  const { input } = setup();
  const abortRequest = effects[1]();
  const csv = { name: 'sample.csv', type: 'text/csv', size: 18 };
  const range = { start: 2, end: 2 };
  const pending = input.onSendTextFile('What is selected?', csv, range);
  await input.onSendTextFile('Duplicate', csv, range);
  assert.equal(requests.length, 1);
  assert.equal(parts().list.messages[0].attachments[0].mimeType, 'text/csv');
  const request = requests[0];
  assert.deepEqual(request.payload.range, range);
  abortRequest();
  assert.equal(request.signal.aborted, true);
  request.callbacks.onDelta('late CSV data');
  request.callbacks.onDone('server-session', 'fake');
  request.resolve();
  await pending;
  assert.equal(parts().list.messages[1].content, '');
});

test('approval-like text with an attachment stays in image chat', async () => {
  setup();
  slots[0] = [{ id: 'approval', role: 'assistant', content: '', pendingApproval: { status: 'pending', task_id: 'task' } }];
  const releasePreviews = effects[0]();
  const image = syntheticImage();
  const pending = parts().input.onSendMessage('approve', image);
  try {
    assert.equal(requests.length, 1);
    assert.equal(requests[0].payload.image, image);
    requests[0].callbacks.onDone('server-session', 'fake');
    requests[0].resolve();
    await pending;
  } finally {
    releasePreviews();
  }
});

test('switching vision models while the draft opens discards the pending image request', async (t) => {
  const previousCreate = createImpl;
  const previousVision = visionModel;
  t.after(() => { createImpl = previousCreate; visionModel = previousVision; });
  let finishCreating;
  createImpl = () => new Promise(resolve => { finishCreating = resolve; });
  setup();
  slots[3] = '';
  const pending = parts().input.onSendMessage('Describe', syntheticImage());
  visionModel = 'ollama/other-vision:7b';
  parts();
  effects[4]();
  finishCreating({ session_id: 'new-server-session' });
  await pending;
  assert.equal(requests.length, 0);
  assert.equal(parts().input.isStreaming, false);
});

test('starting a new chat from an empty draft resets the attachment composer', () => {
  setup();
  slots[3] = '';
  const { input } = parts();
  assert.match(input.key, /^new-draft/);
  input.onClearSession();
  assert.match(parts().input.key, /^new-draft/);
  assert.notEqual(parts().input.key, input.key);
});

test('cancelling a CSV draft releases the composer before an obsolete create response', async (t) => {
  const previousCreate = createImpl;
  t.after(() => { createImpl = previousCreate; });
  const creations = [];
  createImpl = signal => new Promise(resolve => creations.push({ signal, resolve }));
  setup();
  slots[3] = '';
  const csv = { name: 'sample.csv', type: 'text/csv', size: 18 };
  const old = parts().input.onSendTextFile('Summarize the CSV', csv, { start: 1, end: 1 });
  parts().input.onStopStream();
  assert.equal(creations[0].signal.aborted, true);
  assert.equal(parts().input.isStreaming, false);

  const current = parts().input.onSendMessage('New plain message');
  assert.equal(creations.length, 2);
  creations[0].resolve({ session_id: 'obsolete' });
  await old;
  assert.equal(parts().input.isStreaming, true);
  assert.equal(slots[3], '');
  assert.equal(requests.length, 0);
  creations[1].resolve({ session_id: 'current' });
  await Promise.resolve();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].payload.session_id, 'current');
  assert.equal(requests[0].payload.message, 'New plain message');
  assert.equal(requests[0].payload.file, undefined);
  requests[0].callbacks.onDone('current', 'fake');
  requests[0].resolve();
  await current;
});

test('logout aborts a pending conversation create before any attachment submission', async (t) => {
  const previousCreate = createImpl;
  t.after(() => { createImpl = previousCreate; });
  let signal, finish;
  createImpl = value => { signal = value; return new Promise(resolve => { finish = resolve; }); };
  setup();
  slots[3] = '';
  const view = parts();
  const unmount = effects[1]();
  const pending = view.input.onSendMessage('Describe', syntheticImage());
  unmount();
  assert.equal(signal.aborted, true);
  finish({ session_id: 'obsolete' });
  await pending;
  assert.equal(requests.length, 0);
  assert.equal(slots[3], '');
});

test('changing the text model while a plain draft opens prevents dispatch on the old model', async (t) => {
  const previousCreate = createImpl;
  const previousModel = textModel;
  t.after(() => { createImpl = previousCreate; textModel = previousModel; });
  let finish;
  createImpl = () => new Promise(resolve => { finish = resolve; });
  setup();
  slots[3] = '';
  const pending = parts().input.onSendMessage('Explain pumps');
  textModel = 'ollama/new-text';
  parts();
  effects[4]();
  finish({ session_id: 'created-server-id' });
  await pending;
  assert.equal(requests.length, 0);
  assert.equal(parts().input.isStreaming, false);
});

test('stopping and switching an image turn discards late events and revokes the old preview', async () => {
  let view = setup();
  const pending = view.input.onSendMessage('Describe', syntheticImage());
  const request = requests[0];
  request.callbacks.onDelta('partial image answer');
  view = parts();
  const preview = view.list.messages[0].attachments[0].objectUrl;
  view.input.onStopStream();
  assert.equal(parts().list.messages[1].workflowStatus, 'interrupted');
  view.tree.props.children[0].props.children[0].props.children[0].props.onClick();
  parts().sidebar.onSelectSession({ id: 'other', title: 'Other', messages: [] });
  assert.equal(require('node:buffer').resolveObjectURL(preview), undefined);
  assert.equal(request.signal.aborted, true);
  request.callbacks.onDelta('late image answer');
  request.callbacks.onDone('server-session', 'fake');
  request.resolve();
  await pending;
  assert.deepEqual(parts().list.messages, []);
});

test('a failed demo image download leaves its prompt unsent', async (t) => {
  const originalWindow = global.window;
  const originalFetch = global.fetch;
  t.after(() => { global.window = originalWindow; global.fetch = originalFetch; });
  let launch;
  global.window = {
    addEventListener: (_event, handler) => { launch = handler; },
    removeEventListener() {},
  };
  global.fetch = async () => ({ ok: false });
  setup();
  const cleanup = effects[5]();
  try {
    await launch({ detail: { prompt: 'Describe this image', isMultimodal: true, imageFile: 'sample.png' } });
    assert.equal(requests.length, 0);
  } finally {
    cleanup();
  }
});

test('a demo download that finishes after a conversation switch cannot send', async (t) => {
  const originalWindow = global.window;
  const originalFetch = global.fetch;
  t.after(() => { global.window = originalWindow; global.fetch = originalFetch; });
  let launch;
  let finishBlob;
  let downloadSignal;
  global.window = {
    addEventListener: (_event, handler) => { launch = handler; },
    removeEventListener() {},
  };
  global.fetch = async (_url, options) => {
    downloadSignal = options.signal;
    return { ok: true, blob: () => new Promise(resolve => { finishBlob = resolve; }) };
  };
  const view = setup();
  const cleanup = effects[5]();
  try {
    const pending = launch({ detail: { prompt: 'Describe', isMultimodal: true, imageFile: 'sample.png' } });
    await Promise.resolve();
    view.tree.props.children[0].props.children[0].props.children[0].props.onClick();
    parts().sidebar.onSelectSession({ id: 'other', title: 'Other', messages: [] });
    finishBlob(syntheticImage());
    await pending;
    assert.equal(requests.length, 0);
  } finally {
    cleanup();
  }
  assert.equal(downloadSignal.aborted, true);
});
test('stream error interrupts active workflow and unlocks composer',async()=>{let v=setup();let pending=v.input.onSendMessage('work');let c=requests[0].callbacks;c.onTaskStatus('task_started','t');c.onToolEvent({type:'tool_start',tool:'calculator'});c.onError('Connection interrupted');requests[0].resolve();await pending;v=parts();assert.equal(v.list.messages[1].workflowStatus,'interrupted');assert.equal(v.list.messages[1].error,true);assert.equal(v.input.isStreaming,false)});
test('tool result followed by stream failure does not offer automatic retry',async()=>{let v=setup();let pending=v.input.onSendMessage('work');let c=requests[0].callbacks;c.onToolEvent({type:'tool_start',tool:'calculator'});c.onToolEvent({type:'tool_result',tool:'calculator',success:true});c.onError('Connection interrupted');requests[0].resolve();await pending;v=parts();assert.equal(v.list.messages[1].error,true);assert.equal(v.list.messages[1].toolEvents.length,2);assert.equal(v.list.onRetry,undefined);assert.equal(requests.length,1)});
test('failed and cancelled task events unlock the composer without completion',async()=>{for(const status of ['task_failed','task_cancelled']){let v=setup();let pending=v.input.onSendMessage('work');let c=requests[0].callbacks;c.onDelta('partial');c.onTaskStatus(status,'t');requests[0].resolve();await pending;v=parts();assert.equal(v.input.isStreaming,false);assert.equal(v.list.messages[1].isStreaming,false);assert.equal(v.list.messages[1].workflowStatus,status==='task_failed'?'failed':'cancelled')}});
test('image sending is blocked when selected reasoning model is unavailable',()=>{textBlocked=true;try{let v=setup();assert.equal(v.input.imageBlocked,true);assert.match(v.input.imageStatus,/selected chat model is unavailable/i)}finally{textBlocked=false}});
test('submission progressive response and completion',async()=>{let v=setup();let pending=v.input.onSendMessage('Hello');v=parts();assert.equal(v.input.isStreaming,true);assert.deepEqual(v.list.messages.map(x=>x.content),['Hello','']);requests[0].callbacks.onDelta('Hello ');requests[0].callbacks.onDelta('there');assert.equal(parts().list.messages[1].content,'Hello there');requests[0].callbacks.onDone('s','fake');requests[0].resolve();await pending;assert.equal(parts().input.isStreaming,false)});
test('switch cancels and suppresses stale response',async()=>{let v=setup();let pending=v.input.onSendMessage('Old');requests[0].callbacks.onDelta('partial');v=parts();v.tree.props.children[0].props.children[0].props.children[0].props.onClick();v=parts();v.sidebar.onSelectSession({id:'other',title:'Other',messages:[{id:'x',role:'user',content:'Other message'}]});assert.equal(requests[0].signal.aborted,true);requests[0].callbacks.onDelta('late');requests[0].callbacks.onDone('old','fake');requests[0].resolve();await pending;v=parts();assert.deepEqual(v.list.messages.map(x=>x.content),['Other message']);assert.equal(v.input.isStreaming,false)});
test('provider error remains visible without replacing the streamed partial reply', async () => {
  const view = setup();
  const pending = view.input.onSendMessage('hello');
  requests[0].callbacks.onDelta('Partial answer');
  requests[0].callbacks.onError('Selected model is unavailable');
  requests[0].resolve();
  await pending;
  const { input, list } = parts();
  const reply = list.messages[1];
  assert.equal(reply.error, true);
  assert.equal(reply.errorMessage, 'Selected model is unavailable');
  assert.equal(reply.content, 'Partial answer');
  assert.equal(reply.isStreaming, false);
  assert.equal(input.isStreaming, false);
  assert.equal(list.onRetry, undefined);
});
test('stop control aborts generation and keeps partial response',async()=>{let v=setup();let pending=v.input.onSendMessage('Hello');requests[0].callbacks.onDelta('partial');parts().input.onStopStream();assert.equal(requests[0].signal.aborted,true);requests[0].callbacks.onDelta('late');requests[0].resolve();await pending;v=parts();assert.equal(v.input.isStreaming,false);assert.equal(v.list.messages[1].content,'partial');assert.equal(v.list.messages[1].isStreaming,false)});
test('workflow progress stays active until final stream completion',async()=>{let v=setup();let pending=v.input.onSendMessage('calculate');let c=requests[0].callbacks;c.onPlanCreated({task_id:'task1',plan:{objective:'Calculate',steps:[{id:'step_1',description:'Calculate',status:'pending'}]}});c.onPlanStep({step_id:'step_1',status:'running'});assert.equal(parts().list.messages[1].plan.steps[0].status,'running');c.onPlanStep({step_id:'step_1',status:'completed'});c.onTaskStatus('task_completed','task1');assert.notEqual(parts().list.messages[1].workflowStatus,'completed');assert.equal(parts().input.isStreaming,true);c.onDelta('Result: 42');c.onDone('s','fake');requests[0].resolve();await pending;v=parts();assert.equal(v.input.isStreaming,false);assert.equal(v.list.messages[1].content,'Result: 42');assert.equal(v.list.messages[1].plan.steps[0].status,'completed')});
test('approval followed by task failure terminates without claiming success',async()=>{let v=setup();let pending=v.input.onSendMessage('write');let c=requests[0].callbacks;c.onApprovalRequired({task_id:'task1',approval_id:'ap',step_id:'step_1',tool_name:'synthetic_write'});v=parts();assert.equal(v.list.messages[1].pendingApproval.status,'pending');assert.doesNotMatch(v.list.messages[1].content,/completed|success/i);c.onTaskStatus('task_failed','task1');requests[0].resolve();await pending;v=parts();assert.equal(v.list.messages[1].workflowStatus,'failed');assert.equal(v.list.messages[1].isStreaming,false);assert.equal(v.input.isStreaming,false);assert.doesNotMatch(v.list.messages[1].content,/completed|success/i)});
test('late workflow events ignored after cancellation',async()=>{let v=setup();let pending=v.input.onSendMessage('work');let c=requests[0].callbacks;parts().input.onStopStream();c.onPlanCreated({task_id:'late',plan:{steps:[]}});c.onTaskStatus('task_completed','late');c.onDelta('false success');requests[0].resolve();await pending;v=parts();assert.equal(v.list.messages[1].content,'');assert.equal(v.list.messages[1].plan,undefined)});
test('workflow status distinguishes planning, execution, approval and failure',async()=>{let v=setup();let pending=v.input.onSendMessage('work');let c=requests[0].callbacks;c.onTaskStatus('task_started','t');assert.equal(parts().list.messages[1].workflowStatus,'planning');c.onPlanCreated({task_id:'t',plan:{steps:[{id:'step_1',status:'pending'}]}});assert.equal(parts().list.messages[1].workflowStatus,'executing');c.onApprovalRequired({task_id:'t',approval_id:'a',step_id:'step_1',tool_name:'synthetic'});assert.equal(parts().list.messages[1].workflowStatus,'awaiting_approval');c.onTaskStatus('task_failed','t');assert.equal(parts().list.messages[1].workflowStatus,'failed');requests[0].resolve();await pending;v=parts();assert.equal(v.list.messages[1].workflowStatus,'failed');assert.equal(v.list.messages[1].isStreaming,false);assert.equal(v.input.isStreaming,false)});
test('interrupted workflow warns without fabricated tool activity',async()=>{let v=setup();let pending=v.input.onSendMessage('work');let c=requests[0].callbacks;c.onAgentStatus('planning');v=parts();assert.equal(v.list.messages[1].workflowStatus,'planning');assert.equal(v.list.messages[1].toolEvents.length,0);v.input.onStopStream();assert.equal(parts().list.messages[1].workflowStatus,'interrupted');requests[0].resolve();await pending});
test('verified unit conversion result and workflow failure are shown separately',async()=>{let v=setup();let pending=v.input.onSendMessage('Convert 2 km to metres');let c=requests[0].callbacks;c.onTaskStatus('task_started','t');c.onToolEvent({type:'tool_start',tool:'unit_conversion'});c.onToolEvent({type:'tool_result',tool:'unit_conversion',success:true,summary:'Result: 2000.0 m'});c.onTaskStatus('task_completed','t');c.onDelta('Result: 2000.0 m');c.onDone('s','fake');requests[0].resolve();await pending;v=parts();assert.equal(v.list.messages[1].toolEvents[1].summary,'Result: 2000.0 m');assert.equal(v.list.messages[1].workflowStatus,'completed');assert.equal(v.list.messages[1].content,'Result: 2000.0 m')});

test('new draft obtains a server ID before sending',async()=>{let v=setup();slots[3]='';v=parts();let pending=v.input.onSendMessage('hello');await Promise.resolve();assert.equal(requests[0].payload.session_id,'created-server-id');requests[0].callbacks.onDone('created-server-id','fake');requests[0].resolve();await pending;assert.equal(slots[3],'created-server-id')});
test('a stale create response cannot switch the active conversation',async()=>{let resolveCreate;createImpl=()=>new Promise(r=>resolveCreate=r);let v=setup();slots[3]='';v=parts();let pending=v.input.onSendMessage('hello');v=parts();v.tree.props.children[0].props.children[0].props.children[1].props.onClick();resolveCreate({session_id:'stale'});await pending;assert.equal(requests.length,0);assert.equal(slots[3],'');createImpl=async()=>({session_id:'created-server-id'})});

function localHarness(t) {
  const oldHistory = historyImpl;
  const oldWindow = global.window;
  const oldStorage = global.sessionStorage;
  localMode = true;
  t.after(() => {
    localMode = false;
    localOffline = false;
    historyImpl = oldHistory;
    global.window = oldWindow;
    global.sessionStorage = oldStorage;
    delete api.cancelLocalTurn;
  });
  return setup();
}

function snapshot(userId, state, attempt=1) {
  const user = { id: userId, role:'user', content:'Remember Cedar.', timestamp:'',
    localTurn:{ attempt, state, model:textModel } };
  return { id:'server-session', title:'Conversation', messages: state === 'completed' ?
    [user, {id:'reply-from-server', role:'assistant', content:'Cedar.', timestamp:''}] : [user] };
}

test('L30.1 local history failure removes provisional output and leaves the outcome unknown', async t => {
  const view = localHarness(t);
  const pending = view.input.onSendMessage('Remember Cedar.');
  const request = requests[0];
  request.callbacks.onAccepted();
  request.callbacks.onDelta('Unconfirmed answer');
  historyImpl = async () => { throw Object.assign(new Error('private diagnostic'), { status: 503 }); };
  request.resolve();
  await pending;
  const result = parts();
  const tree = JSON.stringify(result.tree);
  assert.match(tree, /final outcome of this attempt is unconfirmed/);
  assert.doesNotMatch(tree, /private diagnostic|Unconfirmed answer/);
  assert.ok(result.list.messages.every(message => !message.localPreview));
  assert.equal(requests.length, 1);
});

test('L30.1 local reconciliation shows the recorded attempt without substituting it for the interrupted attempt', async t => {
  localHarness(t);
  const messages = [];
  const originalWorkbench = mocks['../../context/WorkbenchContext'].useWorkbench;
  mocks['../../context/WorkbenchContext'].useWorkbench = () => ({
    ...originalWorkbench(), addToast: (_kind, message) => messages.push(message),
  });
  t.after(() => { mocks['../../context/WorkbenchContext'].useWorkbench = originalWorkbench; });
  const pending = parts().input.onSendMessage('Remember Cedar.');
  const request = requests[0];
  historyImpl = async () => snapshot(request.payload.turn_id, 'interrupted', 2);
  request.resolve();
  await pending;
  assert.equal(parts().list.messages[0].localTurn.attempt, 2);
  assert.equal(parts().list.messages[0].localTurn.state, 'interrupted');
  assert.ok(messages.some(message => /newer attempt.*earlier attempt’s final outcome is unconfirmed/.test(message)));
  assert.equal(requests.length, 1);
});

test('L30.1 an unauthorized reconciliation clears provisional activity and the conversation', async t => {
  const view = localHarness(t);
  global.sessionStorage = { removeItem() {} };
  const pending = view.input.onSendMessage('Remember Cedar.');
  const request = requests[0];
  request.callbacks.onAccepted();
  request.callbacks.onDelta('Unconfirmed answer');
  historyImpl = async () => { throw Object.assign(new Error('private diagnostic'), { status: 401 }); };
  request.resolve();
  await pending;
  assert.deepEqual(parts().list.messages, []);
  assert.equal(slots[3], '');
  assert.equal(requests.length, 1);
});

test('L30.1 stopping reception preserves the last reported approval state', async () => {
  const view = setup();
  const pending = view.input.onSendMessage('Work');
  requests[0].callbacks.onApprovalRequired({ task_id: 't', approval_id: 'a', step_id: 's', tool_name: 'synthetic' });
  parts().input.onStopStream();
  requests[0].callbacks.onTaskStatus('task_completed', 't');
  requests[0].resolve();
  await pending;
  assert.equal(parts().list.messages[1].clientInterrupted, true);
  assert.equal(parts().list.messages[1].workflowStatus, 'awaiting_approval');
});

test('a local tool can start a new conversation when Ollama is unavailable', async t => {
  localHarness(t);
  localOffline = true;
  slots[3] = '';
  const submission = parts().input.onSendMessage('5 km to m');
  await Promise.resolve();
  const request = requests[0];
  assert.equal(request.payload.message, '5 km to m');
  assert.equal(request.payload.session_id, 'created-server-id');
  historyImpl = async () => snapshot(request.payload.turn_id, 'completed');
  request.resolve();
  await submission;
  assert.equal(requests.length, 1);
});

function buttonWithText(tree, label) {
  if (Array.isArray(tree)) return tree.map(child => buttonWithText(child, label)).find(Boolean);
  if (!tree || typeof tree !== 'object') return;
  if (tree.type === 'button' && tree.props.children.includes(label)) return tree;
  return buttonWithText(tree.props?.children, label);
}

test('local stream with lost completion displays only the reconciled server reply', async (t) => {
  const view = localHarness(t);
  const finishing = view.input.onSendMessage('Remember Cedar.');
  const request = requests[0];
  assert.match(request.payload.turn_id, /^[0-9a-f-]{36}$/);
  assert.equal(request.payload.attempt, 1);
  assert.equal(request.payload.tools_enabled, undefined);
  request.callbacks.onAccepted();
  request.callbacks.onDelta('Provisional output.');
  assert.equal(parts().list.messages.at(-1).localPreview, true);
  localOffline = true;
  assert.equal(parts().input.textOnly, true);
  historyImpl = async () => snapshot(request.payload.turn_id, 'completed');
  request.callbacks.onError('Connection interrupted');
  request.resolve();
  await finishing;
  assert.deepEqual(parts().list.messages.map(message => message.id), [request.payload.turn_id, 'reply-from-server']);
  assert.equal(parts().list.messages.at(-1).content, 'Cedar.');
  assert.equal(requests.length, 1);
});

test('local calculator preview reconciles to server tool history after disconnect', async t => {
  const view = localHarness(t);
  const pending = view.input.onSendMessage('What is 25 + 17?');
  const request = requests[0];
  request.callbacks.onAccepted();
  request.callbacks.onAccepted();
  request.callbacks.onAgentStatus('planning');
  request.callbacks.onAgentStatus('planning');
  assert.equal(parts().list.messages.at(-1).localAgentStatus, 'planning');
  request.callbacks.onAgentStatus('tool_selected');
  request.callbacks.onAgentStatus('unrecognized-private-stage');
  request.callbacks.onToolEvent({type:'tool_start', tool:'calculator'});
  request.callbacks.onToolEvent({type:'tool_result', tool:'calculator', success:true});
  assert.equal(parts().list.messages.at(-1).localAgentStatus, 'tool_selected');
  assert.equal(parts().list.messages.at(-1).toolEvents.length, 2);
  assert.deepEqual(parts().list.messages.at(-1).localActivity.map(item => item.stage), ['accepted', 'planning', 'tool_selected']);
  let resolveHistory;
  historyImpl = () => new Promise(resolve => {
    resolveHistory = () => {
      const saved = snapshot(request.payload.turn_id, 'completed');
      saved.messages[1].content = '**Result: 42**';
      saved.messages[1].toolEvents = [{type:'tool_result', tool:'calculator', success:true}];
      resolve(saved);
    };
  });
  request.callbacks.onError('Connection interrupted');
  request.resolve();
  await new Promise(setImmediate);
  assert.equal(parts().list.messages.at(-1).checkingLocalOutcome, true);
  assert.equal(parts().list.messages.at(-1).isStreaming, false);
  assert.equal(parts().list.messages.at(-1).content, '');
  resolveHistory();
  await pending;
  const answer = parts().list.messages.at(-1);
  assert.equal(answer.id, 'reply-from-server');
  assert.equal(answer.content, '**Result: 42**');
  assert.equal(answer.localPreview, undefined);
  assert.deepEqual(answer.toolEvents, [{type:'tool_result', tool:'calculator', success:true}]);
  assert.equal(requests.length, 1);
});

test('local conversion reconciles the server result and follow-up sends only the new prompt', async t => {
  const view = localHarness(t);
  const pending = view.input.onSendMessage('Convert 5 km to m.');
  const request = requests[0];
  request.callbacks.onAccepted();
  request.callbacks.onAgentStatus('tool_selected', 'unit_conversion');
  assert.equal(parts().list.messages.at(-1).localSelectedTool, 'unit_conversion');
  request.callbacks.onToolEvent({type:'tool_start', tool:'unit_conversion'});
  historyImpl = async () => {
    const saved = snapshot(request.payload.turn_id, 'completed');
    saved.messages[1].content = '**Result: 5000 m**';
    saved.messages[1].toolEvents = [{type:'tool_result', tool:'unit_conversion', success:true}];
    return saved;
  };
  request.callbacks.onError('Connection interrupted');
  request.resolve();
  await pending;
  assert.equal(parts().list.messages.at(-1).content, '**Result: 5000 m**');
  assert.equal(parts().list.messages.at(-1).toolEvents[0].tool, 'unit_conversion');
  const followup = parts().input.onSendMessage('Convert that to cm.');
  const second = requests[1];
  assert.equal(second.payload.message, 'Convert that to cm.');
  assert.equal(second.payload.session_id, request.payload.session_id);
  assert.notEqual(second.payload.turn_id, request.payload.turn_id);
  assert.equal(second.payload.value, undefined);
  historyImpl = async () => snapshot(second.payload.turn_id, 'failed');
  second.resolve();
  await followup;
  assert.equal(requests.length, 2);
});

test('refresh during a local stream polls history without posting the turn', async (t) => {
  localHarness(t);
  const foreignPreview = 'turn-already-admitted';
  global.sessionStorage = { getItem: () => 'server-session', setItem() {}, removeItem() {} };
  historyImpl = async () => snapshot(foreignPreview, 'running');
  let poll;
  global.window = { addEventListener() {}, removeEventListener() {},
    setInterval(callback) { poll = callback; return 9; }, clearInterval() {} };
  parts();
  const endRestore = effects[2]();
  await new Promise(setImmediate);
  assert.equal(parts().input.isStreaming, true);
  const stopPolling = effects.find(effect => effect.toString().includes('window.setInterval'))();
  historyImpl = async () => snapshot(foreignPreview, 'completed');
  poll();
  await new Promise(setImmediate);
  assert.equal(parts().input.isStreaming, false);
  assert.equal(parts().list.messages.at(-1).id, 'reply-from-server');
  assert.equal(requests.length, 0);
  stopPolling();
  endRestore();
});

test('local stop targets the admitted attempt and retries only with the next attempt number', async (t) => {
  const view = localHarness(t);
  const finishing = view.input.onSendMessage('Remember Cedar.');
  const first = requests[0];
  assert.equal(parts().input.stopDisabled, true);
  first.callbacks.onAccepted();
  assert.equal(parts().input.stopDisabled, false);
  let cancelled;
  api.cancelLocalTurn = async (...args) => {
    cancelled = args;
    historyImpl = async () => snapshot(first.payload.turn_id, 'cancelled');
  };
  parts().input.onStopStream();
  await new Promise(setImmediate);
  assert.deepEqual(cancelled, ['server-session', first.payload.turn_id, 1]);
  assert.equal(first.signal.aborted, true);
  first.callbacks.onDelta('Late output cannot appear');
  first.resolve();
  await finishing;
  assert.equal(parts().list.messages.length, 1);
  const retry = buttonWithText(parts().tree, 'Retry response');
  retry.props.onClick();
  assert.equal(requests[1].payload.turn_id, first.payload.turn_id);
  assert.equal(requests[1].payload.attempt, 2);
  historyImpl = async () => snapshot(first.payload.turn_id, 'completed', 2);
  requests[1].resolve();
  await new Promise(setImmediate);
  assert.deepEqual(parts().list.messages.map(message => message.id), [first.payload.turn_id, 'reply-from-server']);
});

test('ambiguous submission exposes an explicit resend of the same attempt', async (t) => {
  const view = localHarness(t);
  const firstSend = view.input.onSendMessage('Remember Cedar.');
  const first = requests[0];
  historyImpl = async () => ({id:'server-session', title:'Conversation', messages:[]});
  first.resolve();
  await firstSend;
  assert.equal(parts().input.sendBlocked, true);
  buttonWithText(parts().tree, 'Resend same attempt').props.onClick();
  assert.deepEqual(requests[1].payload, first.payload);
  historyImpl = async () => snapshot(first.payload.turn_id, 'completed');
  requests[1].resolve();
  await new Promise(setImmediate);
  assert.equal(parts().list.messages.length, 2);
});
test('confirmed deletion of active chat aborts and ignores stale stream',async()=>{let v=setup();let pending=v.input.onSendMessage('Old');requests[0].callbacks.onDelta('partial');v=parts();v.tree.props.children[0].props.children[0].props.children[0].props.onClick();v=parts();v.sidebar.onNewChat();assert.equal(requests[0].signal.aborted,true);requests[0].callbacks.onDelta('late');requests[0].resolve();await pending;v=parts();assert.deepEqual(v.list.messages,[]);assert.equal(v.input.isStreaming,false)});

test('approval event keeps composer locked until stream terminal event',async()=>{let v=setup();let pending=v.input.onSendMessage('work');let c=requests[0].callbacks;c.onApprovalRequired({task_id:'t',approval_id:'a',step_id:'s',tool_name:'write'});v=parts();assert.equal(v.input.isStreaming,true);assert.equal(v.list.messages[1].pendingApproval.status,'pending');await v.input.onSendMessage('another message');assert.equal(requests.length,1);c.onDone('server-session','fake');requests[0].resolve();await pending;v=parts();assert.equal(v.input.isStreaming,false);assert.equal(v.list.messages[1].workflowStatus,'awaiting_approval')});

test('a forbidden owned-history reconciliation withdraws provisional output', async t => {
  const view = localHarness(t);
  global.sessionStorage = { removeItem() {} };
  const pending = view.input.onSendMessage('Check reading');
  const request = requests[0];
  request.callbacks.onAccepted();
  request.callbacks.onDelta('Provisional reading');
  historyImpl = async () => { throw Object.assign(new Error('private diagnostic'), { status: 403 }); };
  request.resolve();
  await pending;
  assert.deepEqual(parts().list.messages, []);
  assert.equal(slots[3], '');
  assert.equal(requests.length, 1);
});

test('template handoff reports deferral and allows a new explicit confirmation after rejection recovery', async t => {
  const view = localHarness(t);
  const oldDocument = global.document;
  global.document = { getElementById: () => null };
  t.after(() => { global.document = oldDocument; });
  const localSetup = () => find(parts().tree, LocalWorkflowSetup).props;
  const drawer = () => find(parts().tree, mocks['./WorkflowTemplates'].WorkflowTemplates)?.props;
  const command = {
    session_id: 'server-session', turn_id: 'template-turn', attempt: 1, model: textModel, message: 'Bound question',
    workflow_template: { confirmed: true, preview: 'a'.repeat(64), expires_at: 2_000_000_000,
      configuration: { template_id: 'technical_document_analysis', version: 1, question: 'Bound question', sources: [] } },
  };
  const pending = view.input.onSendMessage('Remember Cedar.');
  localSetup().onTemplates();
  assert.equal(drawer().onConfirm(command), false);
  assert.equal(requests.length, 1);
  historyImpl = async () => snapshot(requests[0].payload.turn_id, 'completed');
  requests[0].resolve();
  await pending;

  const handoff = drawer().onConfirm;
  assert.equal(handoff({ ...command, session_id: 'previous-session' }), false);
  assert.equal(handoff(command), true);
  assert.equal(handoff(command), false);
  assert.equal(drawer(), undefined);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].payload.workflow_template, command.workflow_template);
  assert.equal('model' in requests[1].payload, false);
  const historyReads = [];
  historyImpl = async id => {
    historyReads.push(id);
    return { id: 'server-session', title: 'Conversation', messages: [] };
  };
  requests[1].callbacks.onError('Template preview expired. Prepare a new preview.', { status: 409 });
  requests[1].resolve();
  await new Promise(setImmediate);
  assert.equal(requests.length, 2);
  assert.deepEqual(historyReads, [command.session_id]);

  assert.doesNotMatch(JSON.stringify(parts().tree), /final outcome is unknown/);
  assert.equal(button(parts().tree, 'Resend same attempt'), undefined);
  localSetup().onTemplates();
  assert.equal(drawer().onConfirm({ ...command, turn_id: 'fresh-template-turn' }), true);
  assert.equal(requests.length, 3);
  historyImpl = async () => snapshot('fresh-template-turn', 'completed');
  requests[2].resolve();
  await new Promise(setImmediate);
});

function beginConfirmedTemplate(t) {
  localHarness(t);
  const oldDocument = global.document;
  global.document = { getElementById: () => null };
  t.after(() => { global.document = oldDocument; });
  find(parts().tree, LocalWorkflowSetup).props.onTemplates();
  const drawer = find(parts().tree, mocks['./WorkflowTemplates'].WorkflowTemplates).props;
  assert.equal(drawer.onConfirm({
    session_id: 'server-session', turn_id: 'original-template-turn', attempt: 1, model: textModel, message: 'Bound question',
    workflow_template: { confirmed: true, preview: 'a'.repeat(64), expires_at: 2_000_000_000,
      configuration: { template_id: 'technical_document_analysis', version: 1, question: 'Bound question', sources: [] } },
  }), true);
  return requests[0];
}

for (const outcome of ['completed', 'running', 'unknown', 'another-turn']) {
  test(`interrupted template reconciles the original attempt when the result is ${outcome}`, async t => {
    const request = beginConfirmedTemplate(t);
    const { session_id: session, turn_id: turn, attempt } = request.payload;
    const reads = [];
    historyImpl = async id => {
      reads.push(id);
      if (outcome === 'unknown') return { ...snapshot(turn, 'running'), messages: [] };
      if (outcome === 'another-turn') return snapshot('other-saved-turn', 'completed');
      return snapshot(turn, outcome, attempt);
    };
    request.callbacks.onAccepted();
    request.callbacks.onDelta('Unsaved template text');
    request.callbacks.onError('Connection interrupted');
    request.resolve();
    await new Promise(setImmediate);
    assert.deepEqual(reads, [session]);
    const view = parts();
    assert.doesNotMatch(JSON.stringify(view.tree), /Unsaved template text/);
    if (outcome === 'unknown') {
      assert.match(JSON.stringify(view.tree), /final outcome is unknown/);
      assert.deepEqual(view.list.messages, []);
    } else if (outcome === 'another-turn') {
      assert.match(JSON.stringify(view.tree), /final outcome is unknown/);
      assert.equal(view.list.messages[0].id, 'other-saved-turn');
    } else {
      assert.deepEqual([view.list.messages[0].id, view.list.messages[0].localTurn.attempt], [turn, attempt]);
      assert.equal(view.list.messages[0].localTurn.state, outcome);
      assert.equal(view.list.messages.some(message => message.id === 'reply-from-server'), outcome === 'completed');
    }
    if (outcome === 'running') {
      const cancellations = [];
      api.cancelLocalTurn = async (...ids) => {
        cancellations.push(ids);
        historyImpl = async () => snapshot(turn, 'cancelled', attempt);
      };
      view.input.onStopStream();
      await new Promise(setImmediate);
      assert.deepEqual(cancellations, [[session, turn, attempt]]);
      assert.equal(parts().list.messages[0].localTurn.state, 'cancelled');
      assert.equal(parts().list.messages.length, 1);
    }
    assert.equal(requests.length, 1);
  });
}

test('late template history and stream callbacks cannot populate a replacement conversation', async t => {
  const request = beginConfirmedTemplate(t);
  const { turn_id: turn } = request.payload;
  let completeRead;
  historyImpl = id => {
    assert.equal(id, 'server-session');
    return new Promise(resolve => { completeRead = resolve; });
  };
  request.callbacks.onAccepted();
  request.resolve();
  await new Promise(setImmediate);
  find(parts().tree, LocalWorkflowSetup).props.onHistory('conversations');
  parts().sidebar.onSelectSession({ id: 'replacement', title: 'Replacement', messages: [
    { id: 'replacement-message', role: 'user', content: 'New conversation', timestamp: '' },
  ] });
  request.callbacks.onDelta('Obsolete callback');
  completeRead(snapshot(turn, 'completed'));
  await new Promise(setImmediate);
  assert.equal(request.signal.aborted, true);
  assert.deepEqual(parts().list.messages.map(message => message.id), ['replacement-message']);
  assert.equal(requests.length, 1);
});

test('opening a library workflow pins its exact saved attempt and review destinations perform no submission', async t => {
  const view = localHarness(t);
  const ctx = mocks['../../context/WorkbenchContext'];
  const originalWorkbench = ctx.useWorkbench;
  const oldDocument = global.document;
  const clicked = [];
  global.document = { getElementById: id => id === 'local-saved-investigations'
    ? { click: () => clicked.push(id) } : null };
  ctx.useWorkbench = () => ({ ...originalWorkbench(), historyRetention: 'durable',
    capabilities: { local_knowledge: { available: true } } });
  t.after(() => { global.document = oldDocument; ctx.useWorkbench = originalWorkbench; });
  const [turn, reply] = evidencePair('exact-turn');
  turn.localTurn.attempt = 2;
  turn.localTurn.template = { id: 'technical_document_analysis', version: 1 };
  const [other, otherReply] = evidencePair('latest');
  other.localTurn.attempt = 1;
  const reads = [];
  historyImpl = async id => {
    reads.push(id);
    return { id, title: 'Saved', messages: [turn, reply, other, otherReply] };
  };
  openHistory(view.tree);
  await parts().sidebar.workflows.onOpen({
    session_id: 'owned-session', id: turn.id, attempt: 2, plan_revision: null,
  }, 'open', new AbortController().signal);
  const activity = () => find(parts().tree, mocks['./LocalWorkflowActivity'].LocalWorkflowActivity).props;
  assert.deepEqual(reads, ['owned-session']);
  assert.equal(activity().sessionId, 'owned-session');
  assert.equal(activity().selectedByHistory.turn, turn.id);
  assert.equal(activity().selectedByHistory.attempt, 2);
  assert.equal(parts().list.focusMessageId, reply.id);
  const destinations = activity();
  destinations.onReview({ turn: turn.id, attempt: 2 });
  assert.equal(find(parts().tree, LocalDraftPanel).props.activityReviewTurnId, turn.id);
  destinations.onOpenInvestigations();
  assert.deepEqual(clicked, ['local-saved-investigations']);
  openHistory(parts().tree);
  parts().sidebar.onSelectSession({ id: 'different', title: 'New conversation', messages: [other, otherReply] });
  destinations.onReview({ turn: turn.id, attempt: 2 });
  destinations.onOpenInvestigations();
  assert.deepEqual(clicked, ['local-saved-investigations']);
  assert.equal(find(parts().tree, LocalDraftPanel).props.activityReviewTurnId, undefined);
  assert.equal(activity().selectedByHistory, undefined);
  assert.equal(requests.length, 0);
});

test('a late workflow library read cannot pin an attempt in a replacement conversation', async t => {
  const view = localHarness(t);
  let completeRead;
  historyImpl = () => new Promise(resolve => { completeRead = resolve; });
  openHistory(view.tree);
  const open = parts().sidebar.workflows.onOpen({
    session_id: 'server-session', id: 'old-turn', attempt: 1, plan_revision: null,
  }, 'open', new AbortController().signal);
  const next = evidencePair('new-turn');
  parts().sidebar.onSelectSession({ id: 'replacement', title: 'Replacement', messages: next });
  completeRead(snapshot('old-turn', 'completed'));
  await open;
  const current = parts();
  const activity = find(current.tree, mocks['./LocalWorkflowActivity'].LocalWorkflowActivity).props;
  assert.equal(activity.sessionId, 'replacement');
  assert.equal(activity.selectedByHistory, undefined);
  assert.deepEqual(current.list.messages, next);
  assert.equal(requests.length, 0);
});

test('workflow opening rejects owned history missing the exact requested attempt without switching conversations', async t => {
  const view = localHarness(t);
  const [turn, reply] = evidencePair('same-turn');
  turn.localTurn.attempt = 2;
  historyImpl = async id => ({ id, title: 'Other', messages: [turn, reply] });
  openHistory(view.tree);
  await assert.rejects(parts().sidebar.workflows.onOpen({
    session_id: 'another-owned-session', id: turn.id, attempt: 1, plan_revision: null,
  }, 'open', new AbortController().signal), /saved attempt is no longer available/i);
  const current = parts();
  const activity = find(current.tree, mocks['./LocalWorkflowActivity'].LocalWorkflowActivity).props;
  assert.equal(activity.sessionId, 'server-session');
  assert.equal(activity.selectedByHistory, undefined);
  assert.equal(requests.length, 0);
});

test('template reconfiguration reads authorized history without selecting sources or submitting work', async t => {
  const view = localHarness(t);
  const item = { session_id: 'old-session', id: 'old-turn', attempt: 1,
    template: { id: 'technical_document_analysis', version: 1 } };
  const refs = [{ source_id: 'manual', revision: 3, digest: 'f'.repeat(64), label: 'Old manual' }];
  const [turn] = evidencePair(item.id);
  Object.assign(turn.localTurn, { attempt: 1, template: item.template, knowledge_scope: { mode: 'selected', sources: refs } });
  historyImpl = async id => ({ id, title: 'Historical', messages: [turn] });
  openHistory(view.tree);
  await parts().sidebar.workflows.onConfigureTemplate(item, new AbortController().signal);
  const drawer = () => find(parts().tree, mocks['./WorkflowTemplates'].WorkflowTemplates);
  assert.deepEqual(drawer().props.historicalContext, { template: item.template, objective: turn.content, sources: refs });
  assert.equal(parts().input.sessionId, 'server-session');
  assert.equal(requests.length, 0);

  openHistory(parts().tree);
  let finish;
  historyImpl = () => new Promise(resolve => { finish = resolve; });
  const pending = parts().sidebar.workflows.onConfigureTemplate(item, new AbortController().signal);
  parts().sidebar.onSelectSession({ id: 'replacement', title: 'Replacement', messages: [] });
  finish({ id: item.session_id, title: 'Historical', messages: [turn] });
  await pending;
  assert.equal(drawer()?.props.historicalContext, undefined);
  assert.equal(requests.length, 0);
});

test('citation navigation rejects a foreign or obsolete reply and creates no submission', t => {
  localHarness(t);
  const context = mocks['../../context/WorkbenchContext'];
  const previous = context.useWorkbench;
  const savedDocument = global.document;
  let opened = 0;
  global.document = { getElementById: id => id === 'local-saved-investigations' ? { click: () => opened++ } : null };
  context.useWorkbench = () => ({ ...previous(), historyRetention: 'durable', capabilities: { local_knowledge: { available: true } } });
  t.after(() => { context.useWorkbench = previous; global.document = savedDocument; });
  const [turn, reply] = evidencePair('turn');
  turn.localTurn.attempt = 1;
  const source = { source_id: 'source', revision: 1, digest: 'a'.repeat(64), passages: 1, document: { format: 'pdf' } };
  const panel = () => find(parts().tree, LocalKnowledgePanel).props;
  openHistory(parts().tree);
  parts().sidebar.onSelectSession({ id: 'server-session', title: 'Session', messages: [turn, reply] });
  panel().onTemplateInventory([source]);
  const handoff = parts().list.onCitationHandoff;
  const controller = new AbortController();
  const cue = { owner: 'a', sessionId: 'server-session', turnId: turn.id, attempt: 1, messageId: reply.id,
    signal: controller.signal, citation: { ...source, document_locator: { format: 'pdf', page: 1, block: 1 } } };
  handoff({ ...cue, owner: 'another-owner' });
  handoff({ ...cue, messageId: 'different-reply' });
  handoff({ ...cue, attempt: 2 });
  assert.equal(panel().citationHandoff, undefined);
  handoff(cue);
  assert.equal(panel().citationHandoff, cue);
  assert.equal(opened, 1);
  if (!parts().sidebar) openHistory(parts().tree);
  parts().sidebar.onSelectSession({ id: 'replacement', title: 'Replacement', messages: [] });
  handoff(cue);
  assert.equal(panel().citationHandoff, undefined);
  assert.equal(opened, 1);
  assert.equal(requests.length, 0);
});
