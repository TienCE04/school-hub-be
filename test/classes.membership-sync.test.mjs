import { test } from "node:test";
import assert from "node:assert/strict";
import classesRouter from "../src/modules/classes/classes.route.js";
import { createUpdateClass } from "../src/modules/classes/classes.service.js";
import {
  createSubjectUpdater,
  createSubjectDeleter,
} from "../src/modules/schedule/schedule.repository.js";
import { addSubjectToSemester as addSubjectController } from "../src/modules/schedule/schedule.controller.js";
import { pubClient, subClient } from "../src/realtime/redis.js";
pubClient.disconnect();
subClient.disconnect();

test("classes router removes class creation, join-request, and class member management endpoints", () => {
  const routes = classesRouter.stack
    .filter((layer) => layer.route)
    .flatMap((layer) =>
      Object.keys(layer.route.methods).map((method) => `${method.toUpperCase()} ${layer.route.path}`),
    );

  for (const removed of [
    "POST /",
    "POST /join",
    "GET /:classCode/join-requests",
    "POST /:classCode/join-requests/:requestId/handle",
    "POST /:id/members/manage",
    "GET /:id/members/manage",
    "GET /:id/members/candidates",
  ]) {
    assert.ok(!routes.includes(removed), `Expected route to be removed: ${removed}`);
  }

  for (const kept of [
    "GET /admin/all",
    "PUT /:id",
    "DELETE /:id",
    "GET /",
    "GET /:classCode/members/page",
  ]) {
    assert.ok(routes.includes(kept), `Expected route to remain: ${kept}`);
  }
});

test("updateClass rejects teacher/student membership edits and syncs class code changes 2-way with Subject", async () => {
  const classRow = {
    id: 10,
    name: "Lớp cũ",
    description: "Mô tả cũ",
    code: "CLS100",
    semesterId: 2,
    subject: { id: 20, semesterId: 2 },
  };
  let syncedSubjectCode = "CLS100";

  const tx = {
    class: {
      update: async ({ data }) => {
        Object.assign(classRow, data);
        return { ...classRow };
      },
    },
    subject: {
      updateMany: async ({ data }) => {
        syncedSubjectCode = data.classCode;
        return { count: 1 };
      },
    },
  };
  const database = {
    class: {
      findFirst: async () => null,
    },
    semester: {
      findUnique: async ({ where }) => ({ id: where.id }),
    },
    $transaction: async (fn) => fn(tx),
  };

  const updateClass = createUpdateClass({
    database,
    findClassForAdmin: async () => ({ ...classRow }),
    assertTeacher: async () => null,
  });

  // Membership changes via PUT /classes/:id are rejected for both admin and teacher
  for (const payload of [
    { name: "Lớp mới", teacherId: 5 },
    { name: "Lớp mới", studentIds: [10] },
    { name: "Lớp mới", addUserIds: [10] },
    { name: "Lớp mới", removeUserIds: [10] },
  ]) {
    await assert.rejects(
      () => updateClass(10, payload, { id: 1, role: "ADMIN" }),
      /Chỉ được cập nhật giảng viên hoặc sinh viên tại phần quản lý lịch học/,
    );
  }

  // Teacher can update name & description while passing unchanged code/semesterId
  const teacherUpdated = await updateClass(
    10,
    { name: "Lớp mới", description: "Mô tả mới", code: "CLS100", semesterId: 2 },
    { id: 3, role: "TEACHER" },
  );
  assert.equal(teacherUpdated.name, "Lớp mới");
  assert.equal(teacherUpdated.description, "Mô tả mới");

  // Teacher cannot change class code
  await assert.rejects(
    () => updateClass(10, { code: "CLS200" }, { id: 3, role: "TEACHER" }),
    /Only admin can change a class code/,
  );

  // Admin changing code syncs Subject.classCode 2-way
  const adminUpdated = await updateClass(
    10,
    { code: "CLS200" },
    { id: 1, role: "ADMIN" },
  );
  assert.equal(adminUpdated.code, "CLS200");
  assert.equal(syncedSubjectCode, "CLS200");
});

test("updateSubject blocks schedule changes that invalidate SCHEDULED sessions and deleteSubject syncs deletion with linked Class", async () => {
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
  let historicalSessions = 0;
  let updatedCount = 0;
  let deletedClassIds = [];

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
    class: {
      delete: async ({ where }) => {
        deletedClassIds.push(where.id);
        return { id: where.id };
      },
    },
    post: {
      findMany: async () => [],
    },
    attendanceSession: {
      findMany: async () => scheduledSessions,
      count: async ({ where }) => {
        if (where?.status) return scheduledSessions.length;
        return scheduledSessions.length + historicalSessions;
      },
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

  // Deleting subject while linked class has historical attendance sessions -> blocked
  scheduledSessions = [];
  historicalSessions = 1;
  await assert.rejects(
    () => deleteSubject(20),
    /lớp học gắn kèm đã có dữ liệu điểm danh/,
  );

  // Deleting subject with no attendance sessions -> deletes both Subject and linked Class
  historicalSessions = 0;
  const deleted = await deleteSubject(20);
  assert.equal(deleted.id, 20);
  assert.deepEqual(deletedClassIds, [10]);
});

test("updateSubject allows DRAFT session with expected start time inside revised lesson window", async () => {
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
  const draftSessions = [
    {
      id: 101,
      status: "DRAFT",
      startsAt: new Date("2026-12-01T09:30:00+07:00"), // Expected start inside 09:00-11:00
      expiresAt: semester.endDate,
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
    },
    attendanceSession: {
      findMany: async () => draftSessions,
    },
  };
  const updateSubject = createSubjectUpdater({ database: { $transaction: async (fn) => fn(tx) } });

  // Shifting to 09:15-10:30 still covers 09:30..09:50 -> allowed
  await updateSubject(20, {
    startTime: new Date("2026-12-01T09:15:00+07:00"),
    endTime: new Date("2026-12-01T10:30:00+07:00"),
  });
  assert.equal(updatedCount, 1);

  // Shortening endTime to 09:45 cuts off 09:30+20m (09:50) -> blocked
  await assert.rejects(
    () => updateSubject(20, { endTime: new Date("2026-12-01T09:45:00+07:00") }),
    /vượt quá khung giờ học mới/,
  );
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
