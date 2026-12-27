import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calculateSemesterEndDate,
  createSemesterDto,
  updateSemesterDto,
  createSubjectDto,
  updateSubjectDto,
} from "../src/modules/schedule/dto/semester.dto.js";

const localDay = (date) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit",
}).format(date);

test("semester creation normalizes Vietnam dates and defaults week ranges", () => {
  const semester = createSemesterDto({ semesterName: "  2026.1 ", startDate: "2026-12-01", totalWeeks: "16" });
  assert.equal(semester.semesterName, "2026.1");
  assert.equal(localDay(semester.startDate), "2026-12-01");
  assert.equal(semester.totalWeeks, 16);
  assert.deepEqual(semester.weekRanges, [{ startWeek: 1, endWeek: 16 }]);
  assert.ok(semester.endDate > semester.startDate);
});

test("semester creation accepts separated ranges and rejects invalid week ranges", () => {
  const semester = createSemesterDto({
    semesterName: "2026.1", startDate: "2026-12-01", totalWeeks: 16,
    weekRanges: [[1, 7], [9, 16]],
  });
  assert.deepEqual(semester.weekRanges, [{ startWeek: 1, endWeek: 7 }, { startWeek: 9, endWeek: 16 }]);
  assert.deepEqual(createSemesterDto({ semesterName: "2026.1", startDate: "2026-12-01", totalWeeks: 16, weekRanges: [[2, 4]] }).weekRanges,
    [{ startWeek: 2, endWeek: 4 }]);
  for (const weekRanges of [[], [[1, 8], [8, 12]], [[1, 17]]]) {
    assert.throws(() => createSemesterDto({ semesterName: "2026.1", startDate: "2026-12-01", totalWeeks: 16, weekRanges }));
  }
  assert.throws(() => createSemesterDto({ semesterName: "2026.1", startDate: "bad", totalWeeks: 16 }));
  assert.throws(() => calculateSemesterEndDate(new Date("2026-12-01T00:00:00Z"), 0), /positive integer/);
});

test("semester update preserves omitted values and validates revised ranges", () => {
  const current = {
    semesterName: "2026.1", startDate: new Date("2026-11-30T17:00:00Z"), totalWeeks: 16,
    weekRanges: [{ startWeek: 1, endWeek: 16 }],
  };
  const updated = updateSemesterDto({ semesterName: "  HK1  " }, current);
  assert.equal(updated.semesterName, "HK1");
  assert.equal(updated.totalWeeks, 16);
  assert.deepEqual(updated.weekRanges, current.weekRanges);
  assert.throws(() => updateSemesterDto({ semesterName: "   " }, current), /required/);
});

test("subject DTO trims fields, converts member IDs, and accepts an optional class code", () => {
  const subject = createSubjectDto({
    title: "  Toán rời rạc ", subjectCode: " MA101 ", classCode: " 147206 ", location: " A1 ", session: "MORNING",
    startTime: "2026-12-01T09:00:00+07:00", endTime: "2026-12-01T10:30:00+07:00",
    startDate: "2026-12-01T00:00:00+07:00", teacherId: "8", studentIds: ["10", 11],
  });
  assert.equal(subject.title, "Toán rời rạc");
  assert.equal(subject.subjectCode, "MA101");
  assert.equal(subject.classCode, "147206");
  assert.equal(subject.teacherId, 8);
  assert.deepEqual(subject.studentIds, [10, 11]);
  assert.equal(subject.weekRanges, null);
  assert.ok(subject.startTime instanceof Date);
});

test("subject DTO rejects invalid session/time and unsupported updates", () => {
  const base = {
    title: "Toán", subjectCode: "MA101", classCode: "A01", location: "A1", session: "MORNING",
    startTime: "2026-12-01T10:00:00+07:00", endTime: "2026-12-01T09:00:00+07:00",
    startDate: "2026-12-01T00:00:00+07:00",
  };
  assert.throws(() => createSubjectDto(base), /endTime must be after startTime/);
  assert.throws(() => createSubjectDto({ ...base, session: "NIGHT", endTime: "2026-12-01T11:00:00+07:00" }), /location or session/);
  assert.throws(() => updateSubjectDto({ title: "Đổi", unexpected: true }), /Unsupported subject field/);
  assert.throws(() => updateSubjectDto({ startTime: "2026-12-01T10:00:00+07:00", endTime: "2026-12-01T09:00:00+07:00" }), /endTime must be after startTime/);
});

test("semester DTO enforces upper bound on totalWeeks and subject DTO rejects invalid IDs", () => {
  assert.throws(
    () => createSemesterDto({ semesterName: "2026.1", startDate: "2026-12-01", totalWeeks: 105 }),
    /must not exceed 104/,
  );
  assert.equal(
    createSemesterDto({ semesterName: "2026.1", startDate: "2026-12-01", totalWeeks: 104 }).totalWeeks,
    104,
  );

  const validSubject = {
    title: "Toán", subjectCode: "MA101", classCode: "A01", location: "A1", session: "MORNING",
    startTime: "2026-12-01T09:00:00+07:00", endTime: "2026-12-01T10:30:00+07:00",
    startDate: "2026-12-01T00:00:00+07:00",
  };
  for (const badId of ["abc", -1, 0, 1.5]) {
    assert.throws(() => createSubjectDto({ ...validSubject, teacherId: badId }), /Invalid teacherId/);
    assert.throws(() => createSubjectDto({ ...validSubject, studentIds: [10, badId] }), /Invalid studentIds/);
    assert.throws(() => createSubjectDto({ ...validSubject, classId: badId }), /Invalid classId/);
    assert.throws(() => updateSubjectDto({ teacherId: badId }), /Invalid teacherId/);
    assert.throws(() => updateSubjectDto({ studentIds: [badId] }), /Invalid studentIds/);
    assert.throws(() => updateSubjectDto({ classId: badId }), /Invalid classId/);
  }
});
