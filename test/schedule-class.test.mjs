import { test } from "node:test";
import assert from "node:assert/strict";
import { createSubjectCreator } from "../src/modules/schedule/schedule.repository.js";
import { ensureScheduleClass, addScheduleClassMembers } from "../src/modules/schedule/schedule-class.js";

const semester = { id: 2, startDate: new Date("2026-12-01T00:00:00+07:00"),
  endDate: new Date("2027-03-31T00:00:00+07:00"), totalWeeks: 16, weekRanges: [{ startWeek: 1, endWeek: 16 }] };
const data = { title: "Toán", subjectCode: "MA101", classCode: "A01", location: "A1", session: "MORNING",
  startDate: semester.startDate, startTime: new Date("2026-12-01T09:00:00+07:00"),
  endTime: new Date("2026-12-01T10:00:00+07:00"), teacherId: 1, studentIds: [3, 4, 3] };

const fixture = () => {
  let state = { classes: [], members: [], subjects: [] };
  let failSubject = false;
  const tx = {
    $queryRaw: async () => [],
    semester: { findUnique: async () => semester },
    class: {
      findUnique: async ({ where }) => {
        const classroom = state.classes.find(row => where.id ? row.id === where.id : row.code === where.code);
        if (!classroom) return null;
        return { ...classroom, subject: state.subjects.find(row => row.classId === classroom.id) || null };
      },
      create: async ({ data }) => {
        const row = { id: state.classes.length + 10, ...data };
        state.classes.push(row);
        return row;
      },
    },
    classMember: {
      createMany: async ({ data }) => {
        for (const row of data) {
          if (!state.members.some(existing => existing.classId === row.classId && existing.userId === row.userId)) {
            state.members.push({ ...row, status: "ACTIVE", leftAt: null });
          }
        }
      },
      updateMany: async ({ where, data }) => {
        state.members.filter(row => row.classId === where.classId && where.userId.in.includes(row.userId)).forEach(row => Object.assign(row, data));
      },
    },
    subject: {
      findMany: async () => [],
      create: async ({ data }) => {
        if (failSubject) throw new Error("subject write failed");
        const row = { id: state.subjects.length + 20, ...data };
        state.subjects.push(row);
        return row;
      },
    },
  };
  const database = { $transaction: async work => {
    const before = structuredClone(state);
    try { return await work(tx); } catch (error) { state = before; throw error; }
  } };
  return { tx, create: createSubjectCreator({ database }), get state() { return state; }, set failSubject(value) { failSubject = value; } };
};

test("manual schedule creation links a class and enrolls its teacher/students atomically", async () => {
  const f = fixture();
  const subject = await f.create(2, data);
  assert.equal(subject.classId, f.state.classes[0].id);
  assert.equal(subject.classCode, f.state.classes[0].code);
  assert.equal(f.state.classes[0].semesterId, 2);
  assert.deepEqual(f.state.members.map(row => row.userId).sort(), [1, 3, 4]);
  assert.deepEqual(subject.members.create.map(row => row.userId).sort(), [1, 3, 4]);
});

test("a failed subject insert rolls back the new class and its roster", async () => {
  const f = fixture();
  f.failSubject = true;
  await assert.rejects(f.create(2, data), /subject write failed/);
  assert.deepEqual(f.state, { classes: [], members: [], subjects: [] });
});

test("a free existing class is linked but a class belonging to another schedule/semester is rejected", async () => {
  const f = fixture();
  f.state.classes.push({ id: 10, code: "A01", semesterId: 2 });
  assert.equal((await f.create(2, data)).classId, 10);
  assert.equal(f.state.classes.length, 1);
  await assert.rejects(f.create(2, data), /đã có lịch học/);
  await assert.rejects(ensureScheduleClass(f.tx, 99, data), /semester/);
  assert.equal(f.state.subjects.length, 1);
});

test("reimport reuses the associated class, deduplicates members and reactivates returning members", async () => {
  const f = fixture();
  const subject = await f.create(2, data);
  f.state.members[0].status = "LEFT";
  f.state.members[0].leftAt = new Date();
  const classroom = await ensureScheduleClass(f.tx, 2, { ...data, classId: subject.classId }, subject.id);
  await addScheduleClassMembers(f.tx, classroom.id, [1, 3, 4, 5, 5]);
  assert.equal(f.state.classes.length, 1);
  assert.equal(f.state.members.length, 4);
  assert.ok(f.state.members.every(member => member.status === "ACTIVE" && member.leftAt === null));
});

test("an omitted code gets one generated code shared by the class and schedule", async () => {
  const f = fixture();
  const subject = await f.create(2, { ...data, classCode: "" });
  assert.match(subject.classCode, /^\d{6}$/);
  assert.equal(subject.classCode, f.state.classes[0].code);
});
