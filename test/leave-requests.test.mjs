import { test } from "node:test";
import assert from "node:assert/strict";
import { createLeaveRequestService } from "../src/modules/leave_requests/leave-requests.service.js";
import { leaveDay, leaveDayRange, applyApprovedSessionLeaves } from "../src/modules/leave_requests/leave-attendance.js";
import { finalizeAttendanceSession } from "../src/modules/attendance/sessions/attendance.session-lifecycle.service.js";
import { pubClient, subClient } from "../src/realtime/redis.js";
pubClient.disconnect(); subClient.disconnect();

const date = new Date("2026-12-05T17:00:00Z");
const fixture = () => {
  let state = {
    requests: [{ id: 1, studentId: 3, classId: 9, date, reason: "Bị ốm", status: "PENDING", createdAt: date, updatedAt: date }],
    records: [
      { id: 1, studentId: 3, sessionId: 10, status: "ABSENT", verificationStatus: "NOT_STARTED" },
      { id: 2, studentId: 3, sessionId: 11, status: "PRESENT", verificationStatus: "VERIFIED" },
      { id: 3, studentId: 3, sessionId: 12, status: "ABSENT", verificationStatus: "NOT_STARTED" },
      { id: 4, studentId: 4, sessionId: 10, status: "ABSENT", verificationStatus: "NOT_STARTED" },
    ],
    sessions: [{ id: 10, classId: 9, attendanceDate: date, status: "ENDED" },
      { id: 11, classId: 9, attendanceDate: date, status: "ENDED" },
      { id: 12, classId: 8, attendanceDate: date, status: "ENDED" }],
    reviews: [], audits: [], activeMember: true,
  };
  let failRecordWrite = false;
  const inRange = (date, range) => date >= range.gte && date < range.lt;
  const enrich = row => ({ ...row, class: { name: "Toán", code: "A01" }, student: { name: "An" }, reviewedBy: { name: "Thầy Bình" } });
  const tx = {
    $queryRaw: async () => [],
    classMember: { findUnique: async ({ where }) => ({ status: state.activeMember ? "ACTIVE" : "LEFT", user: { role: where.userId_classId.userId === 3 ? "STUDENT" : "TEACHER" } }) },
    leaveRequest: {
      findUnique: async ({ where }) => { const row = state.requests.find(r => r.id === where.id); return row ? enrich(row) : null; },
      findFirst: async ({ where }) => state.requests.find(row => row.id !== where.id?.not && row.studentId === where.studentId && row.classId === where.classId && inRange(row.date, where.date) && where.status.in.includes(row.status)),
      findMany: async ({ where }) => state.requests.filter(row => row.classId === where.classId && row.status === where.status && inRange(row.date, where.date)),
      updateMany: async ({ where, data }) => {
        const row = state.requests.find(row => row.id === where.id && row.status === where.status);
        if (!row) return { count: 0 }; Object.assign(row, data, { updatedAt: new Date() }); return { count: 1 };
      },
      deleteMany: async ({ where }) => {
        const index = state.requests.findIndex(row => row.id === where.id && row.studentId === where.studentId && row.status === where.status);
        if (index < 0) return { count: 0 }; state.requests.splice(index, 1); return { count: 1 };
      },
      create: async ({ data }) => { const row = { id: state.requests.length + 1, status: "PENDING", createdAt: new Date(), updatedAt: new Date(), ...data }; state.requests.push(row); return enrich(row); },
    },
    attendanceRecord: {
      count: async ({ where }) => state.records.filter(row => row.sessionId === where.sessionId && row.status === where.status).length,
      findMany: async ({ where }) => state.records.filter(row => {
        const session = state.sessions.find(s => s.id === row.sessionId);
        return row.studentId === where.studentId && row.status === where.status && session.classId === where.session.classId
          && inRange(session.attendanceDate, where.session.attendanceDate) && where.session.status.in.includes(session.status)
          && (!where.session.id || session.id === where.session.id);
      }),
      updateMany: async ({ where, data }) => {
        if (failRecordWrite) throw new Error("write failed");
        if (where.sessionId) {
          const records = state.records.filter(row => row.sessionId === where.sessionId && row.status === where.status);
          records.forEach(row => Object.assign(row, data)); return { count: records.length };
        }
        const row = state.records.find(row => row.id === where.id && row.status === where.status);
        if (!row) return { count: 0 }; Object.assign(row, data); return { count: 1 };
      },
    },
    attendanceReview: { create: async ({ data }) => state.reviews.push(data) },
    attendanceAuditLog: { create: async ({ data }) => state.audits.push(data) },
    attendanceSession: { updateMany: async ({ where, data }) => {
      const session = state.sessions.find(row => row.id === where.id && row.status === where.status);
      if (!session) return { count: 0 }; Object.assign(session, data); return { count: 1 };
    } },
    attendanceAttempt: { updateMany: async () => ({ count: 0 }) },
    attendanceSessionConfig: { updateMany: async () => ({ count: 1 }) },
    attendanceSessionChallenge: { updateMany: async () => ({ count: 1 }) },
  };
  const database = { ...tx, $transaction: async work => { const before = structuredClone(state); try { return await work(tx); } catch (error) { state = before; throw error; } } };
  return { tx, service: createLeaveRequestService({ database }), get state() { return state; }, set failRecordWrite(value) { failRecordWrite = value; } };
};
const teacher = { id: 5, role: "TEACHER" };

