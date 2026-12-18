/* Runs in IXL's MAIN world. It observes JSON API traffic, never student DOM content. */
(() => {
  if (window.__ixlPocObserverInstalled) return;
  window.__ixlPocObserverInstalled = true;

  const MAX_CAPTURES = 160;
  const MAX_BODY_CHARACTERS = 4_000_000;
  const AUTH_PATH = /(?:^|\/)(?:login|log-in|signin|signininfo|sign-in|logout|signout|auth|oauth|sso|password|token)(?:\/|$)/i;
  const QUESTIONS_LOG_PATH = "/analytics/questions-log/run";
  const MUTATION_PATH = /(?:^|\/)(?:create|update|delete|remove|submit|answer|save|start|stop|reset|set|edit|invite|purchase)(?:\/|$)/i;
  const QUERY_POST = /(?:analytics|report|query|summary|progress|usage|activity|skill|history)/i;
  const ANALYTICS_CONTEXT = /(?:^|\/)analytics(?:\/|$)/i;
  const JSON_PATH = /(?:api|analytics|report|query|summary|progress|usage|activity|skill|history|student)/i;
  const SENSITIVE_KEYS = new Set(["password", "passwd", "secret", "token", "accesstoken", "refreshtoken", "authorization", "cookie", "email"]);
  const captures = [];
  const capturesById = new Map();
  let overrideUntil = 0;

  const normalizedKey = (key) => String(key).replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  const isSensitiveKey = (key) => {
    const normalized = normalizedKey(key);
    return SENSITIVE_KEYS.has(normalized) || /(?:password|secret|token|authorization|cookie|email)$/.test(normalized) || /(?:encrypted.*login|login.*encrypted)/.test(normalized);
  };

  function makeId() {
    const values = new Uint32Array(4);
    crypto.getRandomValues(values);
    return [...values].map((value) => value.toString(16)).join("-");
  }

  function parseUrl(input) {
    try {
      const raw = typeof input === "string" || input instanceof URL ? input : input?.url;
      const url = new URL(raw, location.href);
      if (url.protocol !== "https:" || !(url.hostname === "ixl.com" || url.hostname.endsWith(".ixl.com"))) return null;
      if (AUTH_PATH.test(url.pathname)) return null;
      for (const key of url.searchParams.keys()) {
        if (isSensitiveKey(key)) return null;
      }
      return url;
    } catch {
      return null;
    }
  }

  function shouldCapture(url) {
    return Date.now() < overrideUntil || ANALYTICS_CONTEXT.test(location.pathname) || location.hash.includes("ixl-poc");
  }

  function redactJson(value, depth = 0, state = { count: 0 }) {
    if (value === null || typeof value !== "object") return value;
    if (depth > 16 || state.count > 120000) return "[truncated]";
    if (Array.isArray(value)) {
      return value.slice(0, 1000).map((item) => {
        state.count += 1;
        return redactJson(item, depth + 1, state);
      });
    }
    const result = {};
    for (const [key, child] of Object.entries(value)) {
      state.count += 1;
      if (state.count > 120000) {
        result.__truncated = true;
        break;
      }
      result[key] = isSensitiveKey(key) ? "[redacted]" : redactJson(child, depth + 1, state);
    }
    return result;
  }

  function addCapture(method, url) {
    const capture = {
      id: makeId(),
      method: String(method || "GET").toUpperCase(),
      url: url.href,
      status: 0,
      contentType: null,
      requestBody: undefined,
      response: undefined,
      timestamp: Date.now(),
    };
    captures.push(capture);
    capturesById.set(capture.id, capture);
    if (captures.length > MAX_CAPTURES) {
      const removed = captures.shift();
      capturesById.delete(removed.id);
    }
    return capture;
  }

  function parseRequestBody(capture, body) {
    if (body === null || body === undefined || typeof body === "function") return;
    if (typeof body !== "string") {
      capture.requestBodyOmitted = true;
      return;
    }
    if (body.length > 65536) {
      capture.requestBodyOmitted = true;
      return;
    }
    try {
      const parsed = JSON.parse(body);
      const serialized = JSON.stringify(redactJson(parsed));
      capture.requestBody = JSON.parse(serialized);
    } catch {
      capture.requestBodyOmitted = true;
    }
  }

  async function readResponse(response, capture) {
    try {
      const contentType = response.headers.get("content-type") || "";
      const length = Number(response.headers.get("content-length") || 0);
      if (length > MAX_BODY_CHARACTERS || (!/json/i.test(contentType) && !JSON_PATH.test(new URL(capture.url).pathname))) return;
      const text = await response.clone().text();
      if (text.length > MAX_BODY_CHARACTERS) return;
      capture.contentType = contentType;
      capture.response = redactJson(JSON.parse(text));
    } catch {
      // A non-JSON or unreadable response is simply not a replay candidate.
    }
  }

  const originalFetch = window.fetch;
  window.fetch = function observedFetch(input, init) {
    const url = parseUrl(input);
    if (!url || !shouldCapture(url)) return originalFetch.apply(this, arguments);

    const method = String(init?.method || (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET")).toUpperCase();
    const capture = addCapture(method, url);
    if (init?.body !== undefined) parseRequestBody(capture, init.body);
    else if (typeof Request !== "undefined" && input instanceof Request && method !== "GET" && method !== "HEAD") {
      input.clone().text().then((body) => parseRequestBody(capture, body)).catch(() => {});
    }

    return originalFetch.apply(this, arguments).then((response) => {
      capture.status = response.status;
      capture.contentType = response.headers.get("content-type") || "";
      void readResponse(response, capture);
      return response;
    }, (error) => {
      capture.error = "Request failed";
      throw error;
    });
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const requestMetadata = new WeakMap();

  XMLHttpRequest.prototype.open = function observedOpen(method, url, ...rest) {
    const parsed = parseUrl(url);
    if (parsed) requestMetadata.set(this, { method, url: parsed });
    else requestMetadata.delete(this);
    return originalOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function observedSend(body) {
    const metadata = requestMetadata.get(this);
    if (!metadata || !shouldCapture(metadata.url)) return originalSend.call(this, body);
    const capture = addCapture(metadata.method, metadata.url);
    parseRequestBody(capture, body);
    this.addEventListener("load", () => {
      capture.status = this.status;
      capture.contentType = this.getResponseHeader("content-type") || "";
      try {
        if (this.responseType === "json") capture.response = redactJson(this.response);
        else if (!this.responseType || this.responseType === "text") {
          const text = this.responseText;
          if (text.length <= MAX_BODY_CHARACTERS && (/json/i.test(capture.contentType) || JSON_PATH.test(metadata.url.pathname))) {
            capture.response = redactJson(JSON.parse(text));
          }
        }
      } catch {
        // Ignore unsuccessful JSON parsing without affecting IXL's own handlers.
      }
    });
    this.addEventListener("error", () => { capture.error = "Request failed"; });
    return originalSend.call(this, body);
  };

  function post(type, commandId, extra = {}) {
    window.postMessage({ source: "ixl-poc-observer", type, commandId, ...extra }, location.origin);
  }

  function hasSensitiveBodyKey(value, depth = 0) {
    if (!value || typeof value !== "object" || depth > 8) return false;
    if (Array.isArray(value)) return value.some((item) => hasSensitiveBodyKey(item, depth + 1));
    return Object.entries(value).some(([key, child]) => isSensitiveKey(key) || hasSensitiveBodyKey(child, depth + 1));
  }

  async function replayCapture(capture) {
    if (!capture || !["GET", "POST"].includes(capture.method)) {
      return { captureId: capture?.id, ok: false, error: "Unsupported replay method" };
    }
    const url = parseUrl(capture.url);
    if (!url || MUTATION_PATH.test(url.pathname)) {
      return { captureId: capture.id, ok: false, error: "Blocked by the read-only replay policy" };
    }
    if (capture.method === "POST" && (!QUERY_POST.test(url.pathname) || hasSensitiveBodyKey(capture.requestBody))) {
      return { captureId: capture.id, ok: false, error: "Blocked by the analytics POST replay policy" };
    }
    const bodyLessQuestionsLog = capture.method === "POST" && url.pathname === QUESTIONS_LOG_PATH
      && capture.requestBody === undefined;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const options = {
        method: capture.method,
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
        headers: {},
      };
      if (capture.method === "POST" && !bodyLessQuestionsLog) {
        if (!capture.requestBody || typeof capture.requestBody !== "object" || Array.isArray(capture.requestBody)) {
          return { captureId: capture.id, ok: false, error: "Missing safe JSON request body" };
        }
        options.headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(capture.requestBody);
      }
      // No original headers, cookies, or authorization values are copied.
      const response = await originalFetch.call(window, capture.url, options);
      const contentType = response.headers.get("content-type") || "";
      const text = await response.text();
      if (text.length > MAX_BODY_CHARACTERS) {
        return { captureId: capture.id, ok: false, status: response.status, error: "Replay response was too large" };
      }
      let json;
      try { json = JSON.parse(text); } catch {
        return { captureId: capture.id, ok: false, status: response.status, error: `Expected JSON but received ${contentType || "unknown content"}` };
      }
      return {
        captureId: capture.id,
        ok: response.ok,
        status: response.status,
        response: redactJson(json),
        error: response.ok ? undefined : `IXL returned HTTP ${response.status}`,
      };
    } catch (error) {
      return { captureId: capture.id, ok: false, error: error?.name === "AbortError" ? "Replay timed out" : "Replay failed" };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function replayTemplateBatch(templates) {
    const safeTemplates = templates.slice(0, 40).map((template, index) => ({
      id: String(template.captureId || template.id || `template-${index}`).slice(0, 120),
      method: String(template.method || "GET").toUpperCase(),
      url: String(template.url || "").slice(0, 8192),
      requestBody: template.requestBody,
      requestBodyOmitted: Boolean(template.requestBodyOmitted),
    }));
    const results = [];
    for (let index = 0; index < safeTemplates.length; index += 4) {
      results.push(...await Promise.all(safeTemplates.slice(index, index + 4).map((template) => replayCapture(template))));
    }
    return results;
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.source !== "ixl-poc-bridge" || typeof message.commandId !== "string") return;

    if (message.type === "GET_CAPTURES") {
      if (message.activate) overrideUntil = Date.now() + 240000;
      post("CAPTURES", message.commandId, { captures: captures.slice(-MAX_CAPTURES) });
      return;
    }
    if (message.type === "CLEAR_CAPTURES") {
      captures.splice(0).forEach((capture) => capturesById.delete(capture.id));
      overrideUntil = 0;
      post("CLEARED", message.commandId);
      return;
    }
    if (message.type === "REPLAY_TEMPLATES") {
      const templates = Array.isArray(message.templates) ? message.templates : [];
      replayTemplateBatch(templates).then((replays) => {
        post("REPLAY_RESULTS", message.commandId, { replays });
      });
      return;
    }
    if (message.type === "REPLAY_CAPTURES") {
      const ids = Array.isArray(message.captureIds) ? message.captureIds.slice(0, 2) : [];
      Promise.all(ids.map((id) => replayCapture(capturesById.get(id)))).then((replays) => {
        post("REPLAY_RESULTS", message.commandId, { replays });
      });
    }
  });
})();
