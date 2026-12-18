export const syntheticData = {
  version: 1,
  student: { name: "Indy", id: "synthetic-student", verified: true },
  fetchedAt: new Date().toISOString(),
  activity: [
    { id: "sample-a1", skill: "Multiply decimals by whole numbers", subject: "Grade 5 math", date: "2026-12-16T19:20:00.000Z", questions: 18, minutes: 12.5, smartScore: 82 },
    { id: "sample-a2", skill: "Identify main ideas and supporting details", subject: "Grade 5 language arts", date: "2026-12-15T18:05:00.000Z", questions: 24, minutes: 16, smartScore: 91 },
    { id: "sample-a3", skill: "Add fractions with unlike denominators", subject: "Grade 5 math", date: "2026-12-14T20:10:00.000Z", questions: 15, minutes: 10.4, smartScore: 74 },
    { id: "sample-a4", skill: "Use context to identify word meaning", subject: "Grade 5 language arts", date: "2026-12-12T17:45:00.000Z", questions: 20, minutes: 14.2, smartScore: 88 },
  ],
  skills: [
    { id: "sample-s1", name: "Identify main ideas and supporting details", subject: "Language arts", smartScore: 91, proficiency: "Proficient", questions: 64, minutes: 42, lastPracticed: "2026-12-15T18:05:00.000Z" },
    { id: "sample-s2", name: "Use context to identify word meaning", subject: "Language arts", smartScore: 88, proficiency: "Proficient", questions: 47, minutes: 31.5, lastPracticed: "2026-12-12T17:45:00.000Z" },
    { id: "sample-s3", name: "Multiply decimals by whole numbers", subject: "Math", smartScore: 82, proficiency: "Developing", questions: 39, minutes: 28.4, lastPracticed: "2026-12-16T19:20:00.000Z" },
    { id: "sample-s4", name: "Add fractions with unlike denominators", subject: "Math", smartScore: 74, proficiency: "Developing", questions: 31, minutes: 24.1, lastPracticed: "2026-12-14T20:10:00.000Z" },
  ],
  questions: [
    { id: "sample-q1", sessionId: "sample-a3", solutionId: "sample-solution-1", skill: "Add fractions with unlike denominators", date: "2026-12-14T20:10:00.000Z", prompt: "Synthetic: What is 1/3 + 1/6?", studentAnswer: "2/9", correctAnswer: "1/2", isCorrect: false, questionType: "Short answer", misconception: "Added denominators" },
    { id: "sample-q2", sessionId: "sample-a3", solutionId: "sample-solution-2", skill: "Add fractions with unlike denominators", date: "2026-12-14T20:11:00.000Z", prompt: "Synthetic: What is 1/4 + 1/8?", studentAnswer: "2/12", correctAnswer: "3/8", isCorrect: false, questionType: "Short answer", misconception: "Added denominators" },
    { id: "sample-q3", sessionId: "sample-a1", solutionId: "sample-solution-3", skill: "Multiply decimals by whole numbers", date: "2026-12-16T19:20:00.000Z", prompt: "Synthetic: What is 0.4 × 3?", studentAnswer: "1.2", correctAnswer: "1.2", isCorrect: true, questionType: "Short answer", misconception: null },
  ],
  analysis: [
    { skill: "Add fractions with unlike denominators", total: 2, correct: 0, incorrect: 2, accuracy: 0, repeatedIncorrectAnswers: [], misconceptions: [{ name: "Added denominators", count: 2 }], summary: "2 questions; 0 correct and 2 incorrect where correctness is known; 0% accuracy. 1 explicit misconception tag recorded." },
  ],
  retrieval: { mode: "direct", skillRequests: 4, solutionRequests: 3 },
  warnings: [],
};

export const syntheticDiagnostics = {
  version: 1,
  generatedAt: new Date().toISOString(),
  note: "Synthetic report for UI preview only.",
  captures: [
    { id: "sample-c1", method: "GET", path: "/api/analytics/:id/activity", queryKeys: ["limit"], status: 200, contentType: "application/json", candidateKinds: ["activity"], replayable: true, responseShape: { sessions: { type: "array", items: { skillName: "string", questionsAnswered: "number" } } }, replay: { ok: true, status: 200, error: null } },
    { id: "sample-c2", method: "GET", path: "/api/analytics/:id/skills", queryKeys: [], status: 200, contentType: "application/json", candidateKinds: ["skills"], replayable: true, responseShape: { skills: { type: "array", items: { name: "string", smartScore: "number" } } }, replay: { ok: true, status: 200, error: null } },
  ],
};
