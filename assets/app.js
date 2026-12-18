import { syntheticData, syntheticDiagnostics } from "./mock-data.js";

const $ = (selector) => document.querySelector(selector);
const getButton = $("#get-data");
const getButtonLabel = $("#get-data-label");
const setupDetails = $("#setup-details");
const mockMode = ["localhost", "127.0.0.1"].includes(location.hostname) && new URLSearchParams(location.search).has("mock");
const state = {
  connected: false,
  running: false,
  requestId: null,
  timeout: null,
  diagnostics: null,
};
const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function postToExtension(type, details = {}) {
  window.postMessage({ source: "ixl-poc-app", type, ...details }, location.origin);
}

function setConnection(connected, version = "") {
  state.connected = connected;
  const status = $("#connection-status");
  status.dataset.connected = mockMode ? "yes" : connected ? "yes" : "no";
  $("#connection-label").textContent = mockMode
    ? "Synthetic preview"
    : connected ? `Companion connected${version ? ` · v${version}` : ""}` : "Companion needed";
  if (!state.running) {
    getButton.disabled = false;
    getButtonLabel.textContent = "Get my IXL data";
  }
  if (mockMode) $("#sample-data").hidden = false;
}

function setRunning(running) {
  state.running = running;
  getButton.disabled = running;
  getButton.dataset.loading = String(running);
  getButtonLabel.textContent = running ? "Collecting data…" : "Get my IXL data";
  $(".button-arrow").textContent = running ? "◌" : "↗";
}

const stepOrder = ["open", "discover", "replay", "display"];
const progressCopy = {
  opening: { title: "Opening IXL", state: "OPENING", step: "open" },
  "waiting-login": { title: "Your turn: log in on IXL", state: "LOGIN / SELECT", step: "open" },
  discovering: { title: "Learning the API requests", state: "DISCOVERING", step: "discover" },
  replaying: { title: "Replaying read-only requests", state: "REPLAYING", step: "replay" },
  rendering: { title: "Preparing Indy’s dashboard", state: "RENDERING", step: "display" },
};

function updatePipeline(activeStep = null, complete = false) {
  const activeIndex = stepOrder.indexOf(activeStep);
  document.querySelectorAll("#pipeline li").forEach((item) => {
    const index = stepOrder.indexOf(item.dataset.step);
    item.dataset.status = complete || index < activeIndex ? "complete" : index === activeIndex ? "active" : "pending";
  });
}

function showProgress(stateName, message) {
  const copy = progressCopy[stateName] || progressCopy.opening;
  $("#run-title").textContent = copy.title;
  $("#run-state").textContent = copy.state;
  $("#run-state").dataset.active = "true";
  $("#run-message").textContent = message || "Working…";
  updatePipeline(copy.step);
  $("#error-box").hidden = true;
}

