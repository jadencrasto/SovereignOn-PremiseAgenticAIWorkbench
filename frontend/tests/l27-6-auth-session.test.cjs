const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const React = require('react');

function load(file, mocks = {}) {
  const filename = path.resolve(__dirname, '../src', file);
  const mod = new Module(filename, module);
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = name => Object.hasOwn(mocks, name) ? mocks[name] : original(name);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true,
  } }).outputText, filename);
  return mod.exports;
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const first = { id: 'first', role: 'admin' };
const second = { id: 'second', role: 'viewer' };

async function fixture(t) {
  const original = { fetch: global.fetch, BroadcastChannel: global.BroadcastChannel };
  const client = load('api/client.ts');
  const auth = load('api/auth.ts', { './client': client });
  const state = [];
  const messages = [];
  let cursor = 0;
  let mount;
  let cleanup;
  let channel;
  global.fetch = async () => Response.json(first);
  global.BroadcastChannel = class {
    constructor() { channel = this; }
    postMessage(message) { messages.push(message); }
    close() {}
  };
  const { AuthProvider } = load('context/AuthContext.tsx', {
    '../api/auth': auth, '../api/client': client,
    react: {
      ...React,
      useState(initial) {
        const index = cursor++;
        if (!(index in state)) state[index] = initial;
        return [state[index], value => { state[index] = value; }];
      },
      useRef(initial) {
        return state[cursor++] ??= { current: initial };
      },
      useEffect(effect) { if (!cleanup) mount = effect; },
    },
  });
  const render = () => {
    cursor = 0;
    return AuthProvider({ children: null }).props.value;
  };
  render();
  cleanup = mount();
  t.after(() => { cleanup(); Object.assign(global, original); });
  await settle();
  assert.deepEqual(render().user, first);
  return { client, auth, render, messages, channel };
}

test('a protected 401 clears the identity and a pending profile refresh cannot restore it', async t => {
  const { client, render } = await fixture(t);
  let resolveProfile;
  global.fetch = url => url.endsWith('/me')
    ? new Promise(resolve => { resolveProfile = resolve; })
    : Promise.resolve(Response.json({ detail: 'synthetic private server detail' }, { status: 401 }));
  const staleProfile = render().refreshUser();
  await assert.rejects(client.apiRequest('/api/tasks'), { message: 'Your session ended. Sign in again.', status: 401 });
  assert.equal(render().isAuthenticated, false);
  assert.equal(render().role, 'viewer');
  resolveProfile(Response.json(first));
  await staleProfile;
  assert.equal(render().user, null);
});

test('a late response from a previous session cannot clear a newer login', async t => {
  const { client, render } = await fixture(t);
  let resolveOld;
  global.fetch = url => url.endsWith('/login')
    ? Promise.resolve(Response.json({ user: second }))
    : new Promise(resolve => { resolveOld = resolve; });
  const old = client.sessionFetch('/api/audit/events');
  await render().login('synthetic-user', 'synthetic-password');
  resolveOld(new Response(null, { status: 401 }));
  await old;
  assert.deepEqual(render().user, second);
});

test('password confirmation ends this browser session and notifies the other tabs', async t => {
  const { auth, render, messages } = await fixture(t);
  let finish;
  global.fetch = () => new Promise(resolve => { finish = resolve; });
  const operation = auth.changePasswordApi('synthetic-old', 'synthetic-new');
  assert.deepEqual(render().user, first);
  finish(Response.json({ message: 'Password updated.' }));
  await operation;
  assert.equal(render().user, null);
  assert.equal(render().isLoading, false);
  assert.deepEqual(messages, ['invalidated']);
});

test('password failures present fixed messages and keep the session on non-401 failures', async t => {
  const { auth, render, messages } = await fixture(t);
  for (const status of [400, 422, 503, 401]) {
    global.fetch = async () => Response.json({ detail: 'synthetic private server detail' }, { status });
    await assert.rejects(auth.changePasswordApi('synthetic-old', 'synthetic-new'),
      error => !error.message.includes('private'));
    assert.deepEqual(render().user, status === 401 ? null : first);
  }
  assert.deepEqual(messages, []);
});

test('a password change in another tab fences pending profile data', async t => {
  const { channel, render } = await fixture(t);
  let resolveProfile;
  global.fetch = () => new Promise(resolve => { resolveProfile = resolve; });
  const pending = render().refreshUser();
  channel.onmessage({ data: 'invalidated' });
  resolveProfile(Response.json(first));
  await pending;
  assert.equal(render().user, null);
  assert.equal(render().isLoading, false);
});
