import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { stageDiagnostics } from './stage-safari-diagnostics.mjs';

const source = readFileSync(new URL('../patches/safari-diagnostics.js', import.meta.url), 'utf8');
const uploadKey = 'histerSafariLastUpload';
const settingsKey = 'histerSafariLastSettingsCheck';

function harness(fetch, data = {}, document) {
  const storage = structuredClone(data);
  const calls = [];
  let notify;
  const recorded = new Promise(resolve => { notify = resolve; });
  const context = vm.createContext({
    URL, Headers, TextDecoder, setTimeout, clearTimeout,
    ...(document ? { document } : {}),
    fetch(...args) {
      calls.push(args);
      return fetch(...args);
    },
    chrome: {
      storage: {
        local: {
          async get(keys) {
            return Object.fromEntries(keys.filter(k => k in storage).map(k => [k, storage[k]]));
          },
          async set(values) {
            Object.assign(storage, values);
            notify(values);
          },
        },
        onChanged: { addListener() {} },
      },
    },
  });
  vm.runInContext(source, context);
  return { context, storage, calls, recorded };
}

test('records CSRF rejection without consuming response or retaining private data', { timeout: 2000 }, async () => {
  const h = harness(async () => new Response('CSRF token mismatch', { status: 403 }));
  const init = {
    method: 'POST',
    headers: { 'X-Access-Token': 'SECRET-TOKEN', Cookie: 'SECRET-COOKIE' },
    credentials: 'include',
    body: JSON.stringify({ url: 'https://PRIVATE-PAGE/', html: 'PRIVATE-CONTENTS' }),
  };
  const r = await h.context.fetch('https://PRIVATE-SERVER/hister/api/add', init);
  await h.recorded;
  assert.equal(r.status, 403);
  assert.equal(await r.text(), 'CSRF token mismatch');
  assert.equal(h.storage[uploadKey].responseKind, 'csrf-mismatch');
  assert.equal(h.storage[uploadKey].tokenAttached, true);
  assert.equal(h.storage[uploadKey].context, 'background');
  assert.equal(h.calls.length, 1, 'diagnostics must not make additional requests');
  assert.equal(h.calls[0][1], init, 'outgoing request must be unchanged');
  const saved = JSON.stringify(h.storage);
  for (const secret of ['SECRET', 'PRIVATE', 'Cookie', 'html', 'CSRF token mismatch']) {
    assert.equal(saved.includes(secret), false);
  }
});

test('distinguishes empty authentication rejection from CSRF', { timeout: 2000 }, async () => {
  const h = harness(async () => new Response(null, { status: 403 }));
  await h.context.fetch('https://server/api/add', { method: 'POST' });
  await h.recorded;
  assert.equal(h.storage[uploadKey].tokenAttached, false);
  assert.equal(h.storage[uploadKey].responseKind, 'empty');
});

test('records a successful upload', { timeout: 2000 }, async () => {
  const h = harness(async () => new Response(null, { status: 201 }));
  await h.context.fetch(new Request('https://server/hister/api/add_pdf', {
    method: 'POST', headers: { 'X-Access-Token': 'secret' },
  }));
  await h.recorded;
  assert.equal(h.storage[uploadKey].httpStatus, 201);
  assert.equal(h.storage[uploadKey].tokenAttached, true);
});

test('settings observation retains only auth flags, not full config or body', { timeout: 2000 }, async () => {
  const h = harness(async () => Response.json({
    authenticated: true, canWrite: true, username: 'PRIVATE-USER', unexpected: 'SECRET',
  }));
  await h.context.fetch('https://server/hister/api/config', {
    headers: { 'X-Access-Token': 'secret' },
  });
  await h.recorded;
  assert.equal(h.storage[settingsKey].authenticated, true);
  assert.equal(h.storage[settingsKey].canWrite, true);
  assert.equal(JSON.stringify(h.storage).includes('PRIVATE'), false);
  assert.equal(JSON.stringify(h.storage).includes('SECRET'), false);
});

