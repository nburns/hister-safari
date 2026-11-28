// Retry only a confirmed CSRF-rejected, token-authenticated HTML upload to the
// configured HTTPS server. Safari native messaging is unavailable to webpages
// and content scripts. No generic fetch proxy is exposed through runtime messages.
(function installSafariNativeUpload() {
  'use strict';
  if (typeof chrome === 'undefined' || !chrome.storage?.local || !chrome.runtime?.sendNativeMessage) return;

  const originalFetch = globalThis.fetch.bind(globalThis);
  const results = new WeakMap();
  globalThis.histerSafariNativeUploadResults = results;

  async function isCSRFMismatch(response) {
    const reader = response.clone().body?.getReader();
    if (!reader) return false;
    let timer;
    try {
      return await Promise.race([
        (async () => {
          const decoder = new TextDecoder();
          let text = '';
          let bytes = 0;
          while (bytes < 1024) {
            const { value, done } = await reader.read();
            if (done) return text.trim() === 'CSRF token mismatch';
            text += decoder.decode(value.subarray(0, 1024 - bytes), { stream: true });
            bytes += value.length;
          }
          return false;
        })(),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 3000); }),
      ]);
    } catch (_) {
      return false;
    } finally {
      clearTimeout(timer);
      void reader.cancel().catch(() => {});
    }
  }

  function sendUpload(message) {
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve({ ok: false, errorCode: 'native-timeout' }), 55000);
      try {
        // Safari ignores application.id and routes to this extension's handler.
        chrome.runtime.sendNativeMessage('application.id', message, response => {
          clearTimeout(timer);
          resolve(chrome.runtime.lastError ? { ok: false, errorCode: 'native-unavailable' } : response);
        });
      } catch (_) {
        clearTimeout(timer);
        resolve({ ok: false, errorCode: 'native-unavailable' });
      }
    });
  }

  globalThis.fetch = async function nativeUploadFetch(input, init) {
    const response = await originalFetch(input, init);
    // Upstream sends JSON strings; never replay a Request/stream, another
    // endpoint, an HTTP URL, an auth error, or an unconfirmed generic 403.
    if (response.status !== 403 || init?.method?.toUpperCase() !== 'POST' || typeof init.body !== 'string') return response;
    try {
      const url = new URL(typeof input === 'string' ? input : input.href);
      if (url.protocol !== 'https:' || !url.pathname.endsWith('/api/add')) return response;
      const headers = new Headers(init.headers);
      const token = headers.get('X-Access-Token')?.trim();
      if (!token || !headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) return response;
      const settings = await chrome.storage.local.get(['histerURL', 'histerToken']);
      if (!settings.histerURL || token !== settings.histerToken?.trim()) return response;
      const serverURL = new URL(settings.histerURL);
      if (serverURL.protocol !== 'https:' || serverURL.username || serverURL.password || serverURL.search || serverURL.hash) return response;
      const expected = new URL(serverURL.href.replace(/\/+$/, '') + '/api/add');
      if (url.href !== expected.href || !(await isCSRFMismatch(response))) return response;

      const forwarded = new Headers(headers);
      for (const name of ['Cookie', 'Cookie2', 'Origin', 'Host', 'Authorization', 'X-Access-Token', 'X-CSRF-Token', 'Proxy-Authorization']) {
        forwarded.delete(name);
      }
      const reply = await sendUpload({
        type: 'hister.upload.v1',
        serverURL: serverURL.href,
        accessToken: token,
        headers: Object.fromEntries(forwarded),
        body: init.body,
      });
      if (!reply?.ok || !Number.isInteger(reply.status) || reply.status < 200 || reply.status > 599 || typeof reply.body !== 'string') {
        const knownErrors = ['native-timeout', 'native-unavailable', 'invalid-request', 'request-too-large', 'network-error', 'response-too-large'];
        results.set(response, {
          transport: 'browser',
          nativeError: knownErrors.includes(reply?.errorCode) ? reply.errorCode : 'native-invalid-response',
        });
        return response;
      }
      const nativeResponse = new Response([204, 205, 304].includes(reply.status) ? null : reply.body, {
        status: reply.status,
        headers: { 'Content-Type': 'text/plain; charset=UTF-8' },
      });
      results.set(nativeResponse, { transport: 'native', browserStatus: 403 });
      return nativeResponse;
    } catch (_) {
      // Keep the original response available; never log request/header values.
      return response;
    }
  };
})();
