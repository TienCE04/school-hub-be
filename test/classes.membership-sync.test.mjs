import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createManageClassMembers,
  createJoinClassByCode,
  createHandleJoinRequest,
} from "../src/modules/classes/classes.service.js";
import {
  createSubjectUpdater,
  createSubjectDeleter,
} from "../src/modules/schedule/schedule.repository.js";
import { addSubjectToSemester as addSubjectController } from "../src/modules/schedule/schedule.controller.js";
import { pubClient, subClient } from "../src/realtime/redis.js";
pubClient.disconnect();
subClient.disconnect();

test("manageClassMembers syncs SubjectMember and checks teacher schedule conflict", async () => {
  const roles = new Map([[1, "TEACHER"], [2, "TEACHER"], [10, "STUDENT"], [11, "STUDENT"]]);
  const state = {
    classMembers: [{ classId: 5, userId: 10, status: "ACTIVE", leftAt: null }],
    subjectMembers: [{ subjectId: 99, userId: 10 }],
  };
  let conflictCheckedWith = null;
  const subject = {
    id: 99,
    startDate: new Date("2026-12-01T00:00:00+07:00"),
    startTime: new Date("2026-12-01T09:00:00+07:00"),
    endTime: new Date("2026-12-01T11:00:00+07:00"),
    weekRanges: [{ startWeek: 1, endWeek: 4 }],
    semester: {
      startDate: new Date("2026-12-01T00:00:00+07:00"),
      endDate: new Date("2027-01-31T23:59:59+07:00"),
      weekRanges: [{ startWeek: 1, endWeek: 8 }],
    },
  };

  const tx = {
    subject: { findUnique: async () => subject },
    classMember: {
      deleteMany: async ({ where }) => {
        const before = state.classMembers.length;
        state.classMembers = state.classMembers.filter(
          (m) => !(m.classId === where.classId && where.userId.in.includes(m.userId)),
        );
        return { count: before - state.classMembers.length };
      },
      createMany: async ({ data }) => {
        let count = 0;
        for (const item of data) {
          if (!state.classMembers.some((m) => m.classId === item.classId && m.userId === item.userId)) {
            state.classMembers.push({ ...item, status: "ACTIVE", leftAt: null });
            count += 1;
          }
        }
        return { count };
      },
      updateMany: async () => ({ count: 0 }),
    },
    subjectMember: {
      deleteMany: async ({ where }) => {
        state.subjectMembers = state.subjectMembers.filter(
          (m) => !(m.subjectId === where.subjectId && where.userId.in.includes(m.userId)),
        );
        return { count: 1 };
      },
      createMany: async ({ data }) => {
        for (const item of data) {
          if (!state.subjectMembers.some((m) => m.subjectId === item.subjectId && m.userId === item.userId)) {
            state.subjectMembers.push({ ...item });
          }
        }
        return { count: data.length };
      },
    },
  };

  const database = {
    user: {
      findMany: async ({ where }) => where.id.in
        .filter((id) => roles.has(id))
        .map((id) => ({ id, role: roles.get(id) })),
    },
    $transaction: async (fn) => fn(tx),
  };

  const manage = createManageClassMembers({
    database,
    findClassForAdmin: async () => ({ id: 5, subject: { id: 99 } }),
    lockSchedule: async () => {},
    checkTeacherSchedule: async (_tx, teacherId) => {
      conflictCheckedWith = teacherId;
      if (teacherId === 2) throw new Error("Giảng viên bị trùng lịch");
    },
  });

  // Adding teacher 1 and student 11, removing student 10 syncs both tables
  const res = await manage(5, { addUserIds: [1, 11], removeUserIds: [10] });
  assert.equal(conflictCheckedWith, 1);
  assert.deepEqual(res, { addedCount: 2, removedCount: 1 });
  assert.deepEqual(state.classMembers.map((m) => m.userId).sort((a, b) => a - b), [1, 11]);
  assert.deepEqual(state.subjectMembers.map((m) => m.userId).sort((a, b) => a - b), [1, 11]);

  // Adding conflicting teacher 2 rejects before mutating memberships
  await assert.rejects(() => manage(5, { addUserIds: [2] }), /trùng lịch/);
  assert.deepEqual(state.classMembers.map((m) => m.userId).sort((a, b) => a - b), [1, 11]);
  assert.deepEqual(state.subjectMembers.map((m) => m.userId).sort((a, b) => a - b), [1, 11]);

  // Invalid user ID is rejected
  await assert.rejects(() => manage(5, { addUserIds: [-5] }), /Invalid user ID/);
});

test("joinClassByCode rejects joining a class in an ended semester", async () => {
  const joinEnded = createJoinClassByCode({
    findClassByCodeWithSchedule: async () => ({
      id: 7,
      semester: { id: 1, endDate: new Date("2026-11-30T23:59:59+07:00") },
      subject: null,
    }),
    clock: () => new Date("2026-12-01T00:00:00+07:00"),
  });

  await assert.rejects(() => joinEnded(10, "CLS001"), /already ended/);
});

