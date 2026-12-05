import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeSubjectWeekRanges } from "../src/modules/schedule/subject-week-ranges.js";
import { findTeacherLessonConflict } from "../src/modules/schedule/teacher-schedule-conflict.js";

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
