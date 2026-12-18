export const questionLogCapture = {
  id: "capture-invented-question-log",
  method: "POST",
  url: "https://www.ixl.com/analytics/questions-log/run?student=invented-student&skill=invented-skill",
  status: 200,
  requestBody: undefined,
  requestBodyOmitted: false,
  response: {
    skillName: "Invented fraction puzzles",
    permacode: "INVENTED-FRACTIONS",
    summary: { firstName: "Indy" },
    table: [
      {
        practiceSession: "invented-session-1",
        sessionStartInstantStr: "2026-12-16T18:30:00Z",
        problems: [
          {
            id: "generic-id-must-not-win",
            solutionId: "solution-pizza-total",
            prompt: "Invented prompt: what fraction of the paper moon is shaded?",
            studentAnswer: "problem metadata must not replace the observed guess",
            correctAnswer: "1/4",
            correct: true,
          },
          {
            solutionUrl: "/analytics/solution/solution-pizza-compare",
            guess: "1/3",
            correct: false,
            misconception: "Invented denominator mix-up",
          },
          {
            details: { question: { problemId: "solution-pizza-equivalent" } },
            prompt: "Invented prompt: name a fraction equivalent to one third.",
            response: "2/6",
            isCorrect: false,
            questionType: "short_answer",
            errorType: "Invented equivalence slip",
          },
          {
            id: "solution-pizza-missing",
            prompt: "Invented prompt: compare two fictional recipe amounts.",
            userAnswer: "1/3",
            answeredCorrectly: false,
            misconception: { name: "Invented denominator mix-up" },
          },
          {
            details: { question: { questionId: "solution-pizza-ungraded" } },
            prompt: "Invented prompt: an ungraded fraction reflection.",
            studentAnswer: "Ungraded draft",
          },
          {
            id: "another-generic-id",
            solutionId: "solution-pizza-total",
            prompt: "Duplicate metadata for deduplication only.",
          },
        ],
      },
    ],
  },
};

export function makeSolutionCapture(solutionId, response) {
  return {
    id: `capture-${solutionId}`,
    method: "GET",
    url: `https://www.ixl.com/analytics/solution/${solutionId}`,
    status: 200,
    response,
  };
}

export const solutionCaptures = [
  makeSolutionCapture("solution-pizza-total", {
    guesses: { "invented-field-a": "1/4" },
    disabledQuestion: {
      content: {
        questionType: "short_answer",
        text: "<p>Invented solution prompt: shade one quarter of the paper moon.</p>",
      },
    },
    studentAnswer: { content: { text: "CONFIGURATION ONLY — NOT THE OBSERVED GUESS" } },
    correctAnswer: { value: "1/4" },
  }),
  makeSolutionCapture("solution-pizza-compare", {
    guesses: { "invented-field-b": "1/3" },
    disabledQuestion: {
      content: {
        questionType: "short_answer",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Invented solution prompt: which recipe uses more flour?" }] },
        ],
      },
    },
    studentAnswer: { content: { text: "ANOTHER CONFIGURATION-ONLY VALUE" } },
    correctAnswer: { value: "1/2" },
  }),
  makeSolutionCapture("solution-pizza-equivalent", {
    guesses: { "invented-field-c": "2/6" },
    disabledQuestion: { content: { text: "Invented solution prompt about equivalent fractions." } },
    studentAnswer: { content: { text: "UNRELATED QUESTION CONFIGURATION" } },
    correctAnswer: { value: "1/3" },
  }),
];

export const questionCaptures = [questionLogCapture, ...solutionCaptures];

export function successfulQuestionReplays(captures = questionCaptures) {
  return captures.map((capture) => ({
    captureId: capture.id,
    ok: true,
    status: 200,
    response: structuredClone(capture.response),
  }));
}