test("Vietnam date ranges include old UTC-midnight requests and new Vietnam-midnight requests", () => {
  assert.equal(leaveDay(date), "2026-12-06");
  const range = leaveDayRange("2026-12-06T00:00:00Z");
  assert.equal(range.gte.toISOString(), date.toISOString());
  assert.equal(range.lt.toISOString(), "2026-12-06T17:00:00.000Z");
  assert.throws(() => leaveDay("invalid"), { statusCode: 400 });
  assert.throws(() => leaveDay("2026-02-30"), { statusCode: 400 });
  assert.throws(() => leaveDay(null), { statusCode: 400 });
});
test("approval excuses only this student's ABSENT records in the same class/day, preserving face verification", async () => {
  const f = fixture();
  const result = await f.service.updateLeaveRequestStatus(teacher, 1, "APPROVED", "Chấp thuận giấy khám");
  assert.equal(result.excusedCount, 1);
  assert.equal(f.state.records[0].status, "EXCUSED");
  assert.equal(f.state.records[0].leaveRequestId, 1);
  assert.equal(f.state.records[0].verificationStatus, "NOT_STARTED");
  assert.deepEqual(f.state.records.slice(1).map(r => r.status), ["PRESENT", "ABSENT", "ABSENT"]);
  assert.equal(f.state.reviews[0].decision, "MARK_EXCUSED");
  assert.equal(f.state.requests[0].reviewedById, 5);
  assert.equal(f.state.audits.length, 1);
});
test("rejection and repeat decisions cannot modify attendance", async () => {
  const f = fixture();
  await f.service.updateLeaveRequestStatus(teacher, 1, "REJECTED", "Không đủ căn cứ");
  assert.equal(f.state.records[0].status, "ABSENT");
  await assert.rejects(f.service.updateLeaveRequestStatus(teacher, 1, "APPROVED"), { statusCode: 409 });
  assert.equal(f.state.requests[0].status, "REJECTED");
});
test("attendance failure rolls back the approval and reviewer metadata", async () => {
  const f = fixture(); f.failRecordWrite = true;
  await assert.rejects(f.service.updateLeaveRequestStatus(teacher, 1, "APPROVED"), /write failed/);
  assert.equal(f.state.requests[0].status, "PENDING");
  assert.equal(f.state.requests[0].reviewedById, undefined);
});
test("an approval before the session ends is applied when the matching absence is finalized", async () => {
  const f = fixture(); f.state.records[0].status = "PENDING";
  const result = await f.service.updateLeaveRequestStatus(teacher, 1, "APPROVED");
  assert.equal(result.excusedCount, 0);
  f.state.records[0].status = "ABSENT";
  await applyApprovedSessionLeaves(f.tx, f.state.sessions[0]);
  assert.equal(f.state.records[0].status, "EXCUSED");
  await applyApprovedSessionLeaves(f.tx, f.state.sessions[0]);
  assert.equal(f.state.reviews.length, 1);
});
test("inactive members cannot create or review requests; duplicate dates and malformed evidence are rejected", async () => {
  const f = fixture(); const request = { studentId: 3, classId: 9, date: "2026-12-06T00:00:00Z", reason: "Bị ốm" };
  await assert.rejects(f.service.createLeaveRequest(request), { statusCode: 409 });
  await assert.rejects(f.service.createLeaveRequest({ ...request, evidence: "javascript:alert(1)" }), { statusCode: 400 });
  f.state.activeMember = false;
  await assert.rejects(f.service.createLeaveRequest(request), { statusCode: 403 });
  await assert.rejects(f.service.updateLeaveRequestStatus(teacher, 1, "APPROVED"), { statusCode: 403 });
});