test("handleJoinRequest syncs SubjectMember on APPROVED and blocks ended semester", async () => {
  const classMembers = [];
  const subjectMembers = [];
  let reqStatus = "PENDING";

  const tx = {
    classJoinRequest: {
      update: async ({ data }) => { reqStatus = data.status; },
    },
    classMember: {
      findUnique: async () => null,
      create: async ({ data }) => { classMembers.push(data); },
    },
    subjectMember: {
      createMany: async ({ data }) => { subjectMembers.push(...data); },
    },
  };

  const handle = createHandleJoinRequest({
    database: { $transaction: async (fn) => fn(tx) },
    findClassByCodeWithSchedule: async () => ({
      id: 7,
      semester: { id: 1, endDate: new Date("2027-01-31T23:59:59+07:00") },
      subject: { id: 42, semester: { id: 1, endDate: new Date("2027-01-31T23:59:59+07:00") } },
    }),
    findJoinRequestById: async () => ({ id: 3, classId: 7, userId: 15, status: "PENDING" }),
    assertTeacher: async () => null,
    clock: () => new Date("2026-12-10T00:00:00+07:00"),
  });

  const result = await handle({ id: 1, role: "TEACHER" }, "CLS001", 3, "APPROVED");
  assert.equal(result.message, "Request has been approved");
  assert.equal(reqStatus, "APPROVED");
  assert.deepEqual(classMembers, [{ userId: 15, classId: 7 }]);
  assert.deepEqual(subjectMembers, [{ subjectId: 42, userId: 15 }]);

  const handleEnded = createHandleJoinRequest({
    database: { $transaction: async (fn) => fn(tx) },
    findClassByCodeWithSchedule: async () => ({
      id: 7,
      semester: { id: 1, endDate: new Date("2026-11-30T23:59:59+07:00") },
      subject: { id: 42, semester: { id: 1, endDate: new Date("2026-11-30T23:59:59+07:00") } },
    }),
    findJoinRequestById: async () => ({ id: 3, classId: 7, userId: 15, status: "PENDING" }),
    assertTeacher: async () => null,
    clock: () => new Date("2026-12-10T00:00:00+07:00"),
  });

  await assert.rejects(
    () => handleEnded({ id: 1, role: "TEACHER" }, "CLS001", 3, "APPROVED"),
    /already ended/,
  );
});

test("updateSubject blocks schedule changes that invalidate SCHEDULED sessions and deleteSubject blocks scheduled/active sessions", async () => {
  const semester = {
    startDate: new Date("2026-12-01T00:00:00+07:00"),
    endDate: new Date("2027-03-31T23:59:59+07:00"),
    totalWeeks: 16,
    weekRanges: [{ startWeek: 1, endWeek: 16 }],
  };
  const currentSubject = {
    id: 20,
    classId: 10,
    classCode: "A01",
    startDate: new Date("2026-12-01T00:00:00+07:00"),
    startTime: new Date("2026-12-01T09:00:00+07:00"),
    endTime: new Date("2026-12-01T11:00:00+07:00"),
    weekRanges: [{ startWeek: 1, endWeek: 4 }],
    semester,
    members: [],
  };

  let scheduledSessions = [
    {
      id: 100,
      status: "SCHEDULED",
      startsAt: new Date("2026-12-22T09:00:00+07:00"), // Week 4
      expiresAt: new Date("2026-12-22T09:20:00+07:00"),
      config: { durationMinutes: 15, allowLate: true, lateAfterMinutes: 5 },
    },
  ];
  let updatedCount = 0;

  const tx = {
    $queryRaw: async () => [],
    subject: {
      findUnique: async () => currentSubject,
      update: async ({ data }) => {
        updatedCount += 1;
        return { ...currentSubject, ...data };
      },
      delete: async () => currentSubject,
    },
    attendanceSession: {
      findMany: async () => scheduledSessions,
      count: async () => scheduledSessions.length,
    },
  };
  const database = { $transaction: async (fn) => fn(tx) };
  const updateSubject = createSubjectUpdater({ database });
  const deleteSubject = createSubjectDeleter({ database });

  // Narrowing weekRanges to 1-3 drops week 4 where a SCHEDULED session exists -> blocked
  await assert.rejects(
    () => updateSubject(20, { weekRanges: [{ startWeek: 1, endWeek: 3 }] }),
    /phiên điểm danh đã lên lịch nằm ngoài khung giờ học mới/,
  );
  // Shifting time to 13:00-15:00 invalidates 09:00 SCHEDULED session -> blocked
  await assert.rejects(
    () => updateSubject(20, {
      startTime: new Date("2026-12-01T13:00:00+07:00"),
      endTime: new Date("2026-12-01T15:00:00+07:00"),
    }),
    /phiên điểm danh đã lên lịch nằm ngoài khung giờ học mới/,
  );
  // Shortening endTime to 09:15 cuts off expiresAt 09:20 -> blocked
  await assert.rejects(
    () => updateSubject(20, { endTime: new Date("2026-12-01T09:15:00+07:00") }),
    /phiên điểm danh đã lên lịch nằm ngoài khung giờ học mới/,
  );
  // Expanding weekRanges to 1-5 still contains week 4 -> allowed
  await updateSubject(20, { weekRanges: [{ startWeek: 1, endWeek: 5 }] });
  assert.equal(updatedCount, 1);

  // Deleting subject while SCHEDULED session exists -> blocked
  await assert.rejects(
    () => deleteSubject(20),
    /Không thể xóa môn học đang có phiên điểm danh/,
  );

  // Deleting subject with no SCHEDULED/ACTIVE sessions -> allowed
  scheduledSessions = [];
  const deleted = await deleteSubject(20);
  assert.equal(deleted.id, 20);
});

test("schedule.controller addSubjectToSemester rejects invalid semesterId before calling service", async () => {
  for (const badId of ["abc", "0", "-3", "1.5"]) {
    let statusCode = null;
    let body = null;
    const req = { params: { semesterId: badId }, body: {} };
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { body = payload; return this; },
    };
    await addSubjectController(req, res);
    assert.equal(statusCode, 400);
    assert.deepEqual(body, { message: "Invalid semester ID" });
  }
});
