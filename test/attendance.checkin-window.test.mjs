import { test } from "node:test";
import assert from "node:assert/strict";
import { getAttendanceWindow, isAttendanceLate } from "../src/modules/attendance/sessions/attendance.checkin-window.js";
import { getSubjectLessonWindows, resolveSessionTiming } from "../src/modules/attendance/sessions/attendance.session-timing.js";

const startsAt = new Date("2026-12-05T09:00:00+07:00");
const config = { durationMinutes: 15, lateAfterMinutes: 5, allowLate: true };
const session = { startsAt, config };

test("15 normal minutes plus 5 late minutes keep check-in open for 20 minutes", () => {
  const window = getAttendanceWindow(startsAt, config);
  assert.equal(window.onTimeEndsAt.toISOString(), "2026-12-05T02:15:00.000Z");
  assert.equal(window.expiresAt.toISOString(), "2026-12-05T02:20:00.000Z");
});

test("an arrival after the old 5-minute threshold is still on time", () => {
  assert.equal(isAttendanceLate(session, { initiatedAt: new Date("2026-12-05T09:10:00+07:00") }), false);
});

test("the boundary uses attempt creation, unaffected by later face processing", () => {
  const attempt = {
    initiatedAt: new Date("2026-12-05T09:14:59.999+07:00"),
    submittedAt: new Date("2026-12-05T09:16:00+07:00"),
  };
  assert.equal(isAttendanceLate(session, attempt), false);
  assert.equal(isAttendanceLate(session, { initiatedAt: new Date("2026-12-05T09:15:00+07:00") }), true);
});

test("zero late minutes and disabled late check-in do not extend the window", () => {
  for (const options of [{ ...config, lateAfterMinutes: 0 }, { ...config, allowLate: false }]) {
    const window = getAttendanceWindow(startsAt, options);
    assert.equal(window.expiresAt.getTime(), window.onTimeEndsAt.getTime());
  }
});

test("scheduled and manual sessions require the late period to finish within the lesson", () => {
  const shortSubject = {
    startDate: new Date("2026-12-05T00:00:00+07:00"),
    startTime: new Date("2026-12-05T09:00:00+07:00"),
    endTime: new Date("2026-12-05T09:15:00+07:00"),
    weekRanges: [{ startWeek: 1, endWeek: 1 }],
    semester: { startDate: new Date("2026-12-01"), endDate: new Date("2026-12-31") },
  };
  assert.throws(
    () => resolveSessionTiming(
      "SCHEDULED",
      startsAt.toISOString(),
      15,
      shortSubject,
      new Date("2026-12-05T08:00:00+07:00"),
      config,
    ),
    { statusCode: 400 },
  );
  assert.throws(
    () => resolveSessionTiming(
      "MANUAL",
      startsAt.toISOString(),
      15,
      shortSubject,
      new Date("2026-12-05T08:00:00+07:00"),
      config,
    ),
    { statusCode: 400 },
  );

  const fittingSubject = {
    ...shortSubject,
    endTime: new Date("2026-12-05T09:20:00+07:00"),
  };
  const timing = resolveSessionTiming(
    "SCHEDULED",
    startsAt.toISOString(),
    15,
    fittingSubject,
    new Date("2026-12-05T08:00:00+07:00"),
    config,
  );
  assert.equal(timing.expiresAt.toISOString(), "2026-12-05T02:20:00.000Z");
});

test("getSubjectLessonWindows rejects overnight or non-positive same-day time windows", () => {
  const invalidSubject = {
    startDate: new Date("2026-12-05T00:00:00+07:00"),
    startTime: new Date("2026-12-05T22:00:00+07:00"),
    endTime: new Date("2026-12-05T01:00:00+07:00"),
    weekRanges: [{ startWeek: 1, endWeek: 1 }],
    semester: { startDate: new Date("2026-12-01"), endDate: new Date("2026-12-31") },
  };
  assert.throws(() => getSubjectLessonWindows(invalidSubject), { statusCode: 400 });

  const equalTimeSubject = {
    ...invalidSubject,
    startTime: new Date("2026-12-05T09:00:00+07:00"),
    endTime: new Date("2026-12-05T09:00:00+07:00"),
  };
  assert.throws(() => getSubjectLessonWindows(equalTimeSubject), { statusCode: 400 });
});

test("MANUAL session creation requires selecting a specific upcoming lesson (startsAt)", () => {
  const validSubject = {
    startDate: new Date("2026-12-05T00:00:00+07:00"),
    startTime: new Date("2026-12-05T09:00:00+07:00"),
    endTime: new Date("2026-12-05T11:00:00+07:00"),
    weekRanges: [{ startWeek: 1, endWeek: 1 }],
    semester: { startDate: new Date("2026-12-01"), endDate: new Date("2026-12-31") },
  };
  assert.throws(
    () => resolveSessionTiming("MANUAL", null, 15, validSubject, new Date("2026-12-05T08:00:00+07:00"), config),
    { statusCode: 400 },
  );
  assert.throws(
    () => resolveSessionTiming("MANUAL", undefined, 15, validSubject, new Date("2026-12-05T08:00:00+07:00"), config),
    { statusCode: 400 },
  );
});

test("MANUAL session supports optional expected start time inside lesson with start-time validation", () => {
  const validSubject = {
    startDate: new Date("2026-12-05T00:00:00+07:00"),
    startTime: new Date("2026-12-05T09:00:00+07:00"),
    endTime: new Date("2026-12-05T11:00:00+07:00"),
    weekRanges: [{ startWeek: 1, endWeek: 1 }],
    semester: { startDate: new Date("2026-12-01"), endDate: new Date("2026-12-31") },
  };
  const expectedStart = new Date("2026-12-05T09:30:00+07:00");
  const timing = resolveSessionTiming(
    "MANUAL",
    expectedStart.toISOString(),
    15,
    validSubject,
    new Date("2026-12-05T09:10:00+07:00"),
    config,
  );
  assert.equal(timing.startsAt.toISOString(), expectedStart.toISOString());

  // Rejects custom expected start time less than 5 minutes from now
  assert.throws(
    () => resolveSessionTiming(
      "MANUAL",
      new Date("2026-12-05T09:12:00+07:00").toISOString(),
      15,
      validSubject,
      new Date("2026-12-05T09:10:00+07:00"),
      config,
    ),
    { statusCode: 400 },
  );

  // Rejects custom expected start time whose duration + late window exceeds lesson end
  assert.throws(
    () => resolveSessionTiming(
      "MANUAL",
      new Date("2026-12-05T10:45:00+07:00").toISOString(),
      15,
      validSubject,
      new Date("2026-12-05T09:10:00+07:00"),
      config,
    ),
    { statusCode: 400 },
  );

  // Still allows blank expected start (lesson.startsAt) even after lesson has already started
  const ongoingDefault = resolveSessionTiming(
    "MANUAL",
    new Date("2026-12-05T09:00:00+07:00").toISOString(),
    15,
    validSubject,
    new Date("2026-12-05T09:10:00+07:00"),
    config,
  );
  assert.equal(ongoingDefault.startsAt.toISOString(), new Date("2026-12-05T09:00:00+07:00").toISOString());
});
