import { getSubjectLessonWindows } from "../attendance/sessions/attendance.session-timing.js";

// Every path that changes a subject timetable or its members uses this lock so
// two concurrent requests cannot both pass the conflict check.
export const lockSubjectSchedule = (tx) =>
  tx.$queryRaw`SELECT pg_advisory_xact_lock(2026112901::bigint) IS NULL AS locked`;

const findWindowOverlap = (proposedWindows, existingWindows) => {
  let proposedIndex = 0;
  let existingIndex = 0;
  while (proposedIndex < proposedWindows.length && existingIndex < existingWindows.length) {
    const next = proposedWindows[proposedIndex];
    const booked = existingWindows[existingIndex];
    if (next.startsAt < booked.endsAt && booked.startsAt < next.endsAt) {
      return booked;
    }
    if (next.endsAt <= booked.endsAt) proposedIndex += 1;
    else existingIndex += 1;
  }
  return null;
};

export const findTeacherLessonConflict = (candidate, subjects) => {
  const proposed = getSubjectLessonWindows(candidate);
  if (proposed.length === 0) return null;
  for (const subject of subjects) {
    const existing = getSubjectLessonWindows(subject);
    const overlappedWindow = findWindowOverlap(proposed, existing);
    if (overlappedWindow) {
      return { subject, window: overlappedWindow };
    }
  }
  return null;
};

const buildSemesterOverlapFilter = (candidate) => {
  const start = candidate?.semester?.startDate;
  const end = candidate?.semester?.endDate;
  if (start instanceof Date && !Number.isNaN(start.getTime())
      && end instanceof Date && !Number.isNaN(end.getTime())) {
    return {
      semester: {
        startDate: { lte: end },
        endDate: { gte: start },
      },
    };
  }
  return {};
};

const formatConflictError = (prefix, conflict) => {
  const date = conflict.window.startsAt.toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  const clock = (value) => value.toLocaleTimeString("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return new Error(
    `${prefix} đã có môn ${conflict.subject.subjectCode} (${conflict.subject.classCode}) trùng lịch ngày ${date}, ${clock(conflict.window.startsAt)}–${clock(conflict.window.endsAt)}`,
  );
};

export const assertTeacherScheduleAvailable = async (tx, teacherId, candidate, excludeSubjectId = null) => {
  if (teacherId == null) return;
  await lockSubjectSchedule(tx);
  const subjects = await tx.subject.findMany({
    where: {
      ...(excludeSubjectId == null ? {} : { id: { not: excludeSubjectId } }),
      ...buildSemesterOverlapFilter(candidate),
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
  throw formatConflictError("Giảng viên", conflict);
};

/**
 * Checks schedule conflicts for an entire batch of students in ONE single
 * database query instead of N sequential queries, and evaluates each distinct
 * enrolled subject's lesson windows at most once.
 */
export const assertStudentScheduleAvailable = async (tx, studentIds = [], candidate = null, excludeSubjectId = null) => {
  const uniqueIds = [...new Set((studentIds || []).filter((id) => id != null))];
  if (uniqueIds.length === 0) return;
  if (!candidate?.startDate || !candidate?.startTime || !candidate?.endTime || !candidate?.semester) return;
  if (typeof tx?.subject?.findMany !== "function") return;

  await lockSubjectSchedule(tx);
  const userFilter = uniqueIds.length === 1 ? uniqueIds[0] : { in: uniqueIds };
  const subjects = await tx.subject.findMany({
    where: {
      ...(excludeSubjectId == null ? {} : { id: { not: excludeSubjectId } }),
      ...buildSemesterOverlapFilter(candidate),
      members: { some: { userId: userFilter } },
    },
    orderBy: { id: "asc" },
    select: {
      id: true, subjectCode: true, classCode: true,
      startDate: true, startTime: true, endTime: true, weekRanges: true,
      semester: { select: { startDate: true, endDate: true, weekRanges: true } },
    },
  });
  if (!subjects || subjects.length === 0) return;

  const conflict = findTeacherLessonConflict(candidate, subjects);
  if (!conflict) return;
  throw formatConflictError("Sinh viên", conflict);
};

const UNASSIGNED_ROOM_LOCATIONS = new Set([
  "",
  "chưa có phòng",
  "chua co phong",
  "online",
  "tbd",
  "n/a",
]);

export const normalizeRoomLocation = (location) => {
  const trimmed = String(location ?? "").trim().replace(/\s+/g, " ");
  if (UNASSIGNED_ROOM_LOCATIONS.has(trimmed.toLowerCase())) return null;
  return trimmed;
};

export const assertRoomScheduleAvailable = async (tx, candidate = null, excludeSubjectId = null) => {
  const room = normalizeRoomLocation(candidate?.location);
  if (!room) return;
  if (!candidate?.startDate || !candidate?.startTime || !candidate?.endTime || !candidate?.semester) return;
  if (typeof tx?.subject?.findMany !== "function") return;

  await lockSubjectSchedule(tx);
  const subjects = await tx.subject.findMany({
    where: {
      ...(excludeSubjectId == null ? {} : { id: { not: excludeSubjectId } }),
      ...buildSemesterOverlapFilter(candidate),
      location: { equals: room, mode: "insensitive" },
    },
    orderBy: { id: "asc" },
    select: {
      id: true, subjectCode: true, classCode: true, location: true,
      startDate: true, startTime: true, endTime: true, weekRanges: true,
      semester: { select: { startDate: true, endDate: true, weekRanges: true } },
    },
  });
  if (!subjects || subjects.length === 0) return;

  const sameRoomSubjects = subjects.filter(
    (subject) => normalizeRoomLocation(subject.location)?.toLowerCase() === room.toLowerCase(),
  );
  if (sameRoomSubjects.length === 0) return;

  const conflict = findTeacherLessonConflict(candidate, sameRoomSubjects);
  if (!conflict) return;
  throw formatConflictError(`Phòng học ${room}`, conflict);
};

export const assertStudentSubjectCodeAvailable = async (
  tx,
  studentIds = [],
  { semesterId, subjectCode } = {},
  excludeSubjectId = null,
) => {
  const uniqueIds = [...new Set((studentIds || []).filter((id) => id != null))];
  const normalizedCode = String(subjectCode ?? "").trim();
  if (uniqueIds.length === 0 || !normalizedCode || semesterId == null) return;
  if (typeof tx?.subject?.findMany !== "function") return;

  await lockSubjectSchedule(tx);
  const userFilter = uniqueIds.length === 1 ? uniqueIds[0] : { in: uniqueIds };
  const subjects = await tx.subject.findMany({
    where: {
      semesterId,
      subjectCode: { equals: normalizedCode, mode: "insensitive" },
      ...(excludeSubjectId == null ? {} : { id: { not: excludeSubjectId } }),
      members: { some: { userId: userFilter } },
    },
    orderBy: { id: "asc" },
    select: { id: true, semesterId: true, subjectCode: true, classCode: true },
  });
  if (!subjects || subjects.length === 0) return;

  const duplicate = subjects.find(
    (subject) =>
      (subject.semesterId == null || subject.semesterId === semesterId)
      && String(subject.subjectCode ?? "").trim().toLowerCase() === normalizedCode.toLowerCase(),
  );
  if (!duplicate) return;
  throw new Error(
    `Sinh viên đã đăng ký môn ${duplicate.subjectCode} ở lớp khác (${duplicate.classCode}) trong học kỳ này`,
  );
};
