import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStudentScheduleImporter } from '../src/modules/schedule/schedule.service.js';
import { getSubjectLessonWindows } from '../src/modules/attendance/sessions/attendance.session-timing.js';

const semester = {
  id: 1, semesterName: '2026.1', startDate: new Date('2026-10-31T00:00:00+07:00'),
  endDate: new Date('2027-02-08T23:59:59+07:00'), totalWeeks: 14,
  weekRanges: [{ startWeek: 1, endWeek: 14 }],
};
const users = [
  { id: 7, email: 'teacher@example.test', role: 'TEACHER' },
  { id: 11, studentCode: '00123456', role: 'STUDENT' },
  { id: 12, studentCode: '00987654', role: 'STUDENT' },
];
const row = {
  studentCode: '00123456', subjectCode: 'IT101', title: 'Lập trình', classCode: '123456',
  location: 'A101', session: 'MORNING', startDate: '2026-11-01', startTime: '01:00', endTime: '03:00',
  teacherEmail: 'teacher@example.test',
};
const legacySubject = {
  id: 21, semesterId: 1, classId: 31, subjectCode: row.subjectCode, classCode: row.classCode,
  title: row.title, location: row.location, session: row.session, weekRanges: null,
  startDate: new Date('2026-11-01T10:00:00Z'), startTime: new Date('2026-11-01T18:00:00Z'),
  endTime: new Date('2026-11-01T20:00:00Z'),
};

function fixture(existing = false) {
  let state = {
    subjects: existing ? [structuredClone(legacySubject)] : [],
    classes: existing ? [{ id: 31, code: row.classCode, semesterId: 1 }] : [],
    subjectMembers: existing ? [{ subjectId: 21, userId: 7 }, { subjectId: 21, userId: 11 }] : [],
    classMembers: existing ? [{ classId: 31, userId: 11, status: 'LEFT', leftAt: new Date() }] : [],
  };
  const tx = {
    $queryRaw: async () => [],
    semester: { findUnique: async ({ where }) => where.id === semester.id ? semester : null },
    subject: {
      findFirst: async ({ where }) => {
        const subject = state.subjects.find(s => s.semesterId === where.semesterId && s.classCode === where.classCode);
        if (!subject) return null;
        return { ...subject, members: state.subjectMembers.filter(m => m.subjectId === subject.id && users.some(u => u.id === m.userId && u.role === 'TEACHER')) };
      },
      findMany: async ({ where }) => {
        const userFilter = where?.members?.some?.userId;
        const matchesUser = (userId) => Array.isArray(userFilter?.in)
          ? userFilter.in.includes(userId)
          : userId === userFilter;
        return state.subjects.filter(s => s.id !== where?.id?.not
          && state.subjectMembers.some(m => m.subjectId === s.id && matchesUser(m.userId)))
          .map(s => ({ ...s, semester }));
      },
      create: async ({ data }) => {
        const saved = { id: state.subjects.length + 21, weekRanges: null, ...data };
        state.subjects.push(saved);
        return saved;
      },
      update: async ({ where, data }) => {
        const saved = state.subjects.find(s => s.id === where.id);
        Object.assign(saved, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)));
        return saved;
      },
    },
    class: {
      findUnique: async ({ where }) => {
        const classroom = state.classes.find(c => where.id ? c.id === where.id : c.code === where.code);
        return classroom ? { ...classroom, subject: state.subjects.find(s => s.classId === classroom.id) || null } : null;
      },
      create: async ({ data }) => {
        const classroom = { id: state.classes.length + 31, ...data };
        state.classes.push(classroom);
        return classroom;
      },
    },
    subjectMember: {
      createMany: async ({ data }) => {
        for (const m of data) if (!state.subjectMembers.some(s => s.subjectId === m.subjectId && s.userId === m.userId)) state.subjectMembers.push(m);
      },
      findMany: async ({ where }) => state.subjectMembers.filter(m => m.subjectId === where.subjectId),
    },
    classMember: {
      createMany: async ({ data }) => {
        for (const m of data) if (!state.classMembers.some(c => c.classId === m.classId && c.userId === m.userId)) state.classMembers.push({ ...m, status: 'ACTIVE', leftAt: null });
      },
      updateMany: async ({ where, data }) => {
        state.classMembers.filter(m => m.classId === where.classId && where.userId.in.includes(m.userId)).forEach(m => Object.assign(m, data));
      },
    },
  };
  const database = {
    user: { findMany: async ({ where }) => users.filter(u => u.role === where.role
      && (where.studentCode ? where.studentCode.in.includes(u.studentCode) : where.email.in.includes(u.email.toLowerCase()))) },
    $transaction: async work => {
      const before = structuredClone(state);
      try { return await work(tx); } catch (error) { state = before; throw error; }
    },
  };
  return {
    importRows: createStudentScheduleImporter({ database, findSemester: async id => id === semester.id ? semester : null }),
    get state() { return state; },
  };
}

