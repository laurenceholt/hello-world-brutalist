import test from "node:test";
import assert from "node:assert/strict";
import { createSolutionTemplates, normalizeQuestionData } from "../extension/questions.js";
import {
  questionLogCapture,
  questionCaptures,
  successfulQuestionReplays,
} from "./fixtures/questions.js";

const clone = (value) => structuredClone(value);

function singleLogWithProblems(problems) {
  const capture = clone(questionLogCapture);
  capture.response.table = [{
    practiceSession: "invented-test-session",
    sessionStartInstantStr: "2026-12-17T12:00:00Z",
    problems,
  }];
  return capture;
}

test("extracts safe solution GET templates from direct, relative, and nested references", () => {
  const templates = createSolutionTemplates(successfulQuestionReplays([questionLogCapture]), [questionLogCapture]);
  assert.deepEqual(templates.map((template) => template.url), [
    "https://www.ixl.com/analytics/solution/solution-pizza-total",
    "https://www.ixl.com/analytics/solution/solution-pizza-compare",
    "https://www.ixl.com/analytics/solution/solution-pizza-equivalent",
    "https://www.ixl.com/analytics/solution/solution-pizza-missing",
    "https://www.ixl.com/analytics/solution/solution-pizza-ungraded",
  ]);
  assert.equal(new Set(templates.map((template) => template.id)).size, templates.length);
  for (const template of templates) {
    assert.equal(template.id, template.captureId);
    assert.equal(template.method, "GET");
    assert.equal(template.requestBody, undefined);
    assert.equal(Object.hasOwn(template, "requestBody"), true);
    assert.equal(template.requestBodyOmitted, false);
    assert.deepEqual(template.kinds, ["questions"]);
    assert.equal(typeof template.timestamp, "number");
    assert.ok(!template.id.includes("Invented prompt"));
  }
});

test("prefers explicit nested solution IDs, accepts same-origin absolute URLs, and rejects unsafe references", () => {
  const capture = singleLogWithProblems([
    { id: "generic-must-not-win", question: { solutionId: "explicit-nested" } },
    { solutionUrl: "https://www.ixl.com/analytics/solution/absolute-solution?tracking=removed" },
    { solution: { id: 7 } },
    { solutionUrl: "https://example.com/analytics/solution/off-domain" },
    { solutionUrl: "http://www.ixl.com/analytics/solution/not-https" },
    { solutionId: "x".repeat(201) },
    { solutionId: "" },
  ]);
  const templates = createSolutionTemplates(successfulQuestionReplays([capture]), [capture]);
  assert.deepEqual(templates.map((template) => template.url), [
    "https://www.ixl.com/analytics/solution/explicit-nested",
    "https://www.ixl.com/analytics/solution/absolute-solution",
    "https://www.ixl.com/analytics/solution/7",
  ]);

  const wrongPath = clone(capture);
  wrongPath.url = "https://www.ixl.com/analytics/questions-log/run/extra";
  assert.deepEqual(createSolutionTemplates(successfulQuestionReplays([wrongPath]), [wrongPath]), []);
  const insecure = clone(capture);
  insecure.url = insecure.url.replace("https://", "http://");
  assert.deepEqual(createSolutionTemplates(successfulQuestionReplays([insecure]), [insecure]), []);
});

test("deduplicates solution URLs and enforces both requested and default template limits", () => {
  const problems = Array.from({ length: 45 }, (_, index) => ({ solutionId: `invented-solution-${index}` }));
  problems.push({ solutionUrl: "/analytics/solution/invented-solution-0" });
  const capture = singleLogWithProblems(problems);
  const replays = successfulQuestionReplays([capture]);
  const limited = createSolutionTemplates(replays, [capture], 2);
  assert.equal(limited.length, 2);
  assert.equal(createSolutionTemplates(replays, [capture], 0).length, 0);
  const defaultLimited = createSolutionTemplates(replays, [capture]);
  assert.equal(defaultLimited.length, 40);
  assert.equal(new Set(defaultLimited.map((template) => template.url)).size, 40);
});

