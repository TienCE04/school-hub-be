import { test } from "node:test";
import assert from "node:assert/strict";
import { createTeacherSessionUpdater } from "../src/modules/attendance/teacher/attendance.teacher-session.service.js";
import { normalizeSessionConfig } from "../src/modules/attendance/sessions/attendance.session-config.js";
import { canDeletePost } from "../src/modules/classes/post-permissions.js";
import { pubClient, subClient } from "../src/realtime/redis.js";
pubClient.disconnect();
subClient.disconnect();

const teacher = { id: 7, role: "TEACHER" };
const now = new Date("2026-12-07T01:00:00Z");
const future = new Date("2026-12-07T03:00:00Z");
const fixture = (currentTime = now) => {
  const session = {
    id: 20, classId: 8, teacherId: 7, subjectId: 9, status: "DRAFT",
    startsAt: future, expiresAt: new Date("2027-01-30T16:59:00Z"),
    updatedAt: new Date("2026-12-06T01:00:00Z"),
    config: { ...normalizeSessionConfig(), teacherReminderMinutes: null },
    _count: { participants: 0, records: 0 },
  };
  const subject = {
    id: 9, classId: 8, startDate: future,
    startTime: new Date("2026-12-07T03:00:00Z"), endTime: new Date("2026-12-07T05:00:00Z"),
    weekRanges: [{ startWeek: 1, endWeek: 4 }],
    semester: { startDate: new Date("2026-12-01T00:00:00Z"), endDate: new Date("2027-01-30T16:59:00Z") },
  };
  const effects = [], writes = [];
  let reads = 0;
  let afterLock = () => {};
  const tx = {
    $queryRaw: async () => { afterLock(); return []; },
    classMember: { findUnique: async () => ({ status: "ACTIVE", user: { role: "TEACHER" } }) },
    subject: { findUnique: async () => subject },
    attendanceSession: {
      findUnique: async () => { reads++; return session; },
      update: async ({ data }) => {
        writes.push(data);
        return { ...session, ...data, config: { ...session.config, ...data.config.upsert.update },
          updatedAt: now, class: { code: "A08", name: "Lớp A" }, subject: { title: "Môn A" } };
      },
    },
    attendanceAuditLog: { create: async ({ data }) => { writes.push(data); } },
  };
  const update = createTeacherSessionUpdater({
    database: { $transaction: async work => { const result = await work(tx); effects.push("commit"); return result; } },
    clock: () => currentTime,
    invalidate: () => effects.push("invalidate"),
    scheduleEvents: { emit: () => effects.push("scheduler") },
    notifyConfig: async () => effects.push("notify"),
  });
  return { session, writes, effects, update, race: fn => { afterLock = fn; }, get reads() { return reads; } };
};

test("editing a draft schedules its new deadline, preserves settings and notifies only after commit", async () => {
  const f = fixture();
  const result = await f.update(teacher, 20, {
    startMode: "SCHEDULED", startsAt: future.toISOString(), expectedUpdatedAt: f.session.updatedAt.toISOString(),
    config: { durationMinutes: 20, notifyTeacherBefore: true, teacherReminderMinutes: 15 },
  });
  assert.equal(result.status, "SCHEDULED");
  assert.equal(result.config.durationMinutes, 20);
  assert.equal(result.config.requireFace, true);
  assert.equal(f.writes[0].expiresAt.toISOString(), "2026-12-07T03:25:00.000Z");
  assert.equal(f.writes[0].reminderClaimedAt, null);
  assert.equal(f.writes[1].action, "UPDATE_SESSION");
  assert.deepEqual(f.effects, ["commit", "invalidate", "scheduler", "notify"]);
});

test("a scheduled session can return to manual start without changing its owner or class", async () => {
  const f = fixture();
  f.session.status = "SCHEDULED";
  const result = await f.update(teacher, 20, { startMode: "MANUAL", config: { notifyTeacherBefore: false } });
  assert.equal(result.status, "DRAFT");
  assert.equal(result.config.teacherReminderMinutes, null);
  assert.equal(f.writes[0].expiresAt.getTime(), f.session.expiresAt.getTime());
  assert.equal(Object.hasOwn(f.writes[0], "teacherId"), false);
});