test('CSV creates one linked timetable/class for multiple students and deduplicates memberships', async () => {
  const f = fixture();
  const result = await f.importRows(1, [row, { ...row, studentCode: '00987654' }, row]);
  assert.equal(result.importedSubjects, 1);
  assert.equal(result.importedRows, 3);
  assert.equal(f.state.subjects.length, 1);
  assert.equal(f.state.classes.length, 1);
  assert.equal(f.state.subjects[0].classId, f.state.classes[0].id);
  assert.deepEqual(f.state.subjectMembers.map(m => m.userId).sort((a, b) => a - b), [7, 11, 12]);
  assert.equal(f.state.classMembers.length, 3);
});

test('CSV reimport recognizes legacy date/time anchors, preserves timestamps and lesson windows, and adds students', async () => {
  const f = fixture(true);
  const before = structuredClone(f.state.subjects[0]);
  const windows = getSubjectLessonWindows({ ...before, semester });
  await f.importRows(1, [row, { ...row, studentCode: '00987654', startTime: '01:00:00', endTime: '03:00:00' }]);
  assert.equal(f.state.subjects.length, 1);
  assert.equal(f.state.classes.length, 1);
  for (const field of ['startDate', 'startTime', 'endTime']) assert.equal(f.state.subjects[0][field].getTime(), before[field].getTime());
  assert.deepEqual(getSubjectLessonWindows({ ...f.state.subjects[0], semester }), windows);
  assert.equal(f.state.subjectMembers.length, 3);
  assert.ok(f.state.classMembers.every(m => m.status === 'ACTIVE' && m.leftAt === null));
  await f.importRows(1, [row]);
  assert.equal(f.state.subjectMembers.length, 3, 'students omitted on a reimport remain enrolled');
});

test('CSV cannot repurpose an existing class to a different date, time or subject', async () => {
  for (const changes of [{ startDate: '2026-11-02' }, { startTime: '02:00' }, { subjectCode: 'OTHER' }]) {
    const f = fixture(true);
    const before = structuredClone(f.state);
    await assert.rejects(f.importRows(1, [{ ...row, ...changes }]), /đã có lịch khác/);
    assert.deepEqual(f.state, before);
  }
});

test('CSV checks known users and teacher conflicts before writing a timetable', async () => {
  const f = fixture(true);
  const before = structuredClone(f.state);
  await assert.rejects(f.importRows(1, [{ ...row, studentCode: 'UNKNOWN' }]), /không tìm thấy sinh viên/);
  await assert.rejects(f.importRows(1, [{ ...row, teacherEmail: 'unknown@example.test' }]), /không tìm thấy giảng viên/);
  await assert.rejects(f.importRows(1, [{ ...row, classCode: 'NEW', startTime: '01:30', endTime: '02:30' }]), /trùng lịch/);
  assert.deepEqual(f.state, before);
});

test('a conflicting second CSV slot rolls back the first class, timetable and roster', async () => {
  const f = fixture();
  const before = structuredClone(f.state);
  await assert.rejects(f.importRows(1, [{ ...row, teacherEmail: '' }, { ...row, teacherEmail: '', startDate: '2026-11-02' }]), /đã có lịch khác/);
  assert.deepEqual(f.state, before);
});
