import { getSubjectLessonWindows } from "../attendance/attendance.session-timing.js";

// Every path that changes a subject timetable or its teacher uses this lock so
// two concurrent requests cannot both pass the conflict check.
export const lockSubjectSchedule = (tx) =>
  tx.$queryRaw`SELECT pg_advisory_xact_lock(2026112901::bigint) IS NULL AS locked`;

export const findTeacherLessonConflict = (candidate, subjects) => {
  const proposed = getSubjectLessonWindows(candidate);
  for (const subject of subjects) {
    const existing = getSubjectLessonWindows(subject);
    let proposedIndex = 0;
    let existingIndex = 0;
    while (proposedIndex < proposed.length && existingIndex < existing.length) {
      const next = proposed[proposedIndex];
      const booked = existing[existingIndex];
      if (next.startsAt < booked.endsAt && booked.startsAt < next.endsAt) {
        return { subject, window: booked };
      }
      if (next.endsAt <= booked.endsAt) proposedIndex += 1;
      else existingIndex += 1;
    }
  }
  return null;
};

export const assertTeacherScheduleAvailable = async (tx, teacherId, candidate, excludeSubjectId = null) => {
  if (teacherId == null) return;
  await lockSubjectSchedule(tx);
  const subjects = await tx.subject.findMany({
    where: {
      ...(excludeSubjectId == null ? {} : { id: { not: excludeSubjectId } }),
      members: { some: { userId: teacherId } },
    },
    select: {
      id: true, subjectCode: true, classCode: true,
      startDate: true, startTime: true, endTime: true, weekRanges: true,
      semester: { select: { startDate: true, endDate: true, weekRanges: true } },
    },
  });
  const conflict = findTeacherLessonConflict(candidate, subjects);
  if (!conflict) return;
  const date = conflict.window.startsAt.toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  const clock = (value) => value.toLocaleTimeString("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  throw new Error(`Giảng viên đã có môn ${conflict.subject.subjectCode} (${conflict.subject.classCode}) trùng lịch ngày ${date}, ${clock(conflict.window.startsAt)}–${clock(conflict.window.endsAt)}`);
};
