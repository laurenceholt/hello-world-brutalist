const QUESTIONS_LOG_PATH = "/analytics/questions-log/run";
const SOLUTION_PATH = "/analytics/solution/";
const MAX_QUESTIONS = 500;

function isObject(value) {
  return value !== null && typeof value === "object";
}

function isRecord(value) {
  return isObject(value) && !Array.isArray(value);
}

function normalizedKey(key) {
  return String(key).replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
}

function valueFor(object, aliases) {
  if (!isRecord(object)) return undefined;
  const entries = Object.entries(object).map(([key, value]) => [normalizedKey(key), value]);
  for (const alias of aliases) {
    const match = entries.find(([key, value]) => key === alias && value !== undefined && value !== null && value !== "");
    if (match) return match[1];
  }
  return undefined;
}

function primitiveString(value, maxLength = 200) {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return String(value);
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text && text.length <= maxLength ? text : null;
}

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isIxlHostname(hostname) {
  return hostname === "ixl.com" || hostname.endsWith(".ixl.com");
}

function ixlOriginForCapture(capture, requiredPath = null) {
  const url = parseUrl(capture?.url);
  if (!url || url.protocol !== "https:" || !isIxlHostname(url.hostname)) return null;
  if (requiredPath && url.pathname !== requiredPath) return null;
  return url.origin;
}

function decodedSolutionSuffix(pathname) {
  if (typeof pathname !== "string" || !pathname.startsWith(SOLUTION_PATH)) return null;
  let suffix = pathname.slice(SOLUTION_PATH.length);
  if (suffix.endsWith("/")) suffix = suffix.slice(0, -1);
  if (!suffix) return null;
  try {
    const id = suffix.split("/").map((segment) => decodeURIComponent(segment)).join("/");
    return id && id.length <= 200 ? id : null;
  } catch {
    return null;
  }
}

function canonicalSolutionUrl(pathname, origin) {
  let suffix = pathname.slice(SOLUTION_PATH.length);
  if (suffix.endsWith("/")) suffix = suffix.slice(0, -1);
  if (!suffix) return null;
  try {
    const path = suffix.split("/").map((segment) => encodeURIComponent(decodeURIComponent(segment))).join("/");
    const id = suffix.split("/").map((segment) => decodeURIComponent(segment)).join("/");
    if (!id || id.length > 200) return null;
    return { id, url: `${origin}${SOLUTION_PATH}${path}` };
  } catch {
    return null;
  }
}

function parseSolutionReference(value, origin = null) {
  const primitive = primitiveString(value, 4096);
  if (!primitive) return null;
  const urlLike = primitive.startsWith("/") || /^https?:\/\//i.test(primitive) || primitive.startsWith("analytics/solution/");
  if (!urlLike) {
    const id = primitiveString(value);
    if (!id) return null;
    return {
      id,
      url: origin ? `${origin}${SOLUTION_PATH}${encodeURIComponent(id)}` : null,
    };
  }

  const relative = primitive.startsWith("analytics/solution/") ? `/${primitive}` : primitive;
  let url;
  try {
    url = new URL(relative, origin || "https://ixl.com");
  } catch {
    return null;
  }
  if (!url.pathname.startsWith(SOLUTION_PATH)) return null;
  if (origin && (url.protocol !== "https:" || url.origin !== origin || !isIxlHostname(url.hostname))) return null;
  const id = decodedSolutionSuffix(url.pathname);
  if (!id) return null;
  return { id, url: origin ? canonicalSolutionUrl(url.pathname, origin)?.url || null : null };
}

const REFERENCE_CONTAINERS = new Set([
  "data", "details", "metadata", "problem", "problemdata", "problemmetadata",
  "question", "questiondata", "questionmetadata", "solutiondata", "solutiondetails",
]);

function solutionCandidates(problem) {
  const explicit = [];
  const generic = [];
  const visited = new Set();
  let visits = 0;

  function visit(value, depth, allowGeneric, inSolution) {
    if (!isObject(value) || depth > 5 || visits >= 80 || visited.has(value)) return;
    visited.add(value);
    visits += 1;
    if (Array.isArray(value)) {
      for (const child of value.slice(0, 12)) visit(child, depth + 1, allowGeneric, inSolution);
      return;
    }

    for (const alias of ["solutionurl", "solutionid"]) {
      const candidate = valueFor(value, [alias]);
      if (candidate !== undefined) explicit.push(candidate);
    }
    if (inSolution) {
      for (const alias of ["url", "href", "link", "questionid", "problemid", "id"]) {
        const candidate = valueFor(value, [alias]);
        if (candidate !== undefined) explicit.push(candidate);
      }
    } else if (allowGeneric) {
      for (const alias of ["questionid", "problemid", "id"]) {
        const candidate = valueFor(value, [alias]);
        if (candidate !== undefined) generic.push(candidate);
      }
    }

    for (const [key, child] of Object.entries(value)) {
      const normalized = normalizedKey(key);
      if (normalized === "solution") {
        if (isObject(child)) visit(child, depth + 1, false, true);
        else explicit.push(child);
        continue;
      }
      if (!isObject(child)) continue;
      visit(child, depth + 1, REFERENCE_CONTAINERS.has(normalized), false);
    }
  }

  visit(problem, 0, true, false);
  return [...explicit, ...generic];
}

