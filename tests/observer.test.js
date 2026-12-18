import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const observerSource = await readFile(new URL("../extension/ixl-observer.js", import.meta.url), "utf8");
const flush = () => new Promise((resolve) => setImmediate(resolve));

class FakeHeaders {
  get(name) {
    if (name.toLowerCase() === "content-type") return "application/json";
    return null;
  }
}

class FakeResponse {
  constructor(value, status = 200) {
    this.raw = JSON.stringify(value);
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.headers = new FakeHeaders();
  }
  clone() { return new FakeResponse(JSON.parse(this.raw), this.status); }
  async text() { return this.raw; }
}

class FakeRequest {
  constructor(url, options = {}) {
    this.url = url;
    this.method = options.method || "GET";
    this.body = options.body;
  }
  clone() { return new FakeRequest(this.url, { method: this.method, body: this.body }); }
  async text() { return this.body || ""; }
}

class FakeXHR {
  open() {}
  send() {}
  addEventListener() {}
  getResponseHeader() { return "application/json"; }
}

function createObserver() {
  const listeners = [];
  const posted = [];
  const calls = [];
  const location = {
    href: "https://www.ixl.com/analytics",
    origin: "https://www.ixl.com",
    pathname: "/analytics",
    hash: "",
  };
  const payload = {
    student: { id: "synthetic", name: "Indy", email: "private@example.test" },
    sessions: [{ skillName: "Synthetic skill", questionsAnswered: 3 }],
    problems: [{ correctAnswer: "synthetic-question-content" }],
    authToken: "secret-token-value",
  };
  async function originalFetch(input, init = {}) {
    calls.push({ input: String(input), init });
    return new FakeResponse(payload);
  }
  const window = {
    fetch: originalFetch,
    addEventListener(type, listener) { if (type === "message") listeners.push(listener); },
    postMessage(message) {
      if (message.source === "ixl-poc-bridge") {
        queueMicrotask(() => listeners.forEach((listener) => listener({ source: window, origin: location.origin, data: message })));
      } else {
        posted.push(message);
      }
    },
  };
  const context = {
    window,
    location,
    URL,
    Request: FakeRequest,
    XMLHttpRequest: FakeXHR,
    crypto: globalThis.crypto,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  };
  vm.runInNewContext(observerSource, context, { filename: "ixl-observer.js" });

  async function command(type, details = {}) {
    const commandId = `test-${Math.random()}`;
    window.postMessage({ source: "ixl-poc-bridge", type, commandId, ...details }, location.origin);
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await flush();
      const response = posted.find((message) => message.commandId === commandId);
      if (response) return response;
    }
    throw new Error(`No observer response to ${type}`);
  }
  return { window, calls, command };
}

test("MAIN-world observer captures JSON, redacts secrets, and safely replays GET", async () => {
  const observer = createObserver();
  await observer.window.fetch("https://www.ixl.com/api/analytics/activity?studentId=synthetic", { headers: { Authorization: "not-copied" } });
  await observer.window.fetch("https://www.ixl.com/login", { method: "POST", body: JSON.stringify({ password: "never-capture" }) });
  await flush();

  const report = await observer.command("GET_CAPTURES");
  assert.equal(report.captures.length, 1);
  assert.equal(report.captures[0].status, 200);
  assert.equal(report.captures[0].response.authToken, "[redacted]");
  assert.equal(report.captures[0].response.student.email, "[redacted]");
  assert.equal(report.captures[0].response.problems.length, 1);
  assert.equal(report.captures[0].response.problems[0].correctAnswer, "synthetic-question-content");
  assert.ok(JSON.stringify(report).includes("synthetic-question-content"));
  assert.ok(!JSON.stringify(report).includes("secret-token-value"));
  assert.ok(!JSON.stringify(report).includes("never-capture"));

  const replay = await observer.command("REPLAY_CAPTURES", { captureIds: [report.captures[0].id] });
  assert.equal(replay.replays[0].ok, true);
  const replayCall = observer.calls.at(-1);
  assert.equal(replayCall.init.credentials, "include");
  assert.equal(replayCall.init.method, "GET");
  assert.ok(!("Authorization" in replayCall.init.headers));
  assert.ok(!("Cookie" in replayCall.init.headers));
});

test("observer replays the verified Questions Log without inventing a request body", async () => {
  const observer = createObserver();
  await observer.window.fetch("https://www.ixl.com/analytics/questions-log/run?student=synthetic&skill=synthetic", { method: "POST" });
  await flush();
  const report = await observer.command("GET_CAPTURES");
  assert.equal(report.captures.length, 1);
  assert.equal(report.captures[0].requestBody, undefined);
  assert.equal(report.captures[0].requestBodyOmitted, undefined);
  const replay = await observer.command("REPLAY_TEMPLATES", { templates: [report.captures[0]] });
  assert.equal(replay.replays[0].ok, true);
  const replayCall = observer.calls.at(-1);
  assert.equal(replayCall.init.method, "POST");
  assert.ok(!("body" in replayCall.init));
  assert.ok(!("Content-Type" in replayCall.init.headers));
});

test("observer excludes sign-in metadata but retains requested solution details", async () => {
  const observer = createObserver();
  await observer.window.fetch("https://www.ixl.com/signininfo/api", {});
  await observer.window.fetch("https://www.ixl.com/analytics/solution/12345", {});
  await flush();
  const report = await observer.command("GET_CAPTURES");
  assert.equal(report.captures.length, 1);
  assert.equal(new URL(report.captures[0].url).pathname, "/analytics/solution/12345");
});

test("observer independently blocks mutation replay and clears captures", async () => {
  const observer = createObserver();
  await observer.window.fetch("https://www.ixl.com/api/analytics/activity/delete", {});
  await flush();
  const report = await observer.command("GET_CAPTURES");
  const callsBeforeReplay = observer.calls.length;
  const replay = await observer.command("REPLAY_CAPTURES", { captureIds: [report.captures[0].id] });
  assert.equal(replay.replays[0].ok, false);
  assert.match(replay.replays[0].error, /Blocked/);
  assert.equal(observer.calls.length, callsBeforeReplay);
  await observer.command("CLEAR_CAPTURES");
  const empty = await observer.command("GET_CAPTURES");
  assert.equal(empty.captures.length, 0);
});
