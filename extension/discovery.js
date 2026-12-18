import { normalizeQuestionData } from "./questions.js";

const AUTH_PATH_PATTERN = /(?:^|\/)(?:login|log-in|signin|signininfo|sign-in|logout|signout|auth|oauth|sso|password|token)(?:\/|$)/i;
const QUESTIONS_LOG_PATH = "/analytics/questions-log/run";
const MUTATION_PATH_PATTERN = /(?:^|\/)(?:create|update|delete|remove|submit|answer|save|start|stop|reset|set|edit|invite|purchase)(?:\/|$)/i;
const QUERY_POST_PATTERN = /(?:analytics|report|query|summary|progress|usage|activity|skill|history)/i;
const SENSITIVE_BODY_KEYS = new Set(["password", "passwd", "secret", "token", "accesstoken", "refreshtoken", "authorization", "cookie", "answer", "answers"]);

const ACTIVITY_PATH_PATTERN = /(?:activity|usage|history|session|recent|practice|workout)/i;
const SKILL_PATH_PATTERN = /(?:skill|progress|proficiency|mastery|performance)/i;

function normalizedKey(key) {
  return String(key).replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
}

function isObject(value) {
  return value !== null && typeof value === "object";
}

function isPlainObject(value) {
  if (!isObject(value) || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function captureUrl(capture) {
  try {
    return new URL(capture.url);
  } catch {
    return null;
  }
}

function collectKeys(value, keys = new Set(), state = { count: 0 }, depth = 0) {
  if (!isObject(value) || depth > 9 || state.count > 12000) return keys;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 250)) {
      state.count += 1;
      collectKeys(item, keys, state, depth + 1);
    }
    return keys;
  }
  for (const [key, child] of Object.entries(value)) {
    state.count += 1;
    keys.add(normalizedKey(key));
    if (state.count > 12000) break;
    collectKeys(child, keys, state, depth + 1);
  }
  return keys;
}

function hasAny(keys, names) {
  return names.some((name) => keys.has(name));
}

function isSensitiveKey(key) {
  const normalized = normalizedKey(key);
  return SENSITIVE_BODY_KEYS.has(normalized) || /(?:password|secret|token|authorization|cookie)$/.test(normalized) || /(?:encrypted.*login|login.*encrypted)/.test(normalized);
}

/** Classify likely read-only analytics responses by URL and JSON response shape. */
export function classifyCapture(capture) {
  const url = captureUrl(capture);
  if (!url || AUTH_PATH_PATTERN.test(url.pathname)) return { kinds: [], activityScore: 0, skillScore: 0 };
  if (!Number.isFinite(capture.status) || capture.status < 200 || capture.status >= 300 || !isObject(capture.response)) {
    return { kinds: [], activityScore: 0, skillScore: 0 };
  }

  const keys = collectKeys(capture.response);
  const path = url.pathname;
  if (path === QUESTIONS_LOG_PATH && Array.isArray(capture.response.table) && isPlainObject(capture.response.summary)) {
    return { kinds: ["activity", "skills"], activityScore: 20, skillScore: 20 };
  }
  let activityScore = 0;
  let skillScore = 0;

  if (ACTIVITY_PATH_PATTERN.test(path)) activityScore += 3;
  if (hasAny(keys, ["questionsanswered", "questioncount", "numquestions", "totalquestions"])) activityScore += 2;
  if (hasAny(keys, ["timespent", "timespentseconds", "practicetime", "durationseconds", "totaltime"])) activityScore += 2;
  if (hasAny(keys, ["practicedate", "sessiondate", "sessionid", "starttime", "endtime", "lastactive"])) activityScore += 2;
  if (hasAny(keys, ["skillname", "skillid", "skillcode"])) activityScore += 1;

  if (SKILL_PATH_PATTERN.test(path)) skillScore += 3;
  if (hasAny(keys, ["smartscore", "bestsmartscore", "currentsmartscore"])) skillScore += 4;
  if (hasAny(keys, ["skillname", "skillid", "skillcode", "skills"])) skillScore += 2;
  if (hasAny(keys, ["proficiency", "proficiencylevel", "mastery", "masterylevel"])) skillScore += 2;
  if (hasAny(keys, ["lastpracticed", "lastpracticedate", "questionsanswered"])) skillScore += 1;

  const kinds = [];
  if (activityScore >= 4) kinds.push("activity");
  if (skillScore >= 4) kinds.push("skills");
  return { kinds, activityScore, skillScore };
}