function solutionReference(problem, origin = null) {
  for (const candidate of solutionCandidates(problem)) {
    const reference = parseSolutionReference(candidate, origin);
    if (reference && (!origin || reference.url)) return reference;
  }
  return null;
}

/** Build bounded, read-only solution request templates from Questions Log replays. */
export function createSolutionTemplates(replays, captures, max = 40) {
  if (!Array.isArray(replays) || !Array.isArray(captures)) return [];
  const numericMax = Number(max);
  const limit = Number.isFinite(numericMax) ? Math.max(0, Math.floor(numericMax)) : 40;
  if (!limit) return [];
  const captureMap = new Map(captures.filter(isRecord).map((capture) => [capture.id, capture]));
  const seenUrls = new Set();
  const templates = [];

  for (const replay of replays) {
    if (!isRecord(replay) || !replay.ok || !isRecord(replay.response) || !Array.isArray(replay.response.table)) continue;
    const capture = captureMap.get(replay.captureId);
    const origin = ixlOriginForCapture(capture, QUESTIONS_LOG_PATH);
    if (!origin) continue;

    for (const row of replay.response.table) {
      if (!isRecord(row) || !Array.isArray(row.problems)) continue;
      for (const problem of row.problems) {
        const reference = solutionReference(problem, origin);
        if (!reference || seenUrls.has(reference.url)) continue;
        seenUrls.add(reference.url);
        const id = `questions-solution-${templates.length + 1}`;
        templates.push({
          id,
          captureId: id,
          method: "GET",
          url: reference.url,
          requestBody: undefined,
          requestBodyOmitted: false,
          kinds: ["questions"],
          timestamp: Date.now(),
        });
        if (templates.length >= limit) return templates;
      }
    }
  }
  return templates;
}

function cleanText(value, limit) {
  if (typeof value !== "string") return null;
  const withoutScripts = value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
  const withoutTags = withoutScripts.replace(/<[^>]*>/g, " ");
  const decoded = withoutTags.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, decimal, hexadecimal, named) => {
    if (decimal) {
      const code = Number(decimal);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (hexadecimal) {
      const code = Number.parseInt(hexadecimal, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
    return entities[named.toLowerCase()] ?? match;
  });
  const text = decoded.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, limit).trim() : null;
}

const TEXT_KEYS = ["plaintext", "displaytext", "questiontext", "prompt", "text", "html", "markup", "latex", "formula", "expression", "value", "label", "title", "description", "answer", "response"];
const CONTENT_KEYS = ["content", "children", "childnodes", "body", "question", "questioncontent", "selectedanswer", "selectedchoice", "selectedvalue", "choice", "correctvalue"];

function humanText(value, limit = 1000, depth = 0, state = { nodes: 0 }) {
  if (value === null || value === undefined || depth > 8 || state.nodes > 100) return null;
  state.nodes += 1;
  if (typeof value === "string") return cleanText(value, limit);
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, limit);
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const parts = [];
    for (const child of value.slice(0, 30)) {
      const text = humanText(child, limit, depth + 1, state);
      if (text && !parts.includes(text)) parts.push(text);
      if (parts.join(" ").length >= limit) break;
    }
    return parts.length ? parts.join(" ").slice(0, limit).trim() : null;
  }
  if (!isRecord(value)) return null;

  for (const key of TEXT_KEYS) {
    const child = valueFor(value, [key]);
    if (child === undefined || isObject(child)) continue;
    const text = humanText(child, limit, depth + 1, state);
    if (text) return text;
  }
  for (const key of CONTENT_KEYS) {
    const child = valueFor(value, [key]);
    if (child === undefined) continue;
    const text = humanText(child, limit, depth + 1, state);
    if (text) return text;
  }
  return null;
}

