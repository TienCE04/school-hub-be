import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeSubjectWeekRanges } from "../src/modules/schedule/subject-week-ranges.js";
import {
  assertRoomScheduleAvailable,
  assertStudentSubjectCodeAvailable,
  findTeacherLessonConflict,
  normalizeRoomLocation,
} from "../src/modules/schedule/teacher-schedule-conflict.js";
import { createSemesterUpdater } from "../src/modules/schedule/schedule.service.js";

const semester = {
  startDate: new Date("2026-12-01T00:00:00+07:00"),
  endDate: new Date("2027-03-31T23:59:00+07:00"),
  totalWeeks: 16,
  weekRanges: [{ startWeek: 1, endWeek: 16 }],
};

const lesson = ({ date = "2026-12-01", start = "09:00", end = "10:00", ranges } = {}) => ({
  subjectCode: "CS101",
  classCode: "A01",
  startDate: new Date(`${date}T00:00:00+07:00`),
  startTime: new Date(`${date}T${start}:00+07:00`),
  endTime: new Date(`${date}T${end}:00+07:00`),
  ...(ranges ? { weekRanges: ranges } : {}),
  semester,
});

test("week range may be omitted and valid separated ranges are preserved", () => {
  assert.equal(normalizeSubjectWeekRanges(null, semester, new Date("2026-12-01T00:00:00+07:00")), null);
  assert.deepEqual(
    normalizeSubjectWeekRanges(
      [{ startWeek: 1, endWeek: 3 }, { startWeek: 5, endWeek: 8 }],
      semester,
      new Date("2026-12-01T00:00:00+07:00"),
    ),
    [{ startWeek: 1, endWeek: 3 }, { startWeek: 5, endWeek: 8 }],
  );
});

test("empty, overlapping, unordered, and out-of-semester week ranges are rejected", () => {
  const firstDate = new Date("2026-12-01T00:00:00+07:00");
  for (const ranges of [
    [],
    [{ startWeek: 1, endWeek: 4 }, { startWeek: 4, endWeek: 6 }],
    [{ startWeek: 5, endWeek: 7 }, { startWeek: 2, endWeek: 3 }],
    [{ startWeek: 1, endWeek: 17 }],
  ]) {
    assert.throws(() => normalizeSubjectWeekRanges(ranges, semester, firstDate));
  }
});

test("first subject date must line up with the first configured semester week", () => {
  assert.throws(() => normalizeSubjectWeekRanges(
    [{ startWeek: 2, endWeek: 4 }],
    semester,
    new Date("2026-12-01T00:00:00+07:00"),
  ), /tuần 2/i);
});

test("teacher conflict detection catches overlap but allows adjacent lessons", () => {
  const existing = lesson({ ranges: [{ startWeek: 1, endWeek: 3 }] });
  const overlapping = lesson({ start: "09:30", end: "10:30", ranges: [{ startWeek: 1, endWeek: 3 }] });
  const adjacent = lesson({ start: "10:00", end: "11:00", ranges: [{ startWeek: 1, endWeek: 3 }] });

  assert.equal(findTeacherLessonConflict(overlapping, [existing])?.subject, existing);
  assert.equal(findTeacherLessonConflict(adjacent, [existing]), null);
});

test("same weekly time in disjoint semester weeks is not a teacher conflict", () => {
  const weekOne = lesson({ date: "2026-12-01", ranges: [{ startWeek: 1, endWeek: 1 }] });
  const weekTwo = lesson({ date: "2026-12-08", ranges: [{ startWeek: 2, endWeek: 2 }] });
  assert.equal(findTeacherLessonConflict(weekTwo, [weekOne]), null);
});

test("room conflict detection catches overlapping classes in the same room and ignores placeholders", async () => {
  assert.equal(normalizeRoomLocation("  D3-201  "), "D3-201");
  assert.equal(normalizeRoomLocation("Chưa có phòng"), null);
  assert.equal(normalizeRoomLocation("Online"), null);
  assert.equal(normalizeRoomLocation(""), null);

  const booked = {
    id: 1,
    subjectCode: "IT3010",
    classCode: "150001",
    location: "D3-201",
    startDate: new Date("2026-12-01T00:00:00+07:00"),
    startTime: new Date("2026-12-01T09:00:00+07:00"),
    endTime: new Date("2026-12-01T11:00:00+07:00"),
    weekRanges: [{ startWeek: 1, endWeek: 4 }],
    semester,
  };
  const tx = {
    $queryRaw: async () => [],
    subject: {
      findMany: async ({ where }) => [booked].filter((s) => s.id !== where?.id?.not),
    },
  };

  await assert.rejects(
    assertRoomScheduleAvailable(tx, {
      ...booked,
      id: 2,
      subjectCode: "IT3020",
      classCode: "150002",
      location: " d3-201 ",
      startTime: new Date("2026-12-01T10:00:00+07:00"),
      endTime: new Date("2026-12-01T12:00:00+07:00"),
    }),
    /Phòng học d3-201.*trùng lịch/i,
  );

  // Adjacent slot in same room is allowed
  await assertRoomScheduleAvailable(tx, {
    ...booked,
    id: 2,
    location: "D3-201",
    startTime: new Date("2026-12-01T11:00:00+07:00"),
    endTime: new Date("2026-12-01T13:00:00+07:00"),
  });

  // Unassigned placeholder room is ignored
  await assertRoomScheduleAvailable(tx, {
    ...booked,
    id: 2,
    location: "Chưa có phòng",
  });
});

