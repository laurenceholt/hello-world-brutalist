import test from "node:test";
import assert from "node:assert/strict";
import { activityCapture, skillsCapture, successfulReplays } from "./fixtures/captures.js";

const appMessages = [];
const ixlMessages = [];
const focusUpdates = [];
const storageData = {};
let resolveResult;
const completed = new Promise((resolve) => { resolveResult = resolve; });
let runtimeListener;
let createdTabs = 0;

globalThis.chrome = {
  storage: {
    local: {
      async get(key) { return { [key]: storageData[key] || [] }; },
      async set(values) { Object.assign(storageData, values); },
    },
  },
  runtime: {
    onMessage: { addListener(listener) { runtimeListener = listener; } },
  },
  tabs: {
    async create() { createdTabs += 1; return { id: 22 }; },
    async get() { return { id: 22, url: "https://www.ixl.com/analytics" }; },
    async sendMessage(tabId, message) {
      if (tabId === 1) {
        appMessages.push(message);
        if (message.type === "ixl-poc:result") resolveResult(message.result);
        return { ok: true };
      }
      ixlMessages.push(message);
      if (message.type === "ixl-poc:get-captures") return { ok: true, captures: [activityCapture, skillsCapture] };
      if (message.type === "ixl-poc:replay-templates") {
        const byId = new Map([activityCapture, skillsCapture].map((capture) => [capture.id, capture]));
        return { ok: true, replays: successfulReplays(message.templates.map((template) => byId.get(template.captureId))) };
      }
      if (message.type === "ixl-poc:clear") return { ok: true };
      throw new Error(`Unexpected IXL message: ${message.type}`);
    },
    async update(tabId, update) { focusUpdates.push({ tabId, ...update }); },
  },
};

await import("../extension/background.js");

test("background coordinates discovery, replay, normalization, cleanup, and app delivery", async () => {
  assert.equal(typeof runtimeListener, "function");
  let acknowledgement;
  runtimeListener(
    { type: "ixl-poc:get-data", requestId: "test-request-1", studentName: "Indy" },
    { tab: { id: 1 } },
    (response) => { acknowledgement = response; },
  );
  assert.deepEqual(acknowledgement, { accepted: true });

  let timeoutId;
  const timeout = new Promise((_, reject) => { timeoutId = setTimeout(() => reject(new Error("Background test timed out")), 10000); });
  let result;
  try {
    result = await Promise.race([completed, timeout]);
  } finally {
    clearTimeout(timeoutId);
  }
  assert.equal(result.ok, true);
  assert.equal(result.data.student.name, "Indy");
  assert.equal(result.data.activity.length, 2);
  assert.equal(result.data.skills.length, 2);
  assert.equal(result.diagnostics.captures.length, 2);
  assert.ok(!Object.hasOwn(result, "captures"));
  assert.ok(appMessages.some((message) => message.state === "discovering"));
  assert.ok(appMessages.some((message) => message.state === "replaying"));
  assert.ok(appMessages.some((message) => message.state === "rendering"));
  assert.ok(ixlMessages.some((message) => message.type === "ixl-poc:clear"));
  assert.deepEqual(focusUpdates, [{ tabId: 1, active: true }]);

  const replayMessage = ixlMessages.find((message) => message.type === "ixl-poc:replay-templates");
  assert.equal(replayMessage.templates.length, 2);
  assert.ok(!("headers" in replayMessage));
  const storedTemplates = storageData["ixlPoc.requestTemplates.v1"];
  assert.equal(storedTemplates.length, 2);
  assert.ok(storedTemplates.every((template) => !("response" in template)));
});

test("background rejects an invalid student request without opening IXL", () => {
  let acknowledgement;
  runtimeListener(
    { type: "ixl-poc:get-data", requestId: "test-request-2", studentName: "Someone else" },
    { tab: { id: 1 } },
    (response) => { acknowledgement = response; },
  );
  assert.equal(acknowledgement.accepted, false);
  assert.equal(createdTabs, 1);
});