function showError(code, message) {
  clearTimeout(state.timeout);
  state.requestId = null;
  setRunning(false);
  const titles = {
    EXTENSION_NOT_CONNECTED: "The companion isn’t connected",
    ENDPOINTS_NOT_FOUND: "No usable API calls recognized",
    NO_STUDENT_DATA: "The response needs a field adapter",
    LOGIN_REQUIRED: "IXL needs you to log in",
    IXL_TAB_CLOSED: "The IXL tab closed",
    REQUEST_TIMEOUT: "The request took too long",
    REPLAY_FAILED: "IXL rejected the replay",
  };
  $("#run-title").textContent = "The pipeline stopped";
  $("#run-state").textContent = "NEEDS ATTENTION";
  $("#run-state").dataset.active = "error";
  $("#run-message").textContent = "Nothing was stored. You can fix the issue below and try again.";
  $("#error-title").textContent = titles[code] || "Couldn’t retrieve the data";
  $("#error-message").textContent = message || "An unexpected error occurred.";
  $("#error-box").hidden = false;
  if (code === "EXTENSION_NOT_CONNECTED") {
    setupDetails.open = true;
    $("#setup").scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

function resetForRequest() {
  $("#error-box").hidden = true;
  $("#results").hidden = true;
  $("#diagnostics").hidden = true;
  $("#warning-box").hidden = true;
  $("#copy-status").textContent = "";
  state.diagnostics = null;
  updatePipeline();
}

function textCell(row, value, className = "") {
  const cell = document.createElement("td");
  if (className) cell.className = className;
  cell.textContent = value === null || value === undefined || value === "" ? "—" : String(value);
  row.append(cell);
  return cell;
}

function displayDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? dateFormat.format(date) : "—";
}

function displayMinutes(value) {
  return typeof value === "number" && Number.isFinite(value) ? `${numberFormat.format(value)} min` : "—";
}

function scoreCell(row, value) {
  const cell = textCell(row, "", "numeric");
  if (typeof value !== "number" || !Number.isFinite(value)) {
    cell.textContent = "—";
    return;
  }
  const pill = document.createElement("span");
  pill.className = "score-pill";
  pill.textContent = String(Math.round(value));
  cell.replaceChildren(pill);
}

function validData(data) {
  return data && data.version === 1 && data.student && typeof data.student.name === "string"
    && Array.isArray(data.activity) && data.activity.length <= 100
    && Array.isArray(data.skills) && data.skills.length <= 200
    && Array.isArray(data.warnings)
    && (data.questions === undefined || (Array.isArray(data.questions) && data.questions.length <= 500))
    && (data.analysis === undefined || (Array.isArray(data.analysis) && data.analysis.length <= 200));
}

function renderAnalysisCards(analysis) {
  const section = $("#analysis-section");
  const container = $("#analysis-cards");
  container.replaceChildren();
  section.hidden = analysis.length === 0;
  for (const item of analysis) {
    const card = document.createElement("article");
    card.className = "analysis-card";
    const heading = document.createElement("div");
    heading.className = "analysis-card-heading";
    const title = document.createElement("h4");
    title.textContent = item.skill;
    const accuracy = document.createElement("span");
    accuracy.textContent = item.accuracy === null ? "Accuracy unknown" : `${item.accuracy}% accuracy`;
    heading.append(title, accuracy);
    const summary = document.createElement("p");
    summary.textContent = item.summary;
    card.append(heading, summary);

    const signals = [];
    for (const repeated of item.repeatedIncorrectAnswers || []) {
      signals.push(`Repeated incorrect answer “${repeated.answer}” (${repeated.count}×)`);
    }
    for (const misconception of item.misconceptions || []) {
      signals.push(`IXL error tag: ${misconception.name} (${misconception.count}×)`);
    }
    if (signals.length) {
      const list = document.createElement("ul");
      for (const signal of signals) {
        const entry = document.createElement("li");
        entry.textContent = signal;
        list.append(entry);
      }
      card.append(list);
    }
    container.append(card);
  }
}

function renderQuestionDetails(questions) {
  const section = $("#questions-section");
  const body = $("#question-details-body");
  body.replaceChildren();
  section.hidden = questions.length === 0;
  const incorrect = questions.filter((question) => question.isCorrect === false).length;
  $("#question-details-count").textContent = `${questions.length} record${questions.length === 1 ? "" : "s"}${incorrect ? ` · ${incorrect} to review` : ""}`;

  for (const question of questions) {
    const row = document.createElement("tr");
    textCell(row, displayDate(question.date), "numeric");
    const promptCell = document.createElement("td");
    promptCell.className = "question-cell";
    const skill = document.createElement("div");
    skill.className = "question-skill";
    skill.textContent = question.skill;
    const prompt = document.createElement("div");
    prompt.className = "question-prompt";
    prompt.textContent = question.prompt || "Prompt not available in a text format";
    promptCell.append(skill, prompt);
    const metadata = [question.questionType, question.misconception ? `Error tag: ${question.misconception}` : null].filter(Boolean);
    if (metadata.length) {
      const meta = document.createElement("small");
      meta.textContent = metadata.join(" · ");
      promptCell.append(meta);
    }
    row.append(promptCell);
    textCell(row, question.studentAnswer, "answer-cell");
    textCell(row, question.correctAnswer, "answer-cell");
    const resultCell = document.createElement("td");
    resultCell.className = "numeric";
    const result = document.createElement("span");
    result.className = "result-pill";
    result.dataset.result = question.isCorrect === true ? "correct" : question.isCorrect === false ? "incorrect" : "unknown";
    result.textContent = question.isCorrect === true ? "Correct" : question.isCorrect === false ? "Review" : "Unknown";
    resultCell.append(result);
    row.append(resultCell);
    body.append(row);
  }
}

function renderData(data, { sample = false } = {}) {
  if (!validData(data)) {
    showError("INVALID_RESPONSE", "The extension returned an invalid result schema. No data was rendered.");
    return;
  }
  state.diagnostics = sample ? syntheticDiagnostics : state.diagnostics;
  $("#sample-banner").hidden = !sample;
  $("#student-name").textContent = data.student.name.slice(0, 60);
  const fetched = new Date(data.fetchedAt);
  $("#fetched-at").dateTime = data.fetchedAt;
  $("#fetched-at").textContent = Number.isFinite(fetched.getTime()) ? dateFormat.format(fetched) : "just now";
  const retrieval = data.retrieval;
  $("#retrieval-details").textContent = retrieval
    ? ` · ${retrieval.mode === "direct" ? "Navigation-free direct API" : "Guided API learning"} · ${retrieval.skillRequests || 0} skill request${retrieval.skillRequests === 1 ? "" : "s"} · ${retrieval.solutionRequests || 0} solution request${retrieval.solutionRequests === 1 ? "" : "s"}`
    : "";
  $("#verified-badge").textContent = data.student.verified ? "STUDENT VERIFIED" : "API RESULT · CHECK STUDENT";
  $("#verified-badge").dataset.verified = String(Boolean(data.student.verified));

  $("#summary-skills").textContent = numberFormat.format(data.skills.length);
  $("#summary-activity").textContent = numberFormat.format(data.activity.length);
  const allRecords = [...data.activity, ...data.skills];
  const questionRecords = allRecords.filter((record) => typeof record.questions === "number" && Number.isFinite(record.questions));
  const minuteRecords = allRecords.filter((record) => typeof record.minutes === "number" && Number.isFinite(record.minutes));
  // Activity is the less duplicated source for totals; fall back to skill totals.
  const questionSource = data.activity.some((record) => typeof record.questions === "number") ? data.activity : data.skills;
  const minuteSource = data.activity.some((record) => typeof record.minutes === "number") ? data.activity : data.skills;
  const questions = questionSource.reduce((sum, record) => sum + (record.questions || 0), 0);
  const minutes = minuteSource.reduce((sum, record) => sum + (record.minutes || 0), 0);
  $("#summary-questions").textContent = questionRecords.length ? numberFormat.format(questions) : "—";
  $("#summary-minutes").textContent = minuteRecords.length ? numberFormat.format(Math.round(minutes * 10) / 10) : "—";

  const warningList = $("#warning-list");
  warningList.replaceChildren();
  const warnings = data.warnings.filter((warning) => typeof warning === "string").slice(0, 8);
  $("#warning-box").hidden = warnings.length === 0;
  for (const warning of warnings) {
    const item = document.createElement("li");
    item.textContent = warning;
    warningList.append(item);
  }

  const activityBody = $("#activity-body");
  activityBody.replaceChildren();
  for (const activity of data.activity) {
    const row = document.createElement("tr");
    textCell(row, displayDate(activity.date), "numeric");
    textCell(row, activity.skill);
    textCell(row, typeof activity.questions === "number" ? numberFormat.format(activity.questions) : "—", "numeric");
    textCell(row, displayMinutes(activity.minutes), "numeric");
    scoreCell(row, activity.smartScore);
    activityBody.append(row);
  }
  $("#activity-count").textContent = `${data.activity.length} record${data.activity.length === 1 ? "" : "s"}`;
  $("#activity-empty").hidden = data.activity.length > 0;

  const skillsBody = $("#skills-body");
  skillsBody.replaceChildren();
  for (const skill of data.skills) {
    const row = document.createElement("tr");
    textCell(row, skill.name);
    textCell(row, skill.subject);
    scoreCell(row, skill.smartScore);
    textCell(row, skill.proficiency);
    textCell(row, typeof skill.questions === "number" ? numberFormat.format(skill.questions) : "—", "numeric");
    textCell(row, displayMinutes(skill.minutes), "numeric");
    textCell(row, displayDate(skill.lastPracticed), "numeric");
    skillsBody.append(row);
  }
  $("#skills-count").textContent = `${data.skills.length} record${data.skills.length === 1 ? "" : "s"}`;
  $("#skills-empty").hidden = data.skills.length > 0;
  renderAnalysisCards(data.analysis || []);
  renderQuestionDetails(data.questions || []);

  $("#diagnostics").hidden = !state.diagnostics;
  $("#results").hidden = false;
  $("#run-title").textContent = sample ? "Synthetic preview ready" : "Indy’s data made it home";
  $("#run-state").textContent = "COMPLETE";
  $("#run-state").dataset.active = "true";
  $("#run-message").textContent = sample ? "This validates the rendering path without contacting IXL." : "Discovered, replayed, normalized, and rendered without reading student metrics from the page HTML.";
  updatePipeline(null, true);
  setRunning(false);
  state.requestId = null;
  $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
}

function receiveResult(result) {
  clearTimeout(state.timeout);
  state.diagnostics = result?.diagnostics || null;
  if (result?.ok) renderData(result.data);
  else {
    $("#diagnostics").hidden = !state.diagnostics;
    showError(result?.error?.code, result?.error?.message);
  }
}

getButton.addEventListener("click", async () => {
  resetForRequest();
  if (mockMode) {
    setRunning(true);
    showProgress("opening", "Loading a synthetic API capture. No network request is being made.");
    await delay(350);
    showProgress("discovering", "Classifying synthetic activity and skill endpoints.");
    await delay(350);
    showProgress("replaying", "Replaying the synthetic read-only requests.");
    await delay(350);
    state.diagnostics = syntheticDiagnostics;
    renderData(structuredClone(syntheticData), { sample: true });
    return;
  }
  if (!state.connected) {
    showError("EXTENSION_NOT_CONNECTED", "Load the project’s extension/ folder at chrome://extensions, then reload this page.");
    return;
  }

  setRunning(true);
  state.requestId = crypto.randomUUID();
  showProgress("opening", "Asking the companion to open IXL Analytics.");
  postToExtension("GET_DATA", { requestId: state.requestId });
  state.timeout = setTimeout(() => {
    showError("REQUEST_TIMEOUT", "No final result arrived within four minutes. Check the IXL tab and try again.");
  }, 240000);
});

$("#sample-data").addEventListener("click", () => getButton.click());

window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const message = event.data;
  if (!message || message.source !== "ixl-poc-extension") return;
  if (message.type === "READY" || message.type === "PONG") {
    if (!mockMode) setConnection(true, message.version);
    return;
  }
  if (message.requestId !== state.requestId) return;
  if (message.type === "GET_DATA_ACCEPTED") showProgress("opening", "The companion accepted the request and is opening IXL.");
  if (message.type === "PROGRESS") showProgress(message.state, message.message);
  if (message.type === "GET_DATA_RESULT") receiveResult(message.result);
});

$("#copy-diagnostics").addEventListener("click", async () => {
  if (!state.diagnostics) return;
  const text = JSON.stringify(state.diagnostics, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    $("#copy-status").textContent = "Copied. Review before sharing.";
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    $("#copy-status").textContent = copied ? "Copied. Review before sharing." : "Copy failed. Check browser clipboard permissions.";
  }
});

postToExtension("PING", { requestId: crypto.randomUUID() });
window.addEventListener("load", () => postToExtension("PING", { requestId: crypto.randomUUID() }), { once: true });
const pingInterval = setInterval(() => {
  if (state.connected || mockMode) clearInterval(pingInterval);
  else postToExtension("PING", { requestId: crypto.randomUUID() });
}, 1000);
setTimeout(() => {
  clearInterval(pingInterval);
  if (mockMode) setConnection(true);
  else if (!state.connected) setConnection(false);
}, 2500);