function metadataText(value, limit = 200) {
  const direct = primitiveString(value, limit);
  if (direct) return direct;
  if (!isRecord(value)) return null;
  for (const key of ["name", "label", "title", "text", "description", "type", "code", "value"]) {
    const text = primitiveString(valueFor(value, [key]), limit);
    if (text) return text;
  }
  return null;
}

function firstHumanText(candidates, limit) {
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    const text = humanText(candidate, limit);
    if (text) return { raw: candidate, text };
  }
  return { raw: undefined, text: null };
}

function guessesText(guesses) {
  if (!isRecord(guesses)) return firstHumanText([guesses], 1000);
  const parts = [];
  for (const key of Object.keys(guesses).sort().slice(0, 30)) {
    const text = humanText(guesses[key], 1000);
    if (text) parts.push(text);
    if (parts.join(" | ").length >= 1000) break;
  }
  return {
    raw: guesses,
    text: parts.length ? parts.join(" | ").slice(0, 1000).trim() : null,
  };
}

function explicitCorrectness(problem) {
  if (!isRecord(problem)) return null;
  for (const alias of ["correct", "iscorrect", "answeredcorrectly", "result", "outcome"]) {
    let value = valueFor(problem, [alias]);
    if (isRecord(value)) value = valueFor(value, ["correct", "iscorrect", "answeredcorrectly", "result", "outcome"]);
    if (typeof value === "boolean") return value;
    if (typeof value === "number" && (value === 0 || value === 1)) return value === 1;
    if (typeof value !== "string") continue;
    const normalized = value.trim().toLowerCase().replace(/[.!]+$/g, "");
    if (["true", "1", "correct", "right", "answered correctly"].includes(normalized)) return true;
    if (["false", "0", "incorrect", "wrong", "answered incorrectly"].includes(normalized)) return false;
  }
  return null;
}

function normalizedAnswer(value) {
  const text = cleanText(value, 1000);
  return text ? text.toLowerCase() : null;
}

function simpleAnswer(raw, extractedText, guesses = false) {
  const normalized = normalizedAnswer(extractedText);
  if (!normalized || normalized.length > 200 || raw === undefined || raw === null) return null;
  const simplePrimitive = (value) => (typeof value === "string" && value.trim().length <= 200)
    || (typeof value === "number" && Number.isFinite(value))
    || typeof value === "boolean";
  const simpleArray = (value) => Array.isArray(value) && value.length > 0 && value.length <= 20 && value.every(simplePrimitive);

  if (simplePrimitive(raw) || simpleArray(raw)) return { answer: normalized, parts: 1 };
  if (!isRecord(raw)) return null;
  const values = Object.values(raw);
  if (guesses) {
    if (!values.length || values.length > 20 || !values.every((value) => simplePrimitive(value) || simpleArray(value))) return null;
    return { answer: normalized, parts: values.length };
  }
  if (values.length > 8) return null;
  const answerKeys = ["value", "text", "displaytext", "label", "answer", "correctanswer"];
  const present = answerKeys.map((key) => valueFor(raw, [key])).filter((value) => value !== undefined);
  if (present.length !== 1 || !simplePrimitive(present[0])) return null;
  if (values.some((value) => isObject(value))) return null;
  return { answer: normalized, parts: 1 };
}

function inferredCorrectness(student, correct) {
  if (!student || !correct || student.parts !== correct.parts) return null;
  return student.answer === correct.answer;
}

