import test from "node:test";
import assert from "node:assert/strict";
import {
  captureToTemplate,
  createSkillExpansionTemplates,
  mergeTemplates,
} from "../extension/request-templates.js";
import { questionsLogCapture } from "./fixtures/captures.js";

function baseTemplate() {
  const template = captureToTemplate(questionsLogCapture, ["activity", "skills"]);
  const url = new URL(template.url);
  url.searchParams.set("skill", "SKILL-A");
  url.searchParams.set("courseId", "course-math");
  url.searchParams.set("subjects", "math");
  template.url = url.href;
  return template;
}

const catalogObservation = {
  captureId: "catalog",
  ok: true,
  response: {
    skills: [
      { permacode: "SKILL-A", skillName: "Synthetic A", courseId: "course-math", subject: "Math" },
      { permacode: "SKILL-B", skillName: "Synthetic B", courseId: "course-math", subject: "Math" },
      { permacode: "SKILL-C", skillName: "Synthetic C", courseId: "course-math", subject: "Math" },
    ],
  },
};

test("converts captures to portable request templates without response data", () => {
  const template = captureToTemplate(questionsLogCapture, ["activity", "skills"]);
  assert.equal(template.captureId, questionsLogCapture.id);
  assert.equal(template.method, "POST");
  assert.ok(!("response" in template));
  assert.deepEqual(template.kinds, ["activity", "skills"]);
});

test("merges and deduplicates templates by method, URL, and body", () => {
  const first = baseTemplate();
  const duplicate = { ...first, timestamp: first.timestamp + 100 };
  const merged = mergeTemplates([first], [duplicate]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].timestamp, first.timestamp + 100);
});

test("constructs additional Questions Log requests from observed skill metadata", () => {
  const base = baseTemplate();
  const expanded = createSkillExpansionTemplates([base], [catalogObservation], [base]);
  assert.equal(expanded.length, 2);
  const skills = expanded.map((template) => new URL(template.url).searchParams.get("skill")).sort();
  assert.deepEqual(skills, ["SKILL-B", "SKILL-C"]);
  assert.ok(expanded.every((template) => template.method === "POST"));
  assert.ok(expanded.every((template) => !("response" in template)));
});

test("does not invent expansion requests without a multi-skill catalog", () => {
  const base = baseTemplate();
  assert.deepEqual(createSkillExpansionTemplates([base], [{ ok: true, response: questionsLogCapture.response }], [base]), []);
});

test("filters catalog entries incompatible with the learned course", () => {
  const observation = structuredClone(catalogObservation);
  observation.response.skills[1].courseId = "different-course";
  const expanded = createSkillExpansionTemplates([baseTemplate()], [observation], [baseTemplate()]);
  assert.equal(expanded.length, 1);
  assert.equal(new URL(expanded[0].url).searchParams.get("skill"), "SKILL-C");
});
