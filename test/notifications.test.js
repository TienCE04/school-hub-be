import test from "node:test";
import assert from "node:assert/strict";
import { mapPayloadToAndroidData } from "../src/shared/utils/fcm.js";

test("chat preserves sender, text, conversation and a stable ID for socket/FCM deduplication", async () => {
  const payload = { type: "chat", event: "message_received", data: {
    id: 42, conversationId: 7, senderId: 9, sender: { name: "Nguyễn An", avatar: "https://example.com/a.jpg" },
    content: "Hẹn gặp ở phòng B204", createdAt: 1234567890,
  } };
  const a = await mapPayloadToAndroidData(payload);
  const b = await mapPayloadToAndroidData(payload);
  assert.equal(a.notificationId, "message:42");
  assert.equal(a.notificationId, b.notificationId);
  assert.equal(a.title, "Nguyễn An");
  assert.equal(a.content, payload.data.content);
  assert.equal(a.conversationId, "7");
  assert.equal(a.createdAt, "1234567890");
  assert.ok(Object.values(a).every(value => typeof value === "string"));
});

test("attachments have readable content and sender echoes do not create notifications", async () => {
  const data = { id: 43, conversationId: 7, content: "", attachments: [{ name: "Bài tập.pdf" }] };
  const result = await mapPayloadToAndroidData({ type: "chat", event: "message_received", data });
  assert.ok(result.content.length > 0);
  assert.equal(await mapPayloadToAndroidData({ type: "chat", event: "message_sent", data }), null);
});

test("post and assignment notifications include their actual title, preview and class", async () => {
  for (const type of ["post", "assignment"]) {
    const result = await mapPayloadToAndroidData({ type, event: `${type}_created`, data: {
      postId: 12, assignmentId: 12, classId: 3, classCode: "IT123", authorId: 4,
      title: "Bài thực hành tuần 2", content: "Nộp báo cáo trước thứ Sáu",
    } });
    assert.equal(result.notificationId, `${type}:12`);
    assert.equal(result.title, "Bài thực hành tuần 2");
    assert.match(result.content, /IT123.*Nộp báo cáo/);
  }
});

test("a zero grade is included and typed attendance carries the exact session", async () => {
  const grade = await mapPayloadToAndroidData({ type: "notification", data: {
    id: "grade-1", notificationType: "Assignment", title: "Đã chấm điểm", content: "Bài thực hành", grade: 0,
    assignmentId: 1, classCode: "IT123",
  } });
  assert.match(grade.content, /Điểm: 0/);
  const attendance = await mapPayloadToAndroidData({ type: "notification", data: {
    id: "attendance-open:5", notificationType: "Attendance", title: "Điểm danh đang mở", content: "IT123 · 08:00 – 08:15 · B204",
    sessionId: 5, classId: 3, classCode: "IT123",
  } });
  assert.equal(attendance.type, "Attendance");
  assert.equal(attendance.sessionId, "5");
  assert.equal(attendance.notificationId, "attendance-open:5");
});

test("non-user events are ignored and long Vietnamese text fits the FCM payload", async () => {
  for (const event of ["post_updated", "post_deleted"]) {
    assert.equal(await mapPayloadToAndroidData({ type: "post", event, data: {} }), null);
  }
  const result = await mapPayloadToAndroidData({ type: "post", event: "post_created", data: {
    postId: 1, classCode: "IT123", title: "Thông báo", content: "Điểm danh có mặt. ".repeat(1000),
  } });
  assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") <= 3500);
});