test("student cannot enroll in two classes with the same subjectCode in the same semester", async () => {
  const existing = {
    id: 10,
    semesterId: 1,
    subjectCode: "IT3010",
    classCode: "150001",
    members: [{ userId: 42 }],
  };
  const tx = {
    $queryRaw: async () => [],
    subject: {
      findMany: async ({ where }) => {
        const userFilter = where?.members?.some?.userId;
        const matchesUser = (uid) => (Array.isArray(userFilter?.in) ? userFilter.in.includes(uid) : uid === userFilter);
        return [existing].filter(
          (s) =>
            s.id !== where?.id?.not
            && s.semesterId === where?.semesterId
            && s.members.some((m) => matchesUser(m.userId)),
        );
      },
    },
  };

  await assert.rejects(
    assertStudentSubjectCodeAvailable(tx, [42], { semesterId: 1, subjectCode: "it3010" }),
    /đã đăng ký môn IT3010 ở lớp khác \(150001\)/,
  );

  // Different subjectCode in same semester is allowed
  await assertStudentSubjectCodeAvailable(tx, [42], { semesterId: 1, subjectCode: "IT3020" });
  // Same subjectCode in different semester is allowed
  await assertStudentSubjectCodeAvailable(tx, [42], { semesterId: 2, subjectCode: "IT3010" });
  // Different student in same subjectCode & semester is allowed
  await assertStudentSubjectCodeAvailable(tx, [99], { semesterId: 1, subjectCode: "IT3010" });
});

test("updateSemester locks schedule, re-checks teacher/student/room conflicts, and rolls back on overlap", async () => {
  let locked = false;
  let state = {
    semester: {
      id: 1,
      semesterName: "2026.1",
      startDate: new Date("2026-12-01T00:00:00+07:00"),
      endDate: new Date("2027-03-31T23:59:59+07:00"),
      totalWeeks: 16,
      weekRanges: [{ startWeek: 1, endWeek: 1 }],
    },
    subjects: [
      {
        id: 101,
        semesterId: 1,
        subjectCode: "IT101",
        classCode: "A01",
        location: "C1-101",
        startDate: new Date("2026-12-01T00:00:00+07:00"),
        startTime: new Date("2026-12-01T09:00:00+07:00"),
        endTime: new Date("2026-12-01T11:00:00+07:00"),
        weekRanges: null, // inherits semester weekRanges ([1..1])
        members: [
          { userId: 1, user: { id: 1, role: "TEACHER" } },
          { userId: 10, user: { id: 10, role: "STUDENT" } },
        ],
      },
      {
        id: 102,
        semesterId: 1,
        subjectCode: "IT102",
        classCode: "A02",
        location: "C1-102",
        startDate: new Date("2026-12-08T00:00:00+07:00"),
        startTime: new Date("2026-12-08T09:00:00+07:00"),
        endTime: new Date("2026-12-08T11:00:00+07:00"),
        weekRanges: [{ startWeek: 2, endWeek: 2 }],
        members: [
          { userId: 1, user: { id: 1, role: "TEACHER" } },
          { userId: 11, user: { id: 11, role: "STUDENT" } },
        ],
      },
    ],
  };

  const tx = {
    $queryRaw: async () => {
      locked = true;
      return [];
    },
    semester: {
      findUnique: async ({ where }) =>
        where.id === state.semester.id
          ? { ...state.semester, subjects: state.subjects }
          : null,
      update: async ({ data }) => {
        state.semester = { ...state.semester, ...data };
        return state.semester;
      },
    },
    subject: {
      findMany: async ({ where }) => {
        const userFilter = where?.members?.some?.userId;
        const roomFilter = where?.location?.equals;
        return state.subjects
          .filter((s) => {
            if (where?.id?.not != null && s.id === where.id.not) return false;
            if (userFilter !== undefined) {
              const matchesUser = (uid) => (Array.isArray(userFilter?.in) ? userFilter.in.includes(uid) : uid === userFilter);
              if (!s.members.some((m) => matchesUser(m.userId))) return false;
            }
            if (roomFilter !== undefined && s.location.toLowerCase() !== roomFilter.toLowerCase()) return false;
            return true;
          })
          .map((s) => ({ ...s, semester: state.semester }));
      },
    },
  };

  const database = {
    $transaction: async (work) => {
      const before = structuredClone(state);
      try {
        return await work(tx);
      } catch (error) {
        state = before;
        throw error;
      }
    },
  };

  const updateSemester = createSemesterUpdater({ database });

  // Expanding semester weekRanges from [1..1] to [1..2] makes subject 101 overlap with subject 102 in week 2
  const before = structuredClone(state);
  await assert.rejects(
    updateSemester(1, { weekRanges: [{ startWeek: 1, endWeek: 2 }] }),
    /Giảng viên đã có môn IT102 \(A02\) trùng lịch/,
  );
  assert.equal(locked, true);
  assert.deepEqual(state, before);

  // Disjoint weekRanges [1..1] and [3..4] does not overlap with week 2 and succeeds
  const saved = await updateSemester(1, {
    weekRanges: [{ startWeek: 1, endWeek: 1 }, { startWeek: 3, endWeek: 4 }],
  });
  assert.deepEqual(saved.weekRanges, [{ startWeek: 1, endWeek: 1 }, { startWeek: 3, endWeek: 4 }]);
});
