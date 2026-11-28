// Observe existing requests only. Never record tokens, headers, URLs, page
// contents, or raw server responses. Also runs in the popup to show results
// without depending on Safari's remote service-worker inspector.
(function installSafariDiagnostics() {
  'use strict';
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;

  const uploadKey = 'histerSafariLastUpload';
  const settingsKey = 'histerSafariLastSettingsCheck';
  // Nonpersistent background pages also have a document. Only the popup has
  // upstream's #app mount point; do not mount diagnostic UI in a background page.
  const context = typeof document !== 'undefined' && document.getElementById('app') ? 'popup' : 'background';
  const environment = context === 'popup' ? 'popup' : typeof document === 'undefined' ? 'service worker' : 'event page';

  async function readDiagnosticBody(response) {
    const reader = response.clone().body?.getReader();
    if (!reader) return '';
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    let timer;
    try {
      return await Promise.race([
        (async () => {
          while (bytes < 32768) {
            const { value, done } = await reader.read();
            if (done) return text + decoder.decode();
            const remaining = 32768 - bytes;
            text += decoder.decode(value.subarray(0, remaining), { stream: true });
            bytes += value.length;
          }
          return text;
        })(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Diagnostic read timed out')), 3000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      void reader.cancel().catch(() => {});
    }
  }

  async function record(key, metadata, response) {
    const diagnostic = {
      ...metadata,
      time: new Date().toISOString(),
      context,
      environment,
      httpStatus: response?.status ?? null,
      redirected: response?.redirected ?? false,
      responseKind: response ? 'http' : 'network-error',
    };
    const native = response && globalThis.histerSafariNativeUploadResults?.get(response);
    diagnostic.transport = native?.transport ?? 'browser';
    if (native?.browserStatus) diagnostic.browserStatus = native.browserStatus;
    if (native?.nativeError) diagnostic.nativeError = native.nativeError;
    if (response) {
      try {
        const body = await readDiagnosticBody(response);
        if (key === settingsKey) {
          const config = JSON.parse(body);
          diagnostic.authenticated = typeof config.authenticated === 'boolean' ? config.authenticated : null;
          diagnostic.canWrite = typeof config.canWrite === 'boolean' ? config.canWrite : null;
        } else if (response.status === 403 && body.includes('CSRF token mismatch')) {
          diagnostic.responseKind = 'csrf-mismatch';
        } else if (!body.trim()) {
          diagnostic.responseKind = 'empty';
        }
      } catch (_) {
        diagnostic.responseKind = 'body-unavailable';
      }
    }
    await chrome.storage.local.set({ [key]: diagnostic });
  }

  if (typeof globalThis.fetch === 'function') {
    const originalFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = function diagnosticFetch(input, init) {
      let key;
      let metadata;
      try {
        const path = new URL(typeof input === 'string' ? input : input.url ?? input.href).pathname;
        const method = (init?.method ?? input.method ?? 'GET').toUpperCase();
        if (method === 'POST' && /\/api\/(add|add_pdf)$/.test(path)) key = uploadKey;
        if (method === 'GET' && /\/api\/config$/.test(path)) key = settingsKey;
        if (key) {
          const headers = new Headers(init?.headers ?? input.headers);
          metadata = { tokenAttached: Boolean(headers.get('X-Access-Token')?.trim()) };
        }
      } catch (_) {
        // Diagnostics must never prevent an upstream request.
      }
      const result = originalFetch(input, init);
      if (!key || !metadata) return result;
      return result.then(response => {
        void record(key, metadata, response).catch(() => {});
        return response;
      }, error => {
        void record(key, metadata, null).catch(() => {});
        throw error;
      });
    };
  }

  if (context !== 'popup') return;
  const panel = document.createElement('details');
  panel.id = 'safari-diagnostics';
  const summary = document.createElement('summary');
  summary.textContent = 'Safari diagnostics';
  const privacy = document.createElement('p');
  privacy.textContent = 'Status only. No tokens or page contents recorded. Reproduce the failure, then expand this panel.';
  const output = document.createElement('pre');
  output.setAttribute('aria-live', 'polite');
  panel.append(summary, privacy, output);
  document.body.append(panel);

  const yesNo = value => value === true ? 'yes' : value === false ? 'no' : 'unknown';
  function describe(title, diagnostic) {
    if (!diagnostic) return `${title}: not observed in this build yet.`;
    const status = diagnostic.httpStatus === null ? 'network error' : `HTTP ${diagnostic.httpStatus}`;
    const lines = [
      `${title}: ${status} (${diagnostic.context})`,
      `Environment: ${diagnostic.environment ?? 'older build'}`,
      `Transport: ${diagnostic.transport ?? 'browser'}`,
      `Time: ${diagnostic.time}`,
      `Token supplied by extension: ${yesNo(diagnostic.tokenAttached)}`,
      `Redirect followed: ${yesNo(diagnostic.redirected)}`,
    ];
    if (diagnostic.browserStatus) lines.push(`Initial browser response: HTTP ${diagnostic.browserStatus}`);
    if (diagnostic.nativeError) lines.push(`Native retry failed: ${diagnostic.nativeError}`);
    if ('authenticated' in diagnostic) {
      lines.push(`Server authenticated: ${yesNo(diagnostic.authenticated)}`);
      lines.push(`Server allows writes: ${yesNo(diagnostic.canWrite)}`);
    }
    if (diagnostic.responseKind === 'csrf-mismatch') {
      lines.push('Server response: CSRF token mismatch. The popup labels all 403s Unauthorized.');
    } else if (diagnostic.responseKind === 'empty' && diagnostic.httpStatus === 403) {
      lines.push('Server response: empty 403 (authentication or proxy rejection; not confirmed CSRF).');
    } else if (diagnostic.responseKind === 'body-unavailable') {
      lines.push('Response body unavailable; do not infer a bad token from status alone.');
    }
    return lines.join('\n');
  }
  async function render() {
    try {
      const data = await chrome.storage.local.get([settingsKey, uploadKey]);
      output.textContent = [
        'Safari diagnostics v3 (native upload fallback)',
        describe('Last settings check', data[settingsKey]),
        describe('Last upload', data[uploadKey]),
      ].join('\n\n');
    } catch (_) {
      output.textContent = 'Unable to read diagnostics from extension storage.';
    }
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (settingsKey in changes || uploadKey in changes)) void render();
  });
  void render();
})();
