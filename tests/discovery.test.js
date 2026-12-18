import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyCapture,
  createReplayPlan,
  createSanitizedReport,
  isReplayableCapture,
  normalizeIxlData,
} from "../extension/discovery.js";
import {
  activityCapture,
  questionsLogCapture,
  siblingCapture,
  skillsCapture,
  successfulReplays,
} from "./fixtures/captures.js";

const clone = (value) => structuredClone(value);

test("classifies activity and skill JSON responses", () => {
  assert.deepEqual(classifyCapture(activityCapture).kinds, ["activity", "skills"]);
  assert.ok(classifyCapture(skillsCapture).kinds.includes("skills"));
  assert.equal(classifyCapture({ ...activityCapture, status: 401 }).kinds.length, 0);
});

test("creates one conservative replay selection per data kind", () => {
  const plan = createReplayPlan([activityCapture, skillsCapture]);
  assert.equal(plan.length, 2);
  assert.deepEqual(new Set(plan.flatMap((item) => item.kinds)), new Set(["activity", "skills"]));
  assert.ok(plan.every((item) => typeof item.captureId === "string"));
});

test("blocks mutation, authentication, and sensitive POST replays", () => {
  const mutation = { ...clone(activityCapture), method: "POST", url: "https://www.ixl.com/api/analytics/activity/delete", requestBody: { id: "x" } };
  const auth = { ...clone(activityCapture), url: "https://www.ixl.com/auth/session" };
  const sensitive = { ...clone(activityCapture), method: "POST", url: "https://www.ixl.com/api/analytics/query", requestBody: { csrfToken: "do-not-replay" } };
  const sensitiveQuery = { ...clone(activityCapture), url: "https://www.ixl.com/api/analytics/activity?authToken=do-not-replay" };
  const offDomain = { ...clone(activityCapture), url: "https://example.com/api/analytics/activity" };
  assert.equal(isReplayableCapture(mutation), false);
  assert.equal(isReplayableCapture(auth), false);
  assert.equal(isReplayableCapture(sensitive), false);
  assert.equal(isReplayableCapture(sensitiveQuery), false);
  assert.equal(isReplayableCapture(offDomain), false);
});

test("allows a query-style analytics POST with a plain JSON body", () => {
  const capture = {
    ...clone(activityCapture),
    method: "POST",
    url: "https://www.ixl.com/api/analytics/report/query",
    requestBody: { studentId: "stu-indy", report: "usage" },
  };
  assert.equal(isReplayableCapture(capture), true);
});

test("recognizes and permits the observed body-less Questions Log report", () => {
  assert.deepEqual(classifyCapture(questionsLogCapture).kinds, ["activity", "skills"]);
  assert.equal(isReplayableCapture(questionsLogCapture), true);
  const plan = createReplayPlan([questionsLogCapture]);
  assert.equal(plan.length, 1);
  assert.deepEqual(plan[0].kinds, ["activity", "skills"]);
});

test("limits the no-JSON-body POST exception to the exact Questions Log path", () => {
  assert.equal(isReplayableCapture({ ...clone(questionsLogCapture), requestBodyOmitted: true }), true);
  assert.equal(isReplayableCapture({
    ...clone(questionsLogCapture),
    url: "https://www.ixl.com/analytics/other-report/run",
    requestBodyOmitted: true,
  }), false);
});

test("normalizes Questions Log sessions, summary, and student identity", () => {
  const data = normalizeIxlData(successfulReplays([questionsLogCapture]), [questionsLogCapture], "Indy");
  assert.equal(data.student.name, "Indy");
  assert.equal(data.student.id, "4242");
  assert.equal(data.student.verified, true);
  assert.equal(data.activity.length, 2);
  assert.equal(data.activity[0].id, "synthetic-session-2");
  assert.equal(data.activity[0].questions, 4);
  assert.equal(data.activity[0].minutes, 4);
  assert.equal(data.activity[0].smartScore, 86);
  assert.equal(data.skills.length, 1);
  assert.equal(data.skills[0].name, "Synthetic fractions");
  assert.equal(data.skills[0].questions, 7);
  assert.equal(data.skills[0].minutes, 8.3);
  assert.equal(data.skills[0].lastPracticed, "2026-12-17T19:10:00.000Z");
});