function containsSensitiveBodyKey(value, depth = 0) {
  if (!isObject(value) || depth > 8) return false;
  if (Array.isArray(value)) return value.some((item) => containsSensitiveBodyKey(item, depth + 1));
  return Object.entries(value).some(([key, child]) => {
    return isSensitiveKey(key) || containsSensitiveBodyKey(child, depth + 1);
  });
}

/**
 * Replays are deliberately conservative. GETs must not look like mutations.
 * POSTs are allowed only for analytics/query-style paths with a plain JSON body.
 * The verified questions-log report is also allowed with no body, as all its
 * filters are in the URL and the endpoint only runs a read-only report.
 */
export function isReplayableCapture(capture) {
  const url = captureUrl(capture);
  const method = String(capture.method || "GET").toUpperCase();
  if (!url || url.protocol !== "https:" || !(url.hostname === "ixl.com" || url.hostname.endsWith(".ixl.com"))) return false;
  if (AUTH_PATH_PATTERN.test(url.pathname) || MUTATION_PATH_PATTERN.test(url.pathname)) return false;
  if ([...url.searchParams.keys()].some(isSensitiveKey)) return false;
  if (method === "GET") return true;
  if (method !== "POST" || !QUERY_POST_PATTERN.test(url.pathname)) return false;
  if (containsSensitiveBodyKey(capture.requestBody)) return false;
  const bodyLessQuestionsLog = url.pathname === QUESTIONS_LOG_PATH && capture.requestBody === undefined;
  if (bodyLessQuestionsLog) return true;
  if (!isPlainObject(capture.requestBody)) return false;
  try {
    return JSON.stringify(capture.requestBody).length <= 65536;
  } catch {
    return false;
  }
}

/** Pick at most one best request for each desired data kind. */
export function createReplayPlan(captures) {
  const candidates = captures
    .filter((capture) => capture && typeof capture.id === "string" && isReplayableCapture(capture))
    .map((capture) => ({ capture, classification: classifyCapture(capture) }))
    .filter(({ classification }) => classification.kinds.length > 0);

  const selected = new Map();
  for (const kind of ["activity", "skills"]) {
    const ranked = candidates
      .filter(({ classification }) => classification.kinds.includes(kind))
      .sort((a, b) => {
        const aScore = kind === "activity" ? a.classification.activityScore : a.classification.skillScore;
        const bScore = kind === "activity" ? b.classification.activityScore : b.classification.skillScore;
        const methodDifference = Number(String(b.capture.method).toUpperCase() === "GET") - Number(String(a.capture.method).toUpperCase() === "GET");
        return bScore - aScore || methodDifference || b.capture.timestamp - a.capture.timestamp;
      });
    const best = ranked[0];
    if (!best) continue;
    const existing = selected.get(best.capture.id);
    if (existing) existing.kinds.push(kind);
    else selected.set(best.capture.id, { captureId: best.capture.id, kinds: [kind] });
  }
  return [...selected.values()];
}

function shapeOf(value, depth = 0) {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return { type: "array", items: value.length ? shapeOf(value[0], depth + 1) : "empty" };
  }
  if (!isObject(value)) return typeof value;
  if (depth >= 3) return "object";
  const result = {};
  for (const key of Object.keys(value).slice(0, 35)) {
    result[key] = shapeOf(value[key], depth + 1);
  }
  return result;
}

function sanitizedPath(url, studentName) {
  return url.pathname.split("/").map((segment) => {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* Keep the original segment. */ }
    if (/^\d{4,}$/.test(decoded) || /^[0-9a-f]{8}-[0-9a-f-]{15,}$/i.test(decoded) || decoded.includes("@")) return ":id";
    if (studentName && decoded.toLowerCase().includes(studentName.toLowerCase())) return ":student";
    return segment;
  }).join("/");
}

