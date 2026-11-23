export const ASSIGNMENT_ACTIONS = Object.freeze({
  CREATED: "created",
  GRADED: "graded",
});

export const ASSIGNMENT_NOTIFICATION_KINDS = Object.freeze({
  NEW_ASSIGNMENT: "NEW_ASSIGNMENT",
  SUBMISSION_CREATED: "SUBMISSION",
  SUBMISSION_GRADED: "GRADE",
});

export const ASSIGNMENT_NOTIFICATION_MESSAGES = Object.freeze({
  NEW_ASSIGNMENT: ({ assignmentTitle }) => ({
    title: "Bài tập mới",
    content: `Bài tập: ${assignmentTitle}`,
  }),
  SUBMISSION_CREATED: ({ studentName, assignmentTitle }) => ({
    title: "Bài nộp mới",
    content: `${studentName} đã nộp bài: ${assignmentTitle}`,
  }),
  SUBMISSION_GRADED: ({ assignmentTitle }) => ({
    title: "Bài tập đã được chấm điểm",
    content: `Bài nộp của bạn cho ${assignmentTitle} đã được chấm điểm.`,
  }),
});