test("rejects a Questions Log for a different student or mixed student IDs", () => {
  const wrongStudent = clone(questionsLogCapture);
  wrongStudent.response.summary.firstName = "Sibling";
  const wrongData = normalizeIxlData(successfulReplays([wrongStudent]), [wrongStudent], "Indy");
  assert.equal(wrongData.activity.length, 0);
  assert.equal(wrongData.skills.length, 0);
  assert.ok(wrongData.warnings.some((warning) => warning.includes("different student")));

  const mixed = clone(questionsLogCapture);
  mixed.response.table[1].userId = 9999;
  const mixedData = normalizeIxlData(successfulReplays([mixed]), [mixed], "Indy");
  assert.equal(mixedData.activity.length, 0);
  assert.equal(mixedData.skills.length, 0);
  assert.ok(mixedData.warnings.some((warning) => warning.includes("multiple student IDs")));
});

test("normalizes replayed responses into dashboard data", () => {
  const captures = [activityCapture, skillsCapture];
  const data = normalizeIxlData(successfulReplays(captures), captures, "Indy");
  assert.equal(data.student.name, "Indy");
  assert.equal(data.student.id, "stu-indy");
  assert.equal(data.student.verified, true);
  assert.equal(data.activity.length, 2);
  assert.equal(data.skills.length, 2);
  assert.equal(data.activity[0].skill, "Add fractions with unlike denominators");
  assert.equal(data.activity[0].questions, 18);
  assert.equal(data.activity[0].minutes, 12);
  assert.equal(data.activity[1].skill, "Identify main idea");
  assert.equal(data.skills.find((skill) => skill.id === "skill-main-idea").smartScore, 91);
});

test("filters a different named student's complete subtree", () => {
  const captures = [siblingCapture];
  const data = normalizeIxlData(successfulReplays(captures), captures, "Indy");
  assert.equal(data.student.verified, true);
  assert.equal(data.skills.length, 1);
  assert.equal(data.skills[0].name, "Indy skill");
  assert.ok(!JSON.stringify(data).includes("Other student private skill"));
});

test("does not mistake a graded skill row for another student", () => {
  const capture = clone(skillsCapture);
  capture.response.skills = [{
    studentId: "stu-indy",
    skillId: "graded-skill",
    name: "A skill with its own grade field",
    grade: "Grade 5",
    smartScore: 77,
    questionsAnswered: 10,
  }];
  const data = normalizeIxlData(successfulReplays([capture]), [capture], "Indy");
  assert.equal(data.skills.length, 1);
  assert.equal(data.skills[0].name, "A skill with its own grade field");
});

test("returns warnings and no fabricated rows for unrecognized responses", () => {
  const capture = { ...clone(activityCapture), response: { unexpected: [{ value: 42 }] } };
  const data = normalizeIxlData(successfulReplays([capture]), [capture], "Indy");
  assert.equal(data.activity.length, 0);
  assert.equal(data.skills.length, 0);
  assert.ok(data.warnings.length >= 2);
});

test("sanitized diagnostics omit credentials, query values, and response values", () => {
  const secretCapture = {
    ...clone(activityCapture),
    url: "https://www.ixl.com/api/analytics/123456789/Indy/activity?studentId=secret-student-id&view=full",
  };
  const report = createSanitizedReport([secretCapture], [{ captureId: secretCapture.id, ok: true, status: 200 }], "Indy");
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes("secret-student-id"));
  assert.ok(!serialized.includes("Add fractions"));
  assert.ok(!serialized.includes("stu-indy"));
  assert.ok(!serialized.includes("session-1"));
  assert.ok(report.captures[0].path.includes(":id/:student/activity"));
  assert.deepEqual(report.captures[0].queryKeys, ["studentId", "view"]);
  assert.equal(report.captures[0].replay.ok, true);
});