test("config can be edited just before start while moving the time still requires five minutes notice", async () => {
  const f = fixture(new Date("2026-12-07T02:58:00Z"));
  f.session.status = "SCHEDULED";
  assert.equal((await f.update(teacher, 20, { config: { durationMinutes: 20 } })).status, "SCHEDULED");
  await assert.rejects(f.update(teacher, 20, { startsAt: "2026-12-07T03:01:00Z" }), { statusCode: 400 });
});

test("active, ended, due, and populated sessions reject edits without writes or notifications", async () => {
  for (const mutate of [
    s => { s.status = "ACTIVE"; }, s => { s.status = "ENDED"; },
    s => { s.status = "SCHEDULED"; s.startsAt = now; },
    s => { s._count.records = 1; }, s => { s._count.participants = 1; },
  ]) {
    const f = fixture(); mutate(f.session);
    await assert.rejects(f.update(teacher, 20, { config: { durationMinutes: 20 } }), { code: "SESSION_NOT_EDITABLE" });
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.effects, []);
  }
});

test("edit rechecks status after the scope lock to reject a concurrent session start", async () => {
  const f = fixture();
  f.race(() => { f.session.status = "ACTIVE"; });
  await assert.rejects(f.update(teacher, 20, { config: { durationMinutes: 20 } }), { code: "SESSION_NOT_EDITABLE" });
  assert.equal(f.reads, 2);
  assert.deepEqual(f.writes, []);
});

test("unrelated teachers, stale forms and attempts to move sessions to other classes are rejected", async () => {
  const f = fixture();
  await assert.rejects(f.update({ id: 99, role: "TEACHER" }, 20, { config: {} }), { statusCode: 404 });
  await assert.rejects(f.update(teacher, 20, { expectedUpdatedAt: now.toISOString(), config: {} }), { code: "SESSION_ALREADY_UPDATED" });
  await assert.rejects(f.update(teacher, 20, { classId: 90, config: {} }), { statusCode: 400 });
  assert.deepEqual(f.writes, []);
});

test("invalid timing and invalid config cannot be saved", async () => {
  const f = fixture();
  await assert.rejects(f.update(teacher, 20, { startMode: "SCHEDULED", startsAt: now.toISOString() }), { statusCode: 400 });
  await assert.rejects(f.update(teacher, 20, { startMode: "SCHEDULED", startsAt: "2026-12-07T04:55:00Z" }), { statusCode: 400 });
  for (const config of [{ requireFace: null }, { durationMinutes: false }, { lateAfterMinutes: -1 }, { notifyTeacherBefore: "yes" }]) {
    await assert.rejects(f.update(teacher, 20, { config }), { statusCode: 400 });
  }
  assert.deepEqual(f.writes, []);
});

test("post deletion permits the owner, class teacher moderating a student, and admins", () => {
  const studentPost = { authorId: 4, author: { role: "STUDENT" } };
  const active = { status: "ACTIVE", user: { role: "TEACHER" } };
  const studentMember = { status: "ACTIVE", user: { role: "STUDENT" } };
  assert.equal(canDeletePost({ id: 4, role: "STUDENT" }, studentPost, studentMember), true);
  assert.equal(canDeletePost({ id: 5, role: "STUDENT" }, studentPost, studentMember), false);
  assert.equal(canDeletePost(teacher, studentPost, active), true);
  assert.equal(canDeletePost(teacher, { authorId: 9, author: { role: "TEACHER" } }, active), false);
  assert.equal(canDeletePost(teacher, studentPost, null), false);
  assert.equal(canDeletePost(teacher, studentPost, studentMember), false);
  assert.equal(canDeletePost(teacher, studentPost, { status: "REMOVED" }), false);
  assert.equal(canDeletePost({ id: 1, role: "ADMIN" }, studentPost, null), true);
});
