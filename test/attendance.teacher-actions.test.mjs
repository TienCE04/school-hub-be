import { test } from "node:test";
import assert from "node:assert/strict";
import { createAttendanceStatusUpdater } from "../src/modules/attendance/teacher/attendance.teacher-records.service.js";
import { createTeacherSessionDeletion } from "../src/modules/attendance/teacher/attendance.teacher-session.service.js";
import { pubClient, subClient } from "../src/realtime/redis.js";
pubClient.disconnect();
subClient.disconnect();

const teacher = { id: 1, role: "TEACHER" };
const fixture = (status = "ENDED") => {
  const record = { id: 3, studentId: 4, sessionId: 2, status: "ABSENT", verificationStatus: "NOT_STARTED",
    updatedAt: new Date("2026-12-05T03:00:00Z") };
  const session = { id: 2, classId: 9, teacherId: 1, status, config: { allowManualReview: false }, _count: { participants: 5, records: 5 } };
  const audits = [], reviews = [];
  let deleted = false, invalidated = false;
  const tx = {
    $queryRaw: async () => [],
    classMember: { findUnique: async () => ({ status: "ACTIVE", user: { role: "TEACHER" } }) },
    attendanceSession: { findUnique: async () => session, delete: async () => { deleted = true; } },
    attendanceRecord: {
      findUnique: async () => ({ ...record }),
      updateMany: async ({ where, data }) => {
        if (where.status !== record.status || +where.updatedAt !== +record.updatedAt) return { count: 0 };
        Object.assign(record, data, { updatedAt: new Date() });
        return { count: 1 };
      },
    },
    attendanceReview: { create: async ({ data }) => reviews.push(data) },
    attendanceAuditLog: { create: async ({ data }) => audits.push(data) },
  };
  const database = { $transaction: work => work(tx) };
  return { record, session, audits, reviews,
    update: createAttendanceStatusUpdater({ database }),
    remove: createTeacherSessionDeletion({ database, invalidate: () => { invalidated = true; }, scheduleEvents: { emit() {} } }),
    get deleted() { return deleted; }, get invalidated() { return invalidated; },
    request: () => ({ status: "LATE", expectedStatus: record.status, expectedUpdatedAt: record.updatedAt.toISOString(), note: "Giảng viên đối soát" }),
  };
};

test("teacher can correct an ended session even when face manual review is disabled, with audit and exact status", async () => {
  const f = fixture();
  const result = await f.update(teacher, 3, f.request());
  assert.equal(result.status, "LATE");
  assert.equal(result.source, "MANUAL");
  assert.equal(f.reviews[0].previousStatus, "ABSENT");
  assert.equal(f.reviews[0].newStatus, "LATE");
  assert.equal(f.audits[0].metadata.reasonCode, "MANUAL_STATUS_CORRECTION");
  assert.equal(f.record.verificationStatus, "NOT_STARTED");
});

test("stale edits and unrelated teachers cannot overwrite an attendance record", async () => {
  const f = fixture();
  await assert.rejects(f.update(teacher, 3, { ...f.request(), expectedStatus: "PRESENT" }), { code: "RECORD_ALREADY_UPDATED" });
  await assert.rejects(f.update({ id: 99, role: "TEACHER" }, 3, f.request()), { statusCode: 404 });
  assert.equal(f.record.status, "ABSENT");
  assert.equal(f.audits.length, 0);
});

test("manual changes require a reason and an editable session", async () => {
  const f = fixture("SCHEDULED");
  await assert.rejects(f.update(teacher, 3, { ...f.request(), note: " " }), { statusCode: 400 });
  await assert.rejects(f.update(teacher, 3, f.request()), { code: "SESSION_NOT_EDITABLE" });
});

test("an ended session containing attendance data can be deleted with an audit and schedule invalidation", async () => {
  const f = fixture();
  assert.deepEqual(await f.remove(teacher, 2), { sessionId: 2, deleted: true });
  assert.equal(f.deleted, true);
  assert.equal(f.invalidated, true);
  assert.equal(f.audits[0].metadata.deletedRecordCount, 5);
});

test("active sessions and unrelated teachers cannot delete attendance data", async () => {
  const f = fixture("ACTIVE");
  await assert.rejects(f.remove(teacher, 2), { code: "SESSION_NOT_DELETABLE" });
  f.session.status = "ENDED";
  await assert.rejects(f.remove({ id: 99, role: "TEACHER" }, 2), { statusCode: 404 });
  assert.equal(f.deleted, false);
});
