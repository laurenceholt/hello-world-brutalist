export const activityCapture = {
  id: "capture-activity",
  method: "GET",
  url: "https://www.ixl.com/api/analytics/usage/activity?studentId=stu-indy&limit=20",
  status: 200,
  contentType: "application/json",
  timestamp: 100,
  response: {
    student: { id: "stu-indy", name: "Indy", grade: "Grade 5" },
    sessions: [
      {
        sessionId: "session-1",
        skill: { id: "skill-fractions", name: "Add fractions with unlike denominators" },
        subject: "Math",
        practiceDate: "2026-12-16T19:00:00Z",
        questionsAnswered: 18,
        timeSpentSeconds: 720,
        smartScore: 82,
      },
      {
        sessionId: "session-2",
        skill: { id: "skill-main-idea", name: "Identify main idea" },
        subject: "Language arts",
        practiceDate: "2026-12-15T18:00:00Z",
        questionsAnswered: 24,
        timeSpentSeconds: 900,
        smartScore: 91,
      },
    ],
  },
};

export const skillsCapture = {
  id: "capture-skills",
  method: "GET",
  url: "https://www.ixl.com/api/analytics/skill-progress?studentId=stu-indy",
  status: 200,
  contentType: "application/json",
  timestamp: 200,
  response: {
    student: { id: "stu-indy", name: "Indy", grade: "Grade 5" },
    skills: [
      { skillId: "skill-fractions", name: "Add fractions with unlike denominators", subject: "Math", smartScore: 82, proficiency: "Developing", questionsAnswered: 42, timeSpentMinutes: 31.5, lastPracticed: "2026-12-16T19:00:00Z" },
      { skillId: "skill-main-idea", name: "Identify main idea", subject: "Language arts", smartScore: 91, proficiency: "Proficient", questionsAnswered: 61, timeSpentMinutes: 44, lastPracticed: "2026-12-15T18:00:00Z" },
    ],
  },
};

export const siblingCapture = {
  id: "capture-siblings",
  method: "GET",
  url: "https://www.ixl.com/api/analytics/skill-progress",
  status: 200,
  contentType: "application/json",
  timestamp: 300,
  response: {
    students: [
      { id: "stu-other", name: "Sibling", skills: [{ skillId: "other-skill", name: "Other student private skill", smartScore: 12, questionsAnswered: 5, lastPracticed: "2026-12-10T10:00:00Z" }] },
      { id: "stu-indy", name: "Indy", skills: [{ skillId: "indy-skill", name: "Indy skill", smartScore: 88, questionsAnswered: 20, lastPracticed: "2026-12-16T10:00:00Z" }] },
    ],
  },
};

export function successfulReplays(captures) {
  return captures.map((capture) => ({ captureId: capture.id, ok: true, status: 200, response: capture.response }));
}
