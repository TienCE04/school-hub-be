import { test } from "node:test";
import assert from "node:assert/strict";
import { createSubjectUpdater } from "../src/modules/schedule/schedule.repository.js";

const fixture = ({ classId = 10 } = {}) => {
  const roles = new Map([[1, "TEACHER"], [2, "TEACHER"], [6, "TEACHER"], [3, "STUDENT"], [4, "STUDENT"], [5, "STUDENT"]]);
  let state = {
    subject: { id: 20, classId, classCode: "A01", location: "A1", weekRanges: null },
    subjectMembers: [{ subjectId: 20, userId: 1 }, { subjectId: 20, userId: 3 }],
    classMembers: [
      { classId: 10, userId: 1, status: "ACTIVE", leftAt: null },
      { classId: 10, userId: 3, status: "ACTIVE", leftAt: null },
      { classId: 10, userId: 5, status: "LEFT", leftAt: new Date("2026-12-01") },
    ],
    activeParticipants: [
      { sessionId: 100, classId: 10, studentId: 3, status: "ACTIVE" },
    ],
    pendingLeaves: [
      { id: 50, classId: 10, studentId: 3, status: "PENDING" },
    ],
    blockingSessions: 0,
    occupiedClassIds: new Set(),
  };
  let failClassWrite = false;
  const tx = {
    $queryRaw: async () => [],
    subject: {
      findUnique: async ({ where }) => where.id === state.subject.id ? {
        ...state.subject,
        members: state.subjectMembers.map(m => ({
          ...m,
          user: { id: m.userId, role: roles.get(m.userId) },
        })),
      } : null,
      findFirst: async ({ where }) => state.occupiedClassIds.has(where.classId) ? { id: 999 } : null,
      findMany: async () => [],
      update: async ({ data }) => {
        Object.assign(state.subject, data);
        return { ...state.subject };
      },
    },
    subjectMember: {
      findMany: async ({ where }) => state.subjectMembers.filter(m =>
        m.subjectId === where.subjectId &&
        (!where.user?.role || roles.get(m.userId) === where.user.role)
      ),
      deleteMany: async ({ where }) => {
        state.subjectMembers = state.subjectMembers.filter(m => {
          if (m.subjectId !== where.subjectId) return true;
          if (where.userId !== undefined) return m.userId !== where.userId;
          if (where.user?.role) return roles.get(m.userId) !== where.user.role;
          return false;
        });
      },
      createMany: async ({ data }) => {
        for (const member of data) {
          if (!state.subjectMembers.some(m => m.subjectId === member.subjectId && m.userId === member.userId)) {
            state.subjectMembers.push({ ...member });
          }
        }
      },
    },
    classMember: {
      deleteMany: async ({ where }) => {
        state.classMembers = state.classMembers.filter(m => {
          if (m.classId !== where.classId) return true;
          if (typeof where.userId === "number") return m.userId !== where.userId;
          if (where.userId?.in) return !where.userId.in.includes(m.userId);
          return false;
        });
      },
      createMany: async ({ data }) => {
        for (const member of data) {
          if (!state.classMembers.some(m => m.classId === member.classId && m.userId === member.userId)) {
            state.classMembers.push({ ...member, status: "ACTIVE", leftAt: null });
          }
        }
      },
      updateMany: async ({ where, data }) => {
        if (failClassWrite) throw new Error("class roster write failed");
        for (const member of state.classMembers) {
          if (member.classId === where.classId && where.userId.in.includes(member.userId)
              && member.status !== where.status.not) Object.assign(member, data);
        }
      },
    },
    attendanceSession: {
      count: async () => state.blockingSessions,
    },
    attendanceSessionParticipant: {
      updateMany: async ({ where, data }) => {
        for (const p of state.activeParticipants) {
          if (p.classId === where.session.classId && where.studentId.in.includes(p.studentId) && p.status === where.status) {
            Object.assign(p, data);
          }
        }
      },
    },
    leaveRequest: {
      deleteMany: async ({ where }) => {
        state.pendingLeaves = state.pendingLeaves.filter(
          l => !(l.classId === where.classId && where.studentId.in.includes(l.studentId) && l.status === where.status),
        );
      },
    },
  };
  const database = { $transaction: async work => {
    const before = structuredClone(state);
    try { return await work(tx); } catch (error) { state = before; throw error; }
  } };
  return {
    update: createSubjectUpdater({ database }),
    get state() { return state; },
    set failClassWrite(value) { failClassWrite = value; },
  };
};

