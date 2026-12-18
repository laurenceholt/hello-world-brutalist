const QUESTIONS_LOG_PATH = "/analytics/questions-log/run";
const MAX_TEMPLATES = 40;

function hash(value) {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return (result >>> 0).toString(36);
}

function templateKey(template) {
  let body = "";
  try { body = JSON.stringify(template.requestBody) || ""; } catch { /* Ignore an unserializable body. */ }
  return `${String(template.method).toUpperCase()} ${template.url} ${body}`;
}

export function captureToTemplate(capture, kinds = []) {
  if (!capture?.url || !capture?.id) return null;
  return {
    id: capture.id,
    captureId: capture.id,
    method: String(capture.method || "GET").toUpperCase(),
    url: capture.url,
    requestBody: capture.requestBody,
    requestBodyOmitted: Boolean(capture.requestBodyOmitted),
    kinds: [...new Set(kinds)],
    timestamp: capture.timestamp || Date.now(),
  };
}

export function mergeTemplates(existing, incoming, max = MAX_TEMPLATES) {
  const merged = new Map();
  for (const template of [...existing, ...incoming]) {
    if (!template?.url || !template?.method || !template?.captureId) continue;
    merged.set(templateKey(template), {
      id: template.id || template.captureId,
      captureId: template.captureId,
      method: String(template.method).toUpperCase(),
      url: template.url,
      requestBody: template.requestBody,
      requestBodyOmitted: Boolean(template.requestBodyOmitted),
      kinds: [...new Set(template.kinds || [])],
      timestamp: template.timestamp || Date.now(),
    });
  }
  return [...merged.values()].sort((a, b) => b.timestamp - a.timestamp).slice(0, max);
}

function stringField(object, names) {
  if (!object || typeof object !== "object" || Array.isArray(object)) return "";
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  for (const [key, value] of Object.entries(object)) {
    if (!wanted.has(key.replace(/[^a-zA-Z0-9]/g, "").toLowerCase())) continue;
    if (typeof value === "string" || typeof value === "number") return String(value).trim();
  }
  return "";
}

function collectCatalogSkills(value, output = [], depth = 0, state = { count: 0 }) {
  if (!value || typeof value !== "object" || depth > 10 || state.count > 20000) return output;
  state.count += 1;
  if (!Array.isArray(value)) {
    const code = stringField(value, ["permacode", "skillCode", "skillKey", "skillSlug"]);
    const name = stringField(value, ["skillName", "name", "title"]);
    if (code && name && code.length <= 200) {
      output.push({
        code,
        name,
        courseId: stringField(value, ["courseId"]),
        subject: stringField(value, ["subject", "subjectName"]),
        highGrade: stringField(value, ["highGrade", "grade", "gradeLevel"]),
        lowGrade: stringField(value, ["lowGrade", "grade", "gradeLevel"]),
      });
    }
  }
  const children = Array.isArray(value) ? value.slice(0, 500) : Object.values(value);
  for (const child of children) collectCatalogSkills(child, output, depth + 1, state);
  return output;
}

function compatibleFilter(skill, key, baseValue) {
  if (!baseValue || !skill[key]) return true;
  const expected = String(baseValue).toLowerCase();
  const actual = String(skill[key]).toLowerCase();
  if (key === "subjects") {
    return expected.split(/[,|]/).map((value) => value.trim()).includes(actual) || actual.includes(expected) || expected.includes(actual);
  }
  return actual === expected;
}

/**
 * Expand a learned Questions Log request across a skill catalog observed in API
 * metadata. If no catalog is present, this returns an empty list rather than
 * inventing skill identifiers or scraping a skill page.
 */
export function createSkillExpansionTemplates(baseTemplates, observations, existingTemplates = [], max = MAX_TEMPLATES) {
  const questionsLog = baseTemplates.find((template) => {
    try { return new URL(template.url).pathname === QUESTIONS_LOG_PATH; } catch { return false; }
  });
  if (!questionsLog) return [];

  const skills = [];
  for (const observation of observations) {
    if (observation?.ok && observation.response) collectCatalogSkills(observation.response, skills);
  }
  const uniqueSkills = [...new Map(skills.map((skill) => [skill.code, skill])).values()];
  // A single embedded skill is just the Questions Log itself, not a catalog.
  if (uniqueSkills.length < 2) return [];

  let baseUrl;
  try { baseUrl = new URL(questionsLog.url); } catch { return []; }
  const filters = {
    courseId: baseUrl.searchParams.get("courseId") || "",
    subjects: baseUrl.searchParams.get("subjects") || "",
    highGrade: baseUrl.searchParams.get("highGrade") || "",
    lowGrade: baseUrl.searchParams.get("lowGrade") || "",
  };
  const existingKeys = new Set(existingTemplates.map(templateKey));
  const expanded = [];
  for (const skill of uniqueSkills) {
    if (!["courseId", "subjects", "highGrade", "lowGrade"].every((key) => compatibleFilter(skill, key, filters[key]))) continue;
    const url = new URL(baseUrl.href);
    url.searchParams.set("skill", skill.code);
    const template = {
      id: `expanded-${hash(url.href)}`,
      captureId: `expanded-${hash(url.href)}`,
      method: questionsLog.method,
      url: url.href,
      requestBody: questionsLog.requestBody,
      requestBodyOmitted: questionsLog.requestBodyOmitted,
      kinds: ["activity", "skills"],
      timestamp: Date.now(),
    };
    if (template.requestBody && typeof template.requestBody === "object" && !Array.isArray(template.requestBody)) {
      template.requestBody = { ...template.requestBody };
      for (const key of Object.keys(template.requestBody)) {
        if (["skill", "skillcode", "permacode"].includes(key.toLowerCase())) template.requestBody[key] = skill.code;
      }
    }
    if (!existingKeys.has(templateKey(template))) {
      existingKeys.add(templateKey(template));
      expanded.push(template);
    }
    if (expanded.length >= max) break;
  }
  return expanded;
}