test('arbitrary server errors are not copied into diagnostics', { timeout: 2000 }, async () => {
  const h = harness(async () => new Response('token SECRET rejected', { status: 401 }));
  await h.context.fetch('https://server/api/add', { method: 'POST' });
  await h.recorded;
  assert.equal(h.storage[uploadKey].httpStatus, 401);
  assert.equal(JSON.stringify(h.storage).includes('SECRET'), false);
});

test('network failures remain failures and raw error text is not retained', { timeout: 2000 }, async () => {
  const error = new TypeError('PRIVATE error with SECRET token');
  const h = harness(async () => { throw error; });
  await assert.rejects(h.context.fetch('https://server/api/add', { method: 'POST' }), e => e === error);
  await h.recorded;
  assert.equal(h.storage[uploadKey].httpStatus, null);
  assert.equal(h.storage[uploadKey].responseKind, 'network-error');
  assert.equal(JSON.stringify(h.storage).includes('SECRET'), false);
});

test('unrelated requests pass through without recording anything', async () => {
  const response = new Response('favicon');
  const h = harness(async () => response);
  assert.equal(await h.context.fetch('https://page/favicon.ico'), response);
  assert.deepEqual(h.storage, {});
  assert.equal(h.calls.length, 1);
});

test('popup displays safe stored results outside the upstream app', async () => {
  const nodes = [];
  const document = {
    getElementById(id) { return id === 'app' ? {} : null; },
    createElement(tag) {
      const element = { tag, children: [], append(...children) { this.children.push(...children); }, setAttribute() {} };
      nodes.push(element);
      return element;
    },
    body: { append(node) { this.child = node; } },
  };
  harness(async () => new Response(), {
    [uploadKey]: { httpStatus: 403, context: 'background', time: 'now', tokenAttached: true, redirected: false, responseKind: 'csrf-mismatch' },
  }, document);
  // Let the asynchronous storage read cross the VM's Promise boundary.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.body.child.id, 'safari-diagnostics');
  const text = nodes.find(node => node.tag === 'pre').textContent;
  assert.match(text, /HTTP 403 \(background\)/);
  assert.match(text, /CSRF token mismatch/);
  assert.match(text, /Token supplied by extension: yes/);
});

test('an event page is recorded as background without mounting popup UI', { timeout: 2000 }, async () => {
  const document = {
    getElementById() { return null; },
    createElement() { throw new Error('must not mount UI in background page'); },
  };
  const h = harness(async () => new Response(null, { status: 201 }), {}, document);
  await h.context.fetch('https://server/api/add', { method: 'POST' });
  await h.recorded;
  assert.equal(h.storage[uploadKey].context, 'background');
  assert.equal(h.storage[uploadKey].environment, 'event page');
});

test('diagnostic storage failure does not break the original request', async () => {
  const response = new Response('CSRF token mismatch', { status: 403 });
  const h = harness(async () => response);
  h.context.chrome.storage.local.set = async () => { throw new Error('storage unavailable'); };
  assert.equal(await h.context.fetch('https://server/api/add', { method: 'POST' }), response);
  assert.equal(await response.text(), 'CSRF token mismatch');
  await new Promise(resolve => setImmediate(resolve));
});

test('staging installs external resources once and preserves upstream popup script', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hister-diagnostics-'));
  try {
    const path = join(dir, 'popup.html');
    writeFileSync(path, '<html><head></head><body><div id="app"></div><script type="module" src="popup.js"></script></body></html>');
    stageDiagnostics(dir);
    stageDiagnostics(dir);
    const html = readFileSync(path, 'utf8');
    assert.equal(html.match(/src="safari-diagnostics.js"/g).length, 1);
    assert.match(html, /src="popup.js"/);
    assert.match(html, /href="safari-diagnostics.css"/);
    assert.equal(readFileSync(join(dir, 'safari-diagnostics.js'), 'utf8'), source);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