function parseDate(value) {
  if (value === null || value === undefined || value === "") return null;
  let date;
  if (typeof value === "number" || (typeof value === "string" && /^\d{10,13}$/.test(value.trim()))) {
    const number = Number(value);
    date = new Date(number < 100000000000 ? number * 1000 : number);
  } else if (typeof value === "string") {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return null;
    date = new Date(timestamp);
  } else return null;
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function solutionPayload(response) {
  if (!isRecord(response)) return null;
  const nested = valueFor(response, ["solution"]);
  if (isRecord(nested) && valueFor(response, ["guesses", "disabledquestion", "correctanswer", "studentanswer"]) === undefined) return nested;
  return response;
}

function topCounts(map, limit = 5) {
  return [...map.values()]
    .sort((a, b) => b.count - a.count || a.sortKey.localeCompare(b.sortKey))
    .slice(0, limit)
    .map(({ value, count }) => ({ value, count }));
}

function buildAnalysis(questions) {
  const groups = new Map();
  for (const question of questions) {
    if (!groups.has(question.skill)) groups.set(question.skill, []);
    groups.get(question.skill).push(question);
  }

  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([skill, entries]) => {
    const correct = entries.filter((question) => question.isCorrect === true).length;
    const incorrect = entries.filter((question) => question.isCorrect === false).length;
    const known = correct + incorrect;
    const accuracy = known ? Math.round((correct / known) * 100) : null;
    const wrongAnswers = new Map();
    const misconceptions = new Map();

    for (const question of entries) {
      if (question.isCorrect === false && question.studentAnswer) {
        const key = normalizedAnswer(question.studentAnswer);
        if (key) {
          const previous = wrongAnswers.get(key);
          if (previous) previous.count += 1;
          else wrongAnswers.set(key, { value: question.studentAnswer, count: 1, sortKey: key });
        }
      }
      if (question.misconception) {
        const key = question.misconception.replace(/\s+/g, " ").trim().toLowerCase();
        if (key) {
          const previous = misconceptions.get(key);
          if (previous) previous.count += 1;
          else misconceptions.set(key, { value: question.misconception, count: 1, sortKey: key });
        }
      }
    }

    const repeated = topCounts(wrongAnswers).filter((item) => item.count >= 2);
    const repeatedIncorrectAnswers = repeated.map(({ value, count }) => ({ answer: value, count }));
    const misconceptionItems = topCounts(misconceptions).map(({ value, count }) => ({ name: value, count }));
    let summary = known
      ? `${entries.length} question${entries.length === 1 ? "" : "s"}; ${correct} correct and ${incorrect} incorrect where correctness is known; ${accuracy}% accuracy.`
      : `${entries.length} question${entries.length === 1 ? "" : "s"}; correctness is unknown, so accuracy is not available.`;
    if (repeatedIncorrectAnswers.length) {
      summary += ` ${repeatedIncorrectAnswers.length} repeated incorrect answer${repeatedIncorrectAnswers.length === 1 ? " signal" : " signals"}; the highest count is ${repeatedIncorrectAnswers[0].count}.`;
    }
    if (misconceptionItems.length) {
      summary += ` ${misconceptionItems.length} explicit misconception tag${misconceptionItems.length === 1 ? "" : "s"} recorded.`;
    }

    return {
      skill,
      total: entries.length,
      correct,
      incorrect,
      accuracy,
      repeatedIncorrectAnswers,
      misconceptions: misconceptionItems,
      summary,
    };
  });
}

