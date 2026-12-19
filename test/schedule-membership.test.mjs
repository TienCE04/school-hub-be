import { test } from "node:test";
import assert from "node:assert/strict";
import { createSubjectUpdater } from "../src/modules/schedule/schedule.repository.js";

const fixture = ({ classId = 10 } = {}) => {
  const roles = new Map([[1, "TEACHER"], [3, "STUDENT"], [4, "STUDENT"], [5, "STUDENT"]]);
  let state = {
    subject: { id: 20, classId, classCode: "A01", location: "A1", weekRanges: null },
    subjectMembers: [{ subjectId: 20, userId: 1 }, { subjectId: 20, userId: 3 }],
    classMembers: [
      { classId: 10, userId: 1, status: "ACTIVE", leftAt: null },
      { classId: 10, userId: 3, status: "ACTIVE", leftAt: null },
      { classId: 10, userId: 5, status: "LEFT", leftAt: new Date("2026-12-01") },
    ],
  };
  let failClassWrite = false;
  const tx = {
    $queryRaw: async () => [],
    subject: {
      findUnique: async ({ where }) => where.id === state.subject.id ? {
        ...state.subject,
        members: state.subjectMembers.filter(m => roles.get(m.userId) === "TEACHER"),
      } : null,
      update: async ({ data }) => {
        Object.assign(state.subject, data);
        return { ...state.subject };
      },
    },
    subjectMember: {
      deleteMany: async ({ where }) => {
        state.subjectMembers = state.subjectMembers.filter(m => m.subjectId !== where.subjectId
          || roles.get(m.userId) !== where.user.role);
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

test("enrollment uses the class linked by the same update", async () => {
  const f = fixture();
  const originalMembers = structuredClone(f.state.classMembers);
  await f.update(20, { classId: 11, studentIds: [3, 4] });
  assert.deepEqual(f.state.classMembers.filter(m => m.classId === 10), originalMembers);
  assert.deepEqual(f.state.classMembers.filter(m => m.classId === 11).map(m => m.userId).sort(), [3, 4]);
});

test("explicitly unlinking a class while assigning students does not enroll them in the old class", async () => {
  const f = fixture();
  const before = structuredClone(f.state.classMembers);
  await f.update(20, { classId: null, studentIds: [3, 4] });
  assert.equal(f.state.subject.classId, null);
  assert.deepEqual(f.state.classMembers, before);
});

test("updating other timetable fields or removing students does not remove class members", async () => {
  const f = fixture();
  const before = structuredClone(f.state.classMembers);
  await f.update(20, { location: "B2" });
  assert.equal(f.state.subject.location, "B2");
  assert.deepEqual(f.state.subjectMembers.map(m => m.userId).sort(), [1, 3]);
  await f.update(20, { studentIds: [] });
  assert.deepEqual(f.state.subjectMembers.map(m => m.userId), [1]);
  assert.deepEqual(f.state.classMembers, before);
});

test("a failed class enrollment rolls back the timetable and both membership lists", async () => {
  const f = fixture();
  const before = structuredClone(f.state);
  f.failClassWrite = true;
  await assert.rejects(f.update(20, { location: "B2", studentIds: [3, 4] }), /class roster write failed/);
  assert.deepEqual(f.state, before);
});