test("joins question-log metadata with solutions and uses observed guesses rather than answer configuration", () => {
  const result = normalizeQuestionData(successfulQuestionReplays(), questionCaptures);
  assert.equal(result.questions.length, 5);
  assert.deepEqual(Object.keys(result.questions[0]), [
    "id", "sessionId", "solutionId", "skill", "date", "prompt", "studentAnswer",
    "correctAnswer", "isCorrect", "questionType", "misconception",
  ]);

  const first = result.questions[0];
  assert.equal(first.skill, "Invented fraction puzzles");
  assert.equal(first.sessionId, "invented-session-1");
  assert.equal(first.date, "2026-12-16T18:30:00.000Z");
  assert.equal(first.solutionId, "solution-pizza-total");
  assert.equal(first.studentAnswer, "1/4");
  assert.equal(first.isCorrect, true);
  assert.equal(first.questionType, "short_answer");

  const second = result.questions[1];
  assert.equal(second.prompt, "Invented solution prompt: which recipe uses more flour?");
  assert.equal(second.studentAnswer, "1/3");
  assert.equal(second.correctAnswer, "1/2");
  assert.equal(second.isCorrect, false);
  assert.equal(result.questions[2].isCorrect, false);
  assert.equal(result.questions[3].isCorrect, false);
  assert.equal(result.questions[4].isCorrect, null);
  assert.ok(!JSON.stringify(result.questions).includes("CONFIGURATION ONLY"));
  assert.ok(!JSON.stringify(result.questions).includes("problem metadata must not replace"));
});

test("reports factual accuracy, repeated wrong answers, and only explicit misconception tags", () => {
  const { analysis } = normalizeQuestionData(successfulQuestionReplays(), questionCaptures);
  assert.equal(analysis.length, 1);
  const summary = analysis[0];
  assert.equal(summary.skill, "Invented fraction puzzles");
  assert.equal(summary.total, 5);
  assert.equal(summary.correct, 1);
  assert.equal(summary.incorrect, 3);
  assert.equal(summary.accuracy, 25);
  assert.deepEqual(summary.repeatedIncorrectAnswers, [{ answer: "1/3", count: 2 }]);
  assert.deepEqual(summary.misconceptions, [
    { name: "Invented denominator mix-up", count: 2 },
    { name: "Invented equivalence slip", count: 1 },
  ]);
  assert.match(summary.summary, /25% accuracy/);
  assert.match(summary.summary, /repeated incorrect answer signal/);
  assert.ok(!summary.summary.includes("denominator mix-up"));
});

test("leaves accuracy null when correctness is unknown and infers only simple exact answers", () => {
  const unknownCapture = singleLogWithProblems([{ prompt: "Invented ungraded prompt", studentAnswer: "A draft" }]);
  const unknown = normalizeQuestionData(successfulQuestionReplays([unknownCapture]), [unknownCapture]);
  assert.equal(unknown.questions[0].isCorrect, null);
  assert.equal(unknown.analysis[0].accuracy, null);
  assert.equal(unknown.analysis[0].correct, 0);
  assert.equal(unknown.analysis[0].incorrect, 0);
  assert.deepEqual(unknown.analysis[0].repeatedIncorrectAnswers, []);
  assert.deepEqual(unknown.analysis[0].misconceptions, []);

  const matchingCapture = singleLogWithProblems([{ studentAnswer: " 4 ", correctAnswer: "4" }]);
  const matching = normalizeQuestionData(successfulQuestionReplays([matchingCapture]), [matchingCapture]);
  assert.equal(matching.questions[0].isCorrect, true);
  const differentCapture = singleLogWithProblems([{ studentAnswer: "5", correctAnswer: "4" }]);
  const different = normalizeQuestionData(successfulQuestionReplays([differentCapture]), [differentCapture]);
  assert.equal(different.questions[0].isCorrect, false);
});

test("returns empty deterministic structures without fabricating data on empty or malformed input", () => {
  const empty = { questions: [], analysis: [], warnings: [] };
  assert.deepEqual(normalizeQuestionData([], []), empty);
  assert.deepEqual(normalizeQuestionData(null, null), empty);
  assert.deepEqual(normalizeQuestionData([{ captureId: "missing", ok: false }], []), empty);
  assert.deepEqual(createSolutionTemplates([], []), []);
  assert.deepEqual(createSolutionTemplates(undefined, undefined), []);
});