test("adding a student to an existing timetable also enrolls them in its linked class without duplicates", async () => {
  const f = fixture();
  await f.update(20, { studentIds: [3, 4, 3] });
  await f.update(20, { studentIds: [3, 4] });
  assert.deepEqual(f.state.subjectMembers.map(m => m.userId).sort(), [1, 3, 4]);
  assert.deepEqual(f.state.classMembers.map(m => m.userId).sort(), [1, 3, 4, 5]);
  assert.equal(f.state.classMembers.find(m => m.userId === 5).status, "LEFT");
});

test("a student returning through the timetable becomes an active class member again", async () => {
  const f = fixture();
  await f.update(20, { studentIds: [3, 5] });
  const member = f.state.classMembers.find(m => m.userId === 5);
  assert.equal(member.status, "ACTIVE");
  assert.equal(member.leftAt, null);
  assert.equal(f.state.classMembers.filter(m => m.userId === 5).length, 1);
});

test("a timetable without a linked class accepts students without changing class memberships", async () => {
  const f = fixture({ classId: null });
  const before = structuredClone(f.state.classMembers);
  await f.update(20, { studentIds: [3, 4] });
  assert.equal(f.state.subject.classId, null);
  assert.deepEqual(f.state.subjectMembers.map(m => m.userId).sort(), [1, 3, 4]);
  assert.deepEqual(f.state.classMembers, before);
});

test("enrollment uses the class linked by the same update and syncs all subject members", async () => {
  const f = fixture();
  const originalMembers = structuredClone(f.state.classMembers);
  await f.update(20, { classId: 11, studentIds: [3, 4] });
  assert.deepEqual(f.state.classMembers.filter(m => m.classId === 10), originalMembers);
  assert.deepEqual(f.state.classMembers.filter(m => m.classId === 11).map(m => m.userId).sort(), [1, 3, 4]);
});

test("changing classId to an already linked class is rejected", async () => {
  const f = fixture();
  f.state.occupiedClassIds.add(12);
  await assert.rejects(f.update(20, { classId: 12 }), /đã được gắn với một lịch học khác/);
});

test("explicitly unlinking a class while assigning students does not enroll them in the old class", async () => {
  const f = fixture();
  const before = structuredClone(f.state.classMembers);
  await f.update(20, { classId: null, studentIds: [3, 4] });
  assert.equal(f.state.subject.classId, null);
  assert.deepEqual(f.state.classMembers, before);
});

test("updating non-member fields keeps class members, while removing students syncs removal and cleans active attendance/leave", async () => {
  const f = fixture();
  const before = structuredClone(f.state.classMembers);
  await f.update(20, { location: "B2" });
  assert.equal(f.state.subject.location, "B2");
  assert.deepEqual(f.state.subjectMembers.map(m => m.userId).sort(), [1, 3]);
  assert.deepEqual(f.state.classMembers, before);

  await f.update(20, { studentIds: [] });
  assert.deepEqual(f.state.subjectMembers.map(m => m.userId), [1]);
  // Student 3 removed from ClassMember too; historical LEFT student 5 untouched
  assert.deepEqual(f.state.classMembers.map(m => m.userId).sort(), [1, 5]);
  assert.equal(f.state.activeParticipants[0].status, "REMOVED");
  assert.equal(f.state.pendingLeaves.length, 0);
});

test("changing primary teacher via updateSubject syncs ClassMember, preserves co-teacher, and blocks active sessions", async () => {
  const f = fixture();
  // Add co-teacher 6 (teacher 1 is primary, teacher 6 is secondary)
  f.state.subjectMembers.push({ subjectId: 20, userId: 6 });
  f.state.classMembers.push({ classId: 10, userId: 6, status: "ACTIVE", leftAt: null });

  // Blocked while old primary teacher 1 has an unfinished session
  f.state.blockingSessions = 1;
  await assert.rejects(f.update(20, { teacherId: 2 }), /phiên điểm danh chưa kết thúc/);

  // Allowed when no unfinished sessions: replaces primary 1 -> 2, keeps co-teacher 6
  f.state.blockingSessions = 0;
  await f.update(20, { teacherId: 2 });
  assert.deepEqual(f.state.subjectMembers.map(m => m.userId).sort(), [2, 3, 6]);
  assert.deepEqual(f.state.classMembers.filter(m => m.status === "ACTIVE").map(m => m.userId).sort(), [2, 3, 6]);
});

test("a failed class enrollment rolls back the timetable and both membership lists", async () => {
  const f = fixture();
  const before = structuredClone(f.state);
  f.failClassWrite = true;
  await assert.rejects(f.update(20, { location: "B2", studentIds: [3, 4] }), /class roster write failed/);
  assert.deepEqual(f.state, before);
});