/** Produce a report containing no cookie/header values, query values, or response values. */
export function createSanitizedReport(captures, replays = [], studentName = "") {
  const replayStatuses = new Map(replays.map((replay) => [replay.captureId, {
    ok: Boolean(replay.ok),
    status: Number.isFinite(replay.status) ? replay.status : null,
    error: replay.error ? String(replay.error).slice(0, 180) : null,
  }]));
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    note: "Review before sharing. Contains request paths and JSON key names only; no cookies, headers, query values, or response values.",
    captures: captures.slice(-80).map((capture) => {
      const url = captureUrl(capture);
      const classification = classifyCapture(capture);
      return {
        id: capture.id,
        method: String(capture.method || "GET").toUpperCase(),
        path: url ? sanitizedPath(url, studentName) : "[invalid URL]",
        queryKeys: url ? [...new Set([...url.searchParams.keys()])].sort() : [],
        status: capture.status,
        contentType: capture.contentType || null,
        candidateKinds: classification.kinds,
        replayable: isReplayableCapture(capture),
        hasRequestBody: capture.requestBody !== undefined,
        requestBodyOmitted: Boolean(capture.requestBodyOmitted),
        requestShape: capture.requestBody === undefined ? undefined : shapeOf(capture.requestBody),
        responseShape: shapeOf(capture.response),
        replay: replayStatuses.get(capture.id) || null,
      };
    }),
  };
}

function entriesByNormalizedKey(object) {
  return Object.entries(object).map(([key, value]) => [normalizedKey(key), value, key]);
}

function valueFor(object, aliases) {
  if (!isPlainObject(object)) return undefined;
  const wanted = new Set(aliases);
  for (const [key, value] of entriesByNormalizedKey(object)) {
    if (wanted.has(key) && value !== null && value !== undefined && value !== "") return value;
  }
  return undefined;
}

function stringFor(object, aliases) {
  const value = valueFor(object, aliases);
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function numberFor(object, aliases) {
  const value = valueFor(object, aliases);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const number = Number(value.replace(/,/g, ""));
    if (Number.isFinite(number)) return number;
  }
  return null;
}

function identityFor(object, path) {
  if (!isPlainObject(object)) return null;
  const specificName = stringFor(object, ["studentname", "learnername", "childname", "firstname"]);
  const genericName = stringFor(object, ["displayname", "firstname", "name"]);
  const id = stringFor(object, ["studentid", "learnerid", "childid", "userid", "id"]);
  const studentPath = /(?:^|\.)(?:(?:selected|current)?students?|learners?|children|child)(?:\[\d+\])?$/i.test(path);
  const studentHints = valueFor(object, ["username"]) !== undefined;
  const skillPath = SKILL_PATH_PATTERN.test(path) && !studentPath;
  const name = specificName || (!skillPath && (studentPath || studentHints) ? genericName : "");
  if (!name && !studentPath) return null;
  if (!name && !stringFor(object, ["studentid", "learnerid", "childid"])) return null;
  return { name, id };
}

function walkObjects(value, visitor, path = "response", depth = 0, state = { count: 0 }) {
  if (!isObject(value) || depth > 12 || state.count > 25000) return;
  state.count += 1;
  if (!Array.isArray(value)) visitor(value, path);
  if (Array.isArray(value)) {
    value.slice(0, 500).forEach((item, index) => walkObjects(item, visitor, `${path}[${index}]`, depth + 1, state));
  } else {
    for (const [key, child] of Object.entries(value)) {
      walkObjects(child, visitor, `${path}.${key}`, depth + 1, state);
    }
  }
}