test("students can update their own pending request and keep it pending", async () => {
  const f = fixture();
  const result = await f.service.updateStudentLeaveRequest({ id: 3, role: "STUDENT" }, 1, {
    classId: 9, date: "2026-12-08T00:00:00+07:00", reason: "Tái khám", evidence: "https://example.com/receipt.jpg",
  });
  assert.equal(result.date, "2026-12-07T17:00:00.000Z");
  assert.equal(result.reason, "Tái khám");
  assert.equal(result.evidence, "https://example.com/receipt.jpg");
  assert.equal(result.status, "PENDING");
  assert.equal(f.state.requests.length, 1);
});

test("students can only update their own pending requests", async () => {
  const f = fixture();
  await assert.rejects(f.service.updateStudentLeaveRequest({ id: 4, role: "STUDENT" }, 1, {
    classId: 9, date: "2026-12-08T00:00:00+07:00", reason: "Tái khám",
  }), { statusCode: 404 });
  f.state.requests[0].status = "APPROVED";
  await assert.rejects(f.service.updateStudentLeaveRequest({ id: 3, role: "STUDENT" }, 1, {
    classId: 9, date: "2026-12-08T00:00:00+07:00", reason: "Tái khám",
  }), { statusCode: 409 });
  assert.equal(f.state.requests.length, 1);
});

test("students can delete their own pending request but cannot delete another student's or reviewed request", async () => {
  const f = fixture();
  await assert.rejects(f.service.deleteStudentLeaveRequest({ id: 4, role: "STUDENT" }, 1), { statusCode: 404 });
  await f.service.deleteStudentLeaveRequest({ id: 3, role: "STUDENT" }, 1);
  assert.equal(f.state.requests.length, 0);

  const reviewed = fixture();
  reviewed.state.requests[0].status = "REJECTED";
  await assert.rejects(reviewed.service.deleteStudentLeaveRequest({ id: 3, role: "STUDENT" }, 1), { statusCode: 409 });
  assert.equal(reviewed.state.requests.length, 1);
});

for (const reason of ["TEACHER_ENDED", "SESSION_EXPIRED"]) {
  test(`session finalization applies approved leave and returns the remaining absence count: ${reason}`, async () => {
    const f = fixture();
    f.state.sessions[0].status = "ACTIVE";
    f.state.records[0].status = "PENDING";
    await f.service.updateLeaveRequestStatus(teacher, 1, "APPROVED");
    const result = await finalizeAttendanceSession(f.tx, { ...f.state.sessions[0] }, 5, reason);
    assert.equal(result.finalized, true);
    assert.equal(result.absentCount, 1);
    assert.equal(f.state.records[0].status, "EXCUSED");
    assert.equal(f.state.records[3].status, "ABSENT");
    assert.equal(f.state.sessions[0].status, "ENDED");
    assert.equal((await finalizeAttendanceSession(f.tx, f.state.sessions[0], 5, reason)).finalized, false);
  });
}
