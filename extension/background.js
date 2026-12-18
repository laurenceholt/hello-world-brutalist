import {
  createReplayPlan,
  createSanitizedReport,
  isReplayableCapture,
  normalizeIxlData,
} from "./discovery.js";
import {
  captureToTemplate,
  createSkillExpansionTemplates,
  mergeTemplates,
} from "./request-templates.js";
import { createSolutionTemplates } from "./questions.js";

const IXL_ANALYTICS_URL = "https://www.ixl.com/analytics";
const MAX_WAIT_MS = 210000;
const MAX_DISCOVERY_WAIT_MS = 60000;
const TEMPLATE_STORAGE_KEY = "ixlPoc.requestTemplates.v1";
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

async function loadTemplates() {
  try {
    const stored = await chrome.storage.local.get(TEMPLATE_STORAGE_KEY);
    return mergeTemplates([], stored[TEMPLATE_STORAGE_KEY] || []).filter(isReplayableCapture);
  } catch {
    return [];
  }
}

async function saveTemplates(templates) {
  const safeTemplates = mergeTemplates([], templates).filter(isReplayableCapture);
  await chrome.storage.local.set({ [TEMPLATE_STORAGE_KEY]: safeTemplates });
}

async function waitForObserver(job) {
  const deadline = Date.now() + MAX_WAIT_MS;
  while (Date.now() < deadline) {
    let tab;
    try { tab = await chrome.tabs.get(job.ixlTabId); } catch {
      throw codedError("IXL_TAB_CLOSED", "The IXL tab was closed before data collection finished.");
    }
    let path = "";
    try { path = new URL(tab.url).pathname; } catch { /* Wait for the URL. */ }
    if (/(?:^|\/)(?:login|log-in|signin|sign-in)(?:\/|$)/i.test(path)) {
      progress(job, "waiting-login", "Log in directly on IXL. Your saved API requests will run automatically afterward.");
    } else {
      try {
        const response = await sendWithTimeout(job.ixlTabId, { type: "ixl-poc:ping", requestId: job.requestId });
        if (response?.ok) return;
      } catch {
        // The content script may not be ready while the page is navigating.
      }
    }
    await delay(1200);
  }
  throw codedError("LOGIN_REQUIRED", "Log in on IXL so the saved API requests can use your existing session.");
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
      progress(job, "discovering", "Watching IXL’s own JSON requests to identify activity, skill, and question endpoints.");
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

async function replayBatch(job, templates) {
  if (!templates.length) return [];
  const response = await sendWithTimeout(job.ixlTabId, {
    type: "ixl-poc:replay-templates",
    requestId: job.requestId,
    templates,
  }, 190000);
  if (!response?.ok || !Array.isArray(response.replays)) {
    throw codedError("REPLAY_FAILED", response?.error || "The extension could not replay the selected requests.");
  }
  const kindsByCapture = new Map(templates.map((template) => [template.captureId, template.kinds || []]));
  const batch = response.replays.map((replay) => ({ ...replay, kinds: kindsByCapture.get(replay.captureId) || [] }));
  job.replays.push(...batch);

  for (const template of templates) {
    if (job.captures.some((capture) => capture.id === template.captureId)) continue;
    const replay = batch.find((item) => item.captureId === template.captureId);
    job.captures.push({
      id: template.captureId,
      method: template.method,
      url: template.url,
      requestBody: template.requestBody,
      requestBodyOmitted: template.requestBodyOmitted,
      status: replay?.status || 0,
      contentType: replay?.response ? "application/json" : null,
      response: replay?.response,
      timestamp: template.timestamp || Date.now(),
    });
  }
  return batch;
}

async function replayExpandAndNormalize(job, templates, mode) {
  progress(job, "replaying", mode === "direct"
    ? `Running ${templates.length} saved read-only API request${templates.length === 1 ? "" : "s"}; no Analytics navigation is needed.`
    : `Replaying ${templates.length} learned read-only API request${templates.length === 1 ? "" : "s"}.`);
  const primary = await replayBatch(job, templates);
  if (!primary.some((replay) => replay.ok)) {
    const statuses = primary.map((replay) => replay.status).filter(Boolean);
    throw codedError(
      statuses.some((status) => status === 401 || status === 403) ? "LOGIN_REQUIRED" : "REPLAY_FAILED",
      statuses.some((status) => status === 401 || status === 403)
        ? "IXL rejected the saved request. Log in again, then let the extension refresh its request templates."
        : "The saved API requests did not replay successfully. The extension will try to learn them again.",
    );
  }

  const persistable = [...templates];
  const observations = [
    ...job.captures.filter((capture) => capture.response !== undefined).map((capture) => ({ captureId: capture.id, ok: true, response: capture.response })),
    ...job.replays,
  ];
  const expansions = createSkillExpansionTemplates(templates, observations, templates, 40);
  if (expansions.length) {
    progress(job, "replaying", `Found skill metadata; constructing Questions Log requests for ${expansions.length} additional skill${expansions.length === 1 ? "" : "s"}.`);
    await replayBatch(job, expansions);
    persistable.push(...expansions);
  }

  const solutionTemplates = createSolutionTemplates(job.replays, job.captures, 40);
  if (solutionTemplates.length) {
    progress(job, "replaying", `Retrieving ${solutionTemplates.length} question/solution record${solutionTemplates.length === 1 ? "" : "s"} for local answer analysis.`);
    await replayBatch(job, solutionTemplates);
  }

  progress(job, "rendering", "Normalizing Indy’s data and calculating local review signals.");
  const data = normalizeIxlData(job.replays, job.captures, job.studentName);
  const failures = job.replays.filter((replay) => !replay.ok);
  if (failures.length) data.warnings.push(`${failures.length} request${failures.length === 1 ? "" : "s"} could not be replayed; partial results are shown.`);
  data.retrieval = {
    mode,
    skillRequests: persistable.filter((template) => {
      try { return new URL(template.url).pathname === "/analytics/questions-log/run"; } catch { return false; }
    }).length,
    solutionRequests: solutionTemplates.length,
  };
  job.templatesToPersist = mergeTemplates([], persistable);
  return data;
}

function usefulData(data) {
  return data.activity.length || data.skills.length || (data.questions || []).length;
}

async function runJob(job) {
  try {
    progress(job, "opening", "Opening IXL in a new tab.");
    const tab = await chrome.tabs.create({
      url: `${IXL_ANALYTICS_URL}#ixl-poc=${encodeURIComponent(job.requestId)}`,
      active: true,
    });
    job.ixlTabId = tab.id;

    const storedTemplates = await loadTemplates();
    let data = null;
    if (storedTemplates.length) {
      try {
        progress(job, "replaying", "Preparing navigation-free retrieval from locally saved request templates.");
        await waitForObserver(job);
        data = await replayExpandAndNormalize(job, storedTemplates, "direct");
        if (!usefulData(data)) throw codedError("NO_STUDENT_DATA", "The saved requests returned no recognizable data.");
        await saveTemplates(mergeTemplates(storedTemplates, job.templatesToPersist));
      } catch (error) {
        // A changed/expired template falls back to one guided learning run.
        job.captures = [];
        job.replays = [];
        job.plan = [];
        job.templatesToPersist = [];
        data = null;
        progress(job, "discovering", "The saved requests need refreshing. One guided Analytics run will rebuild them.");
        await chrome.tabs.update(job.ixlTabId, {
          url: `${IXL_ANALYTICS_URL}#ixl-poc=${encodeURIComponent(job.requestId)}`,
        });
      }
    }

    if (!data) {
      await waitForDiscovery(job);
      if (!job.plan.length) throw codedError("ENDPOINTS_NOT_FOUND", "No safe API requests were selected for replay.");
      const templates = job.plan.map((item) => {
        const capture = job.captures.find((candidate) => candidate.id === item.captureId);
        return captureToTemplate(capture, item.kinds);
      }).filter(Boolean);
      data = await replayExpandAndNormalize(job, templates, "guided");
      if (!usefulData(data)) {
        throw codedError(
          "NO_STUDENT_DATA",
          "The API replay succeeded, but no Indy activity, skill, or question records matched the response adapters. Review the sanitized diagnostic report.",
        );
      }
      await saveTemplates(mergeTemplates(storedTemplates, job.templatesToPersist));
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
    templatesToPersist: [],
    cancelled: false,
    createdAt: Date.now(),
  };
  jobs.set(job.requestId, job);
  sendResponse({ accepted: true });
  void runJob(job);
  return false;
});
