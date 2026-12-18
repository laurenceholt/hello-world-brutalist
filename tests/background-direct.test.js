import test from "node:test";
import assert from "node:assert/strict";
import { captureToTemplate } from "../extension/request-templates.js";
import { questionLogCapture, solutionCaptures } from "./fixtures/questions.js";

const storageKey = "ixlPoc.requestTemplates.v1";
const storedTemplate = captureToTemplate(questionLogCapture, ["activity", "skills"]);
const storageData = { [storageKey]: [storedTemplate] };
const ixlMessages = [];
const focusUpdates = [];
let runtimeListener;
let resolveResult;
const completed = new Promise((resolve) => { resolveResult = resolve; });

globalThis.chrome = {
  storage: {
    local: {
      async get(key) { return { [key]: storageData[key] || [] }; },
      async set(values) { Object.assign(storageData, values); },
    },
  },
  runtime: { onMessage: { addListener(listener) { runtimeListener = listener; } } },
  tabs: {
    async create() { return { id: 22 }; },
    async get() { return { id: 22, url: "https://www.ixl.com/analytics" }; },
    async sendMessage(tabId, message) {
      if (tabId === 1) {
        if (message.type === "ixl-poc:result") resolveResult(message.result);
        return { ok: true };
      }
      ixlMessages.push(message);
      if (message.type === "ixl-poc:ping") return { ok: true, url: "https://www.ixl.com/analytics", analytics: true };
      if (message.type === "ixl-poc:replay-templates") {
        const replays = message.templates.map((template) => {
          if (template.url === questionLogCapture.url) {
            return { captureId: template.captureId, ok: true, status: 200, response: questionLogCapture.response };
          }
          const solution = solutionCaptures.find((capture) => capture.url === template.url);
          return solution
            ? { captureId: template.captureId, ok: true, status: 200, response: solution.response }
            : { captureId: template.captureId, ok: false, status: 404, error: "Not found" };
        });
        return { ok: true, replays };
      }
      if (message.type === "ixl-poc:clear") return { ok: true };
      if (message.type === "ixl-poc:get-captures") throw new Error("Direct mode must not require guided capture polling");
      throw new Error(`Unexpected message ${message.type}`);
    },
    async update(tabId, update) { focusUpdates.push({ tabId, ...update }); },
  },
};

await import("../extension/background.js");

test("direct mode reuses templates, derives solution requests, and skips guided navigation", async () => {
  let acknowledgement;
  runtimeListener(
    { type: "ixl-poc:get-data", requestId: "direct-request-1", studentName: "Indy" },
    { tab: { id: 1 } },
    (response) => { acknowledgement = response; },
  );
  assert.deepEqual(acknowledgement, { accepted: true });

  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Direct test timed out")), 10000); });
  let result;
  try { result = await Promise.race([completed, timeout]); } finally { clearTimeout(timer); }

  assert.equal(result.ok, true);
  assert.equal(result.data.retrieval.mode, "direct");
  assert.equal(result.data.retrieval.solutionRequests, 5);
  assert.equal(result.data.questions.length, 5);
  assert.equal(result.data.analysis.length, 1);
  assert.equal(result.data.analysis[0].incorrect, 3);
  assert.ok(ixlMessages.some((message) => message.type === "ixl-poc:ping"));
  assert.ok(!ixlMessages.some((message) => message.type === "ixl-poc:get-captures"));
  assert.deepEqual(focusUpdates, [{ tabId: 1, active: true }]);
  assert.equal(storageData[storageKey].length, 1);
  assert.ok(storageData[storageKey].every((template) => !("response" in template)));
});
