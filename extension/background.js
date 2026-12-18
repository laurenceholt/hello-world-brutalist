import {
  createReplayPlan,
  createSanitizedReport,
  normalizeIxlData,
} from "./discovery.js";

const IXL_ANALYTICS_URL = "https://www.ixl.com/analytics";
const MAX_WAIT_MS = 210000;
const MAX_DISCOVERY_WAIT_MS = 60000;
const jobs = new Map();
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validRequestId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9-]{8,80}$/.test(value);
}

async function sendWithTimeout(tabId, message, timeoutMs = 7000) {
  let timeout;
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, message),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("The tab did not respond in time")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

function progress(job, state, message) {
  const signature = `${state}|${message}`;
  const now = Date.now();
  if (job.lastProgress === signature && now - job.lastProgressAt < 6000) return;
  job.lastProgress = signature;
  job.lastProgressAt = now;
  chrome.tabs.sendMessage(job.appTabId, {
    type: "ixl-poc:progress",
    requestId: job.requestId,
    state,
    message,
  }).catch(() => {});
}

async function waitForDiscovery(job) {
  const deadline = Date.now() + MAX_WAIT_MS;
  let signature = "";
  let stableSince = Date.now();
  let analyticsStartedAt = null;

  while (Date.now() < deadline) {
    if (job.cancelled) throw codedError("CANCELLED", "The request was cancelled.");
    let tab;
    try {
      tab = await chrome.tabs.get(job.ixlTabId);
    } catch {
      throw codedError("IXL_TAB_CLOSED", "The IXL tab was closed before data collection finished.");
    }

    let path = "";
    try { path = new URL(tab.url).pathname; } catch { /* Wait for a committed IXL URL. */ }
    const onAnalytics = /(?:^|\/)analytics(?:\/|$)/i.test(path);

    if (!onAnalytics) {
      analyticsStartedAt = null;
      progress(job, "waiting-login", "Log in on IXL if asked, select Indy, and open her Analytics page in the IXL tab.");
    } else {
      if (analyticsStartedAt === null) analyticsStartedAt = Date.now();
      progress(job, "discovering", "Watching IXL’s own JSON requests to identify activity and skill-progress endpoints.");
      try {
        const response = await sendWithTimeout(job.ixlTabId, {
          type: "ixl-poc:get-captures",
          requestId: job.requestId,
          activate: true,
        });
        if (response?.ok && Array.isArray(response.captures)) {
          job.captures = response.captures;
          job.plan = createReplayPlan(job.captures);
          const jsonCount = job.captures.filter((capture) => capture.response !== undefined).length;
          progress(job, "discovering", `Observed ${jsonCount} JSON response${jsonCount === 1 ? "" : "s"}; ${job.plan.length} read-only replay candidate${job.plan.length === 1 ? "" : "s"} selected.`);
          const nextSignature = job.captures
            .filter((capture) => capture.status >= 200 && capture.status < 300 && capture.response !== undefined)
            .map((capture) => capture.id)
            .join(",");
          if (nextSignature !== signature) {
            signature = nextSignature;
            stableSince = Date.now();
          }
          const kinds = new Set(job.plan.flatMap((item) => item.kinds));
          const stableFor = Date.now() - stableSince;
          if (job.plan.length && ((kinds.size === 2 && stableFor >= 2500) || stableFor >= 8000)) return;
        }
      } catch {
        // The content script may not be ready while the page is navigating.
      }
      if (!job.plan.length && Date.now() - analyticsStartedAt >= MAX_DISCOVERY_WAIT_MS) {
        throw codedError(
          "ENDPOINTS_NOT_FOUND",
          "No replayable activity or skill-progress API calls were recognized within 60 seconds on this Analytics page. Open Indy’s Questions Log or skill-progress view and retry. The sanitized diagnostic report can help add an endpoint adapter.",
        );
      }
    }
    await delay(1600);
  }

  throw codedError(
    "ENDPOINTS_NOT_FOUND",
    "No replayable activity or skill-progress API calls were recognized. Open Indy’s Analytics page, wait for it to finish loading, and try again. The sanitized diagnostic report can help add an endpoint adapter.",
  );
}