function parseDate(value) {
  if (value === null || value === undefined || value === "") return null;
  let date;
  if (typeof value === "number" || /^\d{10,13}$/.test(String(value))) {
    const number = Number(value);
    date = new Date(number < 100000000000 ? number * 1000 : number);
  } else if (typeof value === "string") {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return null;
    date = new Date(timestamp);
  } else return null;
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function dateFor(object) {
  return parseDate(valueFor(object, [
    "lastpracticed", "lastpracticedate", "lastpractice", "lastactive", "practicedate",
    "sessiondate", "sessionstartinstantstr", "sessionstartinstant", "timestamp", "datetime", "starttime", "endtime", "createdat", "date",
  ]));
}

function minutesFor(object) {
  const entries = entriesByNormalizedKey(object);
  const units = new Map([
    ["minutes", 1], ["practiceminutes", 1], ["timespentminutes", 1], ["durationminutes", 1], ["totalminutes", 1],
    ["seconds", 1 / 60], ["secondsspent", 1 / 60], ["timespentseconds", 1 / 60], ["durationseconds", 1 / 60], ["elapsedseconds", 1 / 60],
    ["timespent", 1 / 60], ["practicetime", 1 / 60], ["elapsedtime", 1 / 60], ["duration", 1 / 60], ["totaltime", 1 / 60],
  ]);
  for (const [key, value] of entries) {
    if (!units.has(key)) continue;
    const number = typeof value === "string" ? Number(value) : value;
    if (typeof number === "number" && Number.isFinite(number) && number >= 0) {
      return Math.round(number * units.get(key) * 10) / 10;
    }
  }
  return null;
}

function skillDetails(object) {
  const nested = valueFor(object, ["skill", "skillinfo", "skilldata"]);
  const nestedObject = isPlainObject(nested) ? nested : null;
  let name = stringFor(object, ["skillname", "skilltitle", "skilllabel"]);
  if (!name && nestedObject) name = stringFor(nestedObject, ["name", "title", "label", "code"]);
  if (!name && typeof nested === "string") name = nested.trim();
  const id = stringFor(object, ["skillid", "skillcode", "skillkey", "skillslug"])
    || (nestedObject ? stringFor(nestedObject, ["skillid", "id", "code", "key"]) : "");
  return { name, id, nestedObject };
}

/** Narrow adapter for IXL's observed read-only Questions Log report. */
function adaptQuestionsLog(entry, target) {
  const url = captureUrl(entry.capture || {});
  const response = entry.response;
  if (!url || url.pathname !== QUESTIONS_LOG_PATH || !isPlainObject(response) || !Array.isArray(response.table) || !isPlainObject(response.summary)) return null;
  const skillName = stringFor(response, ["skillname"]);
  if (!skillName) return null;

  const summary = response.summary;
  const firstName = stringFor(summary, ["firstname"]);
  const studentNameMatches = firstName ? firstName.trim().toLowerCase() === target : null;
  const studentIds = new Set(response.table.map((row) => stringFor(row, ["userid"])).filter(Boolean));
  const multipleStudents = studentIds.size > 1;
  const usable = studentNameMatches !== false && !multipleStudents;
  const subject = stringFor(response, ["subjectname", "subject"]) || null;
  const activities = usable ? response.table.map((row) => {
    const problems = valueFor(row, ["problems"]);
    const score = numberFor(row, ["smartscore", "score"]);
    return {
      id: stringFor(row, ["practicesession", "sessionid", "activityid"]) || null,
      skill: skillName,
      subject,
      date: dateFor(row),
      questions: Array.isArray(problems) ? problems.length : numberFor(row, ["questionsanswered", "questioncount", "numquestions"]),
      minutes: minutesFor(row),
      smartScore: score !== null && score >= 0 && score <= 100 ? score : null,
    };
  }) : [];
  const latest = activities.reduce((maximum, activity) => Math.max(maximum, Date.parse(activity.date || "") || 0), 0);
  const summaryScore = numberFor(summary, ["smartscore", "score"]);
  const summaryQuestions = numberFor(summary, ["questionsanswered", "questioncount", "numquestions"]);
  const skills = usable ? [{
    id: stringFor(response, ["permacode", "skillid", "skillcode"]) || null,
    name: skillName,
    subject,
    smartScore: summaryScore !== null && summaryScore >= 0 && summaryScore <= 100 ? summaryScore : null,
    proficiency: stringFor(summary, ["proficiency", "proficiencylevel", "mastery"]) || null,
    questions: summaryQuestions,
    minutes: minutesFor(summary),
    lastPracticed: latest ? new Date(latest).toISOString() : null,
  }] : [];

  return { activities, skills, studentNameMatches, studentIds, multipleStudents };
}

function normalizeResponses(entries, studentName) {
  const target = studentName.trim().toLowerCase();
  const targetIds = new Set();
  const explicitStudentIds = new Set();
  let studentFound = false;
  const questionsLogEntries = new Map();

  // First pass: locate the requested student and understand the identity scope.
  for (const entry of entries) {
    const questionsLog = adaptQuestionsLog(entry, target);
    if (questionsLog) {
      questionsLogEntries.set(entry, questionsLog);
      if (questionsLog.studentNameMatches === true) studentFound = true;
      if (questionsLog.studentNameMatches !== false && !questionsLog.multipleStudents && questionsLog.studentIds.size === 1) {
        targetIds.add([...questionsLog.studentIds][0]);
      }
      continue;
    }
    walkObjects(entry.response, (object, path) => {
      const identity = identityFor(object, path);
      if (identity?.name && identity.name.trim().toLowerCase() === target) {
        studentFound = true;
        if (identity.id) targetIds.add(identity.id);
      }
      const directStudentId = stringFor(object, ["studentid", "learnerid", "childid"]);
      if (directStudentId) explicitStudentIds.add(directStudentId);
    });
  }
  if (!targetIds.size && explicitStudentIds.size === 1) targetIds.add([...explicitStudentIds][0]);

  const activities = [];
  const skills = [];
  const warnings = [];

  for (const entry of entries) {
    const questionsLog = questionsLogEntries.get(entry);
    if (questionsLog) {
      if (questionsLog.studentNameMatches === false) {
        warnings.push("A Questions Log response for a different student was ignored.");
      } else if (questionsLog.multipleStudents) {
        warnings.push("A Questions Log response containing multiple student IDs was ignored because Indy’s rows could not be isolated.");
      } else {
        activities.push(...questionsLog.activities);
        skills.push(...questionsLog.skills);
      }
      continue;
    }
    const kinds = entry.kinds?.length ? entry.kinds : classifyCapture({ ...entry.capture, response: entry.response }).kinds;

    function visit(value, path = "response", depth = 0, studentContext = null, state = { count: 0 }) {
      if (!isObject(value) || depth > 12 || state.count > 25000) return;
      state.count += 1;
      if (Array.isArray(value)) {
        value.slice(0, 500).forEach((item, index) => visit(item, `${path}[${index}]`, depth + 1, studentContext, state));
        return;
      }

      const identity = identityFor(value, path);
      let context = studentContext;
      if (identity?.name) {
        if (identity.name.trim().toLowerCase() === target) {
          context = true;
          if (identity.id) targetIds.add(identity.id);
        } else {
          return; // Never include a differently named student's subtree.
        }
      }
      const directStudentId = stringFor(value, ["studentid", "learnerid", "childid"]);
      if (directStudentId && targetIds.size && !targetIds.has(directStudentId)) return;
      if (directStudentId && !targetIds.size && explicitStudentIds.size > 1) return;
      if (context === false) return;

      const details = skillDetails(value);
      const source = details.nestedObject || value;
      const genericName = (SKILL_PATH_PATTERN.test(path) || details.id) ? stringFor(source, ["name", "title", "label"]) : "";
      const skillName = details.name || genericName;
      const skillId = details.id || (SKILL_PATH_PATTERN.test(path) ? stringFor(source, ["code", "key"]) : "");
      const score = numberFor(value, ["smartscore", "bestsmartscore", "currentsmartscore", "score"]);
      const proficiency = stringFor(value, ["proficiency", "proficiencylevel", "mastery", "masterylevel", "status"]);
      const questions = numberFor(value, ["questionsanswered", "questioncount", "numquestions", "totalquestions", "questions"]);
      const minutes = minutesFor(value);
      const date = dateFor(value);
      const subject = stringFor(value, ["subjectname", "subject", "gradename", "grade"]);
      const hasMetric = score !== null || proficiency || questions !== null || minutes !== null || date;

      if (skillName && hasMetric && (kinds.includes("skills") || SKILL_PATH_PATTERN.test(path) || details.id)) {
        skills.push({
          id: skillId || null,
          name: skillName,
          subject: subject || null,
          smartScore: score !== null && score >= 0 && score <= 100 ? score : null,
          proficiency: proficiency || null,
          questions: questions !== null && questions >= 0 ? questions : null,
          minutes,
          lastPracticed: date,
        });
      }

      const activityPath = ACTIVITY_PATH_PATTERN.test(path);
      const sessionHints = valueFor(value, ["sessionid", "practicedate", "sessiondate", "starttime", "endtime"]) !== undefined;
      if (skillName && hasMetric && kinds.includes("activity") && (activityPath || sessionHints)) {
        activities.push({
          id: stringFor(value, ["sessionid", "activityid"]) || null,
          skill: skillName,
          subject: subject || null,
          date,
          questions: questions !== null && questions >= 0 ? questions : null,
          minutes,
          smartScore: score !== null && score >= 0 && score <= 100 ? score : null,
        });
      }

      for (const [key, child] of Object.entries(value)) {
        visit(child, `${path}.${key}`, depth + 1, context, state);
      }
    }

    visit(entry.response);
  }

  const skillMap = new Map();
  for (const skill of skills) {
    const key = skill.id || skill.name.toLowerCase();
    const previous = skillMap.get(key);
    if (!previous) skillMap.set(key, skill);
    else {
      const previousTime = previous.lastPracticed ? Date.parse(previous.lastPracticed) : 0;
      const currentTime = skill.lastPracticed ? Date.parse(skill.lastPracticed) : 0;
      const preferred = currentTime >= previousTime ? skill : previous;
      const fallback = preferred === skill ? previous : skill;
      skillMap.set(key, Object.fromEntries(Object.keys(skill).map((field) => [field, preferred[field] ?? fallback[field]])));
    }
  }

  const activityMap = new Map();
  for (const activity of activities) {
    const key = activity.id || [activity.skill.toLowerCase(), activity.date, activity.questions, activity.minutes, activity.smartScore].join("|");
    if (!activityMap.has(key)) activityMap.set(key, activity);
  }

  const sortedActivities = [...activityMap.values()]
    .sort((a, b) => (Date.parse(b.date || "") || 0) - (Date.parse(a.date || "") || 0))
    .slice(0, 100);
  const sortedSkills = [...skillMap.values()]
    .sort((a, b) => (Date.parse(b.lastPracticed || "") || 0) - (Date.parse(a.lastPracticed || "") || 0) || a.name.localeCompare(b.name))
    .slice(0, 200);

  if (!studentFound) warnings.push("The response did not explicitly confirm Indy’s name. Confirm that Indy was selected in IXL Analytics.");
  if (!sortedActivities.length) warnings.push("No recent activity records were recognized in the replayed responses.");
  if (!sortedSkills.length) warnings.push("No skill-progress records were recognized in the replayed responses.");

  return {
    version: 1,
    student: { name: studentName, id: targetIds.size === 1 ? [...targetIds][0] : null, verified: studentFound },
    fetchedAt: new Date().toISOString(),
    activity: sortedActivities,
    skills: sortedSkills,
    warnings,
  };
}

/** Normalize only successfully replayed API responses; never scrape the DOM. */
export function normalizeIxlData(replays, captures, studentName = "Indy") {
  const captureMap = new Map(captures.map((capture) => [capture.id, capture]));
  const entries = replays
    .filter((replay) => replay.ok && isObject(replay.response))
    .map((replay) => {
      const capture = captureMap.get(replay.captureId);
      const kinds = replay.kinds || (capture ? classifyCapture(capture).kinds : []);
      return { response: replay.response, capture, kinds };
    });
  const data = normalizeResponses(entries, studentName);
  const questionData = normalizeQuestionData(replays, captures, studentName);
  data.questions = questionData.questions;
  data.analysis = questionData.analysis;
  data.warnings.push(...questionData.warnings);
  return data;
}
