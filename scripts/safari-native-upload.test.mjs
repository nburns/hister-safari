import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../patches/safari-native-upload.js', import.meta.url), 'utf8');
const serverURL = 'https://server.test/hister';
const uploadURL = serverURL + '/api/add';
function options() {
  return { method: 'POST', headers: { 'X-Access-Token': 'test-token', 'Content-Type': 'application/json', Cookie: 'private-cookie' }, body: '{"url":"https://page.test/","html":"private-page"}' };
}

function harness({ status = 403, body = 'CSRF token mismatch\n', settings = { histerURL: serverURL, histerToken: 'test-token' }, reply = { ok: true, status: 201, body: '' } } = {}) {
  const messages = [];
  const calls = [];
  const originalResponse = new Response(body, { status });
  const context = vm.createContext({
    URL, Headers, Response, TextDecoder, setTimeout, clearTimeout,
    fetch(input, init) { calls.push({ input, init }); return Promise.resolve(originalResponse); },
    chrome: {
      storage: { local: { get: async () => settings } },
      runtime: {
        sendNativeMessage(application, message, callback) {
          messages.push({ application, message });
          callback(reply);
        },
      },
    },
  });
  vm.runInContext(source, context);
  return { context, calls, messages, originalResponse };
}

test('confirmed CSRF failure retries exactly once to configured subpath via native handler', async () => {
  const h = harness();
  const response = await h.context.fetch(uploadURL, options());
  assert.equal(response.status, 201);
  assert.equal(h.calls.length, 1);
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].application, 'application.id');
  assert.equal(h.messages[0].message.serverURL, serverURL);
  assert.equal(h.messages[0].message.accessToken, 'test-token');
  assert.equal(h.messages[0].message.body, options().body);
  assert.equal(h.messages[0].message.headers.cookie, undefined);
  assert.equal(h.messages[0].message.headers['x-access-token'], undefined);
  assert.equal(h.context.histerSafariNativeUploadResults.get(response).transport, 'native');
  assert.equal(await h.originalResponse.text(), 'CSRF token mismatch\n');
});

for (const [name, setup, url, request] of [
  ['successful upload', { status: 201, body: '' }, uploadURL, options()],
  ['empty auth rejection', { body: '' }, uploadURL, options()],
  ['different server', {}, 'https://other.test/hister/api/add', options()],
  ['different subpath', {}, 'https://server.test/other/api/add', options()],
  ['different endpoint', {}, serverURL + '/api/delete', options()],
  ['plain HTTP', { settings: { histerURL: 'http://server.test/hister', histerToken: 'test-token' } }, 'http://server.test/hister/api/add', options()],
  ['token changed', { settings: { histerURL: serverURL, histerToken: 'new-token' } }, uploadURL, options()],
  ['missing token', {}, uploadURL, { ...options(), headers: { 'Content-Type': 'application/json' } }],
  ['non-JSON upload', {}, uploadURL, { ...options(), headers: { 'X-Access-Token': 'test-token', 'Content-Type': 'text/plain' } }],
  ['GET request', {}, uploadURL, { ...options(), method: 'GET' }],
]) {
  test(`does not native-retry ${name}`, async () => {
    const h = harness(setup);
    assert.equal(await h.context.fetch(url, request), h.originalResponse);
    assert.equal(h.messages.length, 0);
  });
}

test('native failures retain browser response and expose only a known error code', async () => {
  const h = harness({ reply: { ok: false, errorCode: 'network-error' } });
  const response = await h.context.fetch(uploadURL, options());
  assert.equal(response, h.originalResponse);
  assert.equal(h.context.histerSafariNativeUploadResults.get(response).nativeError, 'network-error');
});

test('unrecognized native errors do not leak native payload details into diagnostics', async () => {
  const h = harness({ reply: { ok: false, errorCode: 'SECRET token failure' } });
  const response = await h.context.fetch(uploadURL, options());
  const diagnostic = h.context.histerSafariNativeUploadResults.get(response);
  assert.equal(diagnostic.nativeError, 'native-invalid-response');
  assert.equal(JSON.stringify(diagnostic).includes('SECRET'), false);
});

test('native permission/IPC failure is reported without logging raw runtime error', async () => {
  const h = harness();
  h.context.chrome.runtime.sendNativeMessage = (_, __, callback) => {
    h.context.chrome.runtime.lastError = { message: 'PRIVATE error' };
    callback();
    delete h.context.chrome.runtime.lastError;
  };
  const response = await h.context.fetch(uploadURL, options());
  assert.equal(h.context.histerSafariNativeUploadResults.get(response).nativeError, 'native-unavailable');
});

test('native redirect stays a redirect, not an automatic browser retry', async () => {
  const h = harness({ reply: { ok: true, status: 302, body: '' } });
  const response = await h.context.fetch(uploadURL, options());
  assert.equal(response.status, 302);
  assert.equal(h.calls.length, 1);
  assert.equal(h.messages.length, 1);
});

test('diagnostic wrapper reports final native result without persisting upload secrets', { timeout: 2000 }, async () => {
  const h = harness();
  let save;
  const saved = new Promise(resolve => { save = resolve; });
  h.context.chrome.storage.local.set = async values => { save(values); };
  vm.runInContext(readFileSync(new URL('../patches/safari-diagnostics.js', import.meta.url), 'utf8'), h.context);
  assert.equal((await h.context.fetch(uploadURL, options())).status, 201);
  const values = await saved;
  const diagnostic = values.histerSafariLastUpload;
  assert.equal(diagnostic.httpStatus, 201);
  assert.equal(diagnostic.transport, 'native');
  assert.equal(diagnostic.browserStatus, 403);
  for (const secret of ['test-token', 'private-cookie', 'private-page', 'server.test', 'page.test']) {
    assert.equal(JSON.stringify(values).includes(secret), false);
  }
});