async function runJob(job) {
  try {
    progress(job, "opening", "Opening IXL Analytics in a new tab.");
    const tab = await chrome.tabs.create({
      url: `${IXL_ANALYTICS_URL}#ixl-poc=${encodeURIComponent(job.requestId)}`,
      active: true,
    });
    job.ixlTabId = tab.id;

    await waitForDiscovery(job);
    if (!job.plan.length) throw codedError("ENDPOINTS_NOT_FOUND", "No safe API requests were selected for replay.");

    progress(job, "replaying", `Replaying ${job.plan.length} selected read-only API request${job.plan.length === 1 ? "" : "s"} with your existing IXL session.`);
    const replayResponse = await sendWithTimeout(job.ixlTabId, {
      type: "ixl-poc:replay",
      requestId: job.requestId,
      captureIds: job.plan.map((item) => item.captureId),
    }, 50000);
    if (!replayResponse?.ok || !Array.isArray(replayResponse.replays)) {
      throw codedError("REPLAY_FAILED", replayResponse?.error || "The extension could not replay the discovered requests.");
    }

    const kindsByCapture = new Map(job.plan.map((item) => [item.captureId, item.kinds]));
    job.replays = replayResponse.replays.map((replay) => ({ ...replay, kinds: kindsByCapture.get(replay.captureId) || [] }));
    const successful = job.replays.filter((replay) => replay.ok);
    if (!successful.length) {
      const statuses = job.replays.map((replay) => replay.status).filter(Boolean);
      const loginRequired = statuses.some((status) => status === 401 || status === 403);
      throw codedError(
        loginRequired ? "LOGIN_REQUIRED" : "REPLAY_FAILED",
        loginRequired
          ? "IXL rejected the replayed request. Log in again in the IXL tab and retry."
          : "The discovered requests did not replay successfully. IXL may require an endpoint-specific adapter or an anti-CSRF header.",
      );
    }

    progress(job, "rendering", "Normalizing Indy’s API responses and preparing the dashboard.");
    const data = normalizeIxlData(job.replays, job.captures, job.studentName);
    const failures = job.replays.filter((replay) => !replay.ok);
    if (failures.length) data.warnings.push(`${failures.length} selected request${failures.length === 1 ? "" : "s"} could not be replayed; partial results are shown.`);
    if (!data.activity.length && !data.skills.length) {
      throw codedError(
        "NO_STUDENT_DATA",
        "The API replay succeeded, but no Indy activity or skill records matched the generic response adapter. Review the sanitized diagnostic report to add the endpoint’s field mapping.",
      );
    }

    job.result = {
      ok: true,
      data,
      diagnostics: createSanitizedReport(job.captures, job.replays, job.studentName),
    };
  } catch (error) {
    job.result = {
      ok: false,
      error: {
        code: error.code || "COLLECTION_FAILED",
        message: error.message || "The IXL data request failed.",
      },
      diagnostics: createSanitizedReport(job.captures, job.replays, job.studentName),
    };
  } finally {
    if (job.ixlTabId) {
      chrome.tabs.sendMessage(job.ixlTabId, { type: "ixl-poc:clear", requestId: job.requestId }).catch(() => {});
    }
    const result = job.result || {
      ok: false,
      error: { code: "COLLECTION_FAILED", message: "The request ended unexpectedly." },
      diagnostics: createSanitizedReport([], [], job.studentName),
    };
    chrome.tabs.sendMessage(job.appTabId, {
      type: "ixl-poc:result",
      requestId: job.requestId,
      result,
    }).catch(() => {});
    chrome.tabs.update(job.appTabId, { active: true }).catch(() => {});
    jobs.delete(job.requestId);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "ixl-poc:get-data") return false;
  if (!sender.tab?.id || !validRequestId(message.requestId) || message.studentName !== "Indy") {
    sendResponse({ accepted: false, error: "Invalid app request." });
    return false;
  }
  if ([...jobs.values()].some((job) => job.appTabId === sender.tab.id)) {
    sendResponse({ accepted: false, error: "A data request is already running in this tab." });
    return false;
  }

  const job = {
    requestId: message.requestId,
    studentName: "Indy",
    appTabId: sender.tab.id,
    ixlTabId: null,
    captures: [],
    replays: [],
    plan: [],
    cancelled: false,
    createdAt: Date.now(),
  };
  jobs.set(job.requestId, job);
  sendResponse({ accepted: true });
  void runJob(job);
  return false;
});