/** Join Questions Log metadata with solution responses without interpreting or diagnosing. */
export function normalizeQuestionData(replays, captures, studentName = "Indy") {
  const empty = { questions: [], analysis: [], warnings: [] };
  if (!Array.isArray(replays) || !Array.isArray(captures)) return empty;
  const captureMap = new Map(captures.filter(isRecord).map((capture) => [capture.id, capture]));
  const questionLogs = [];
  const solutions = new Map();
  const targetName = typeof studentName === "string" ? studentName.trim().toLowerCase() : "";
  let ignoredDifferentStudent = false;
  let ignoredMixedStudents = false;

  for (const replay of replays) {
    if (!isRecord(replay) || !replay.ok || !isRecord(replay.response)) continue;
    const capture = captureMap.get(replay.captureId);
    const url = parseUrl(capture?.url);
    if (!url) continue;
    if (url.pathname === QUESTIONS_LOG_PATH) {
      const firstName = primitiveString(valueFor(replay.response.summary, ["firstname"]), 200);
      if (targetName && firstName && firstName.toLowerCase() !== targetName) {
        ignoredDifferentStudent = true;
        continue;
      }
      const studentIds = new Set((Array.isArray(replay.response.table) ? replay.response.table : [])
        .map((row) => primitiveString(valueFor(row, ["userid"]), 200)).filter(Boolean));
      if (studentIds.size > 1) {
        ignoredMixedStudents = true;
        continue;
      }
      questionLogs.push({ replay, capture });
      continue;
    }
    const solutionId = decodedSolutionSuffix(url.pathname);
    if (solutionId && !solutions.has(solutionId)) solutions.set(solutionId, solutionPayload(replay.response));
  }

  const questions = [];
  const seenQuestions = new Set();
  let missingSolutionLinks = 0;
  let unmatchedSolutions = 0;
  let missingPrompts = 0;
  let missingAnswers = 0;
  let skippedForSkill = 0;
  let limited = false;

  outer: for (const { replay, capture } of questionLogs) {
    const response = replay.response;
    const skill = primitiveString(valueFor(response, ["skillname"]), 500)
      || primitiveString(valueFor(response, ["permacode"]), 500);
    if (!skill) {
      if (Array.isArray(response.table)) skippedForSkill += response.table.reduce((count, row) => count + (Array.isArray(row?.problems) ? row.problems.length : 0), 0);
      continue;
    }
    if (!Array.isArray(response.table)) continue;

    for (let rowIndex = 0; rowIndex < response.table.length; rowIndex += 1) {
      const row = response.table[rowIndex];
      if (!isRecord(row) || !Array.isArray(row.problems)) continue;
      const sessionId = primitiveString(valueFor(row, ["practicesession", "sessionid", "activityid"]), 200);
      const date = parseDate(valueFor(row, ["sessionstartinstantstr", "sessionstartinstant", "practicedate", "sessiondate", "date", "starttime"]));

      for (let problemIndex = 0; problemIndex < row.problems.length; problemIndex += 1) {
        if (questions.length >= MAX_QUESTIONS) {
          limited = true;
          break outer;
        }
        const problem = isRecord(row.problems[problemIndex]) ? row.problems[problemIndex] : {};
        const reference = solutionReference(problem);
        const solutionId = reference?.id || null;
        const problemId = primitiveString(valueFor(problem, ["questionid", "problemid", "id"]), 200);
        const sessionKey = sessionId || `${String(capture?.id || "capture")}:row-${rowIndex}`;
        const dedupeKey = `${sessionKey}|${solutionId || problemId || `index-${problemIndex}`}`;
        if (seenQuestions.has(dedupeKey)) continue;
        seenQuestions.add(dedupeKey);

        const solution = solutionId ? solutions.get(solutionId) : null;
        if (!solutionId) missingSolutionLinks += 1;
        else if (!solution) unmatchedSolutions += 1;
        const disabledQuestion = valueFor(solution, ["disabledquestion"]);
        const disabledContent = valueFor(disabledQuestion, ["content"]);
        const questionContent = valueFor(problem, ["question", "questioncontent", "content"]);

        const prompt = firstHumanText([
          valueFor(problem, ["prompt"]),
          valueFor(problem, ["questiontext"]),
          questionContent,
          disabledContent,
        ], 2000).text;

        const guesses = valueFor(solution, ["guesses"]);
        let student = guessesText(guesses);
        if (!student.text) {
          student = firstHumanText([
            valueFor(problem, ["studentanswer"]),
            valueFor(problem, ["useranswer"]),
            valueFor(problem, ["guess"]),
            valueFor(problem, ["response"]),
          ], 1000);
          student.usedGuesses = false;
        } else student.usedGuesses = true;

        const correct = firstHumanText([
          valueFor(problem, ["correctanswer"]),
          valueFor(solution, ["correctanswer"]),
        ], 1000);
        let isCorrect = explicitCorrectness(problem);
        if (isCorrect === null) {
          const simpleStudent = simpleAnswer(student.raw, student.text, Boolean(student.usedGuesses));
          const simpleCorrect = simpleAnswer(correct.raw, correct.text);
          isCorrect = inferredCorrectness(simpleStudent, simpleCorrect);
        }

        const questionType = metadataText(valueFor(problem, ["questiontype", "problemtype", "interactiontype"]), 160)
          || metadataText(valueFor(problem, ["type"]), 160)
          || metadataText(valueFor(solution, ["questiontype"]), 160)
          || metadataText(valueFor(disabledQuestion, ["questiontype"]), 160)
          || metadataText(valueFor(disabledContent, ["questiontype", "type"]), 160);
        const misconception = metadataText(valueFor(problem, ["misconception", "errortype"]), 200)
          || metadataText(valueFor(solution, ["misconception", "errortype"]), 200);

        if (!prompt) missingPrompts += 1;
        if (!student.text) missingAnswers += 1;
        questions.push({
          id: `question-${questions.length + 1}`,
          sessionId,
          solutionId,
          skill,
          date,
          prompt,
          studentAnswer: student.text,
          correctAnswer: correct.text,
          isCorrect,
          questionType,
          misconception,
        });
      }
    }
  }

  const warnings = [];
  if (ignoredDifferentStudent) warnings.push("A Questions Log response for a different student was ignored.");
  if (ignoredMixedStudents) warnings.push("A Questions Log response containing multiple student IDs was ignored.");
  if (skippedForSkill) warnings.push(`${skippedForSkill} question entries were ignored because no skill name was available.`);
  if (missingSolutionLinks) warnings.push(`${missingSolutionLinks} question entries have no solution link.`);
  if (unmatchedSolutions) warnings.push(`${unmatchedSolutions} question entries have no matching solution response.`);
  if (missingPrompts) warnings.push(`${missingPrompts} question entries have no extractable prompt.`);
  if (missingAnswers) warnings.push(`${missingAnswers} question entries have no extractable student answer.`);
  if (limited) warnings.push(`Question results were limited to ${MAX_QUESTIONS} entries.`);

  return { questions, analysis: buildAnalysis(questions), warnings };
}
