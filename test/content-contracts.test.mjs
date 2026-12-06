import { test } from "node:test";
import assert from "node:assert/strict";
import { createClassDto, createPostDto } from "../src/modules/classes/dto/class.dto.js";
import { createAssignmentDto, submitAssignmentDto, gradeSubmissionDto } from "../src/modules/assignments/dto/assignment.dto.js";
import { sendMessageDto } from "../src/modules/messages/dto/messages.dto.js";
import { toStudentAssignmentDetailDto, toSubmissionDto } from "../src/modules/assignments/dto/assignment-response.dto.js";

test("class DTO trims names and normalizes semester IDs", () => {
  assert.deepEqual(createClassDto({ name: "  Lớp A  ", description: "", semesterId: "12", code: "A01" }), {
    name: "Lớp A", description: "", semesterId: 12, code: "A01",
  });
  assert.throws(() => createClassDto({ name: " ", semesterId: 12 }), /Name/);
  assert.throws(() => createClassDto({ name: "Lớp A", semesterId: "0" }), /semesterId/);
});

test("post DTO validates kind and required text while normalizing attachments", () => {
  const post = createPostDto({
    title: "  Thông báo ", content: " Nội dung ", type: "ANNOUNCEMENT", classCode: 147206,
    attachments: [{ url: "https://files.test/a.pdf" }],
  });
  assert.equal(post.title, "Thông báo");
  assert.equal(post.content, "Nội dung");
  assert.equal(post.classCode, "147206");
  assert.equal(post.dueDate, null);
  assert.equal(post.attachments.length, 1);
  assert.throws(() => createPostDto({ title: "Bài", content: "Nội dung", type: "OTHER", classCode: "A01" }), /Invalid post type/);
  assert.throws(() => createPostDto({ title: " ", content: "Nội dung", type: "ANNOUNCEMENT", classCode: "A01" }), /Title/);
});

test("assignment DTO validates due date, submission attachments, and grade range", () => {
  const assignment = createAssignmentDto({ title: "Bài 1", content: "Yêu cầu", classCode: 147206, dueDate: "2026-12-20T10:00:00+07:00" });
  assert.equal(assignment.type, "ASSIGNMENT");
  assert.equal(assignment.classCode, "147206");
  assert.ok(assignment.dueDate instanceof Date);
  assert.deepEqual(assignment.attachments, []);
  assert.throws(() => createAssignmentDto({ title: "Bài", content: "Yêu cầu", classCode: "A01", dueDate: "not-a-date" }), /Invalid dueDate/);

  assert.deepEqual(submitAssignmentDto({ attachments: [{ url: "https://files.test/work.pdf" }] }).attachments.length, 1);
  assert.throws(() => submitAssignmentDto({ attachments: [] }), /required/);
  assert.equal(gradeSubmissionDto({ grade: "0", feedback: "" }).grade, 0);
  assert.equal(gradeSubmissionDto({ grade: 10, feedback: "Tốt" }).grade, 10);
  for (const grade of [-0.1, 10.1, "NaN"]) assert.throws(() => gradeSubmissionDto({ grade }));
});

test("message DTO requires a recipient and content or attachment", () => {
  assert.deepEqual(sendMessageDto({ receiverId: "9", content: "  Xin chào  " }), {
    conversationId: null, receiverId: 9, content: "Xin chào", attachments: [],
  });
  assert.deepEqual(sendMessageDto({ conversationId: "4", attachments: [{ url: "https://files.test/a.png" }] }), {
    conversationId: 4, receiverId: null, content: "", attachments: [{ url: "https://files.test/a.png", name: "a.png", mimeType: "image/png", size: null }],
  });
  assert.throws(() => sendMessageDto({ content: "Xin chào" }), /Conversation ID or Receiver ID/);
  assert.throws(() => sendMessageDto({ conversationId: 4, content: " ", attachments: [] }), /content or attachment/);
});

test("assignment response DTO exposes only the current student's submission and serializes dates", () => {
  const assignment = {
    id: 7, title: "Bài 1", content: "Yêu cầu", dueDate: new Date("2026-12-20T03:00:00Z"),
    class: { id: 3, code: "A01", name: "Lớp A" },
  };
  const dto = toStudentAssignmentDetailDto(assignment, null);
  assert.equal(dto.classCode, "A01");
  assert.equal(dto.submission, null);

  const submission = toSubmissionDto({
    id: 11, student: { id: 2, name: "Student", email: "s@example.test", role: "STUDENT" },
    submittedAt: new Date("2026-12-10T03:00:00Z"), attachments: [], grade: null, feedback: null, status: "SUBMITTED",
  });
  assert.equal(submission.submittedAt, "2026-12-10T03:00:00.000Z");
  assert.equal(submission.student.avatar, "");
});
