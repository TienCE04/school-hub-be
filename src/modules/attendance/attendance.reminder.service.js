import prisma from "../../config/prisma.js";
import { getSubjectLessonWindows } from "./attendance.session-timing.js";

// The Android client schedules its own reminders, including sessions more than
// 15 minutes away. A teacher's draft has no committed check-in time.
export async function getReminderSchedule(user) {
  if (user.role !== "TEACHER") return [];
  const sessions = await prisma.attendanceSession.findMany({
    where: { teacherId: user.id, status: "SCHEDULED", startsAt: { gt: new Date() } },
    select: {
      id: true, classId: true, startsAt: true,
      class: { select: { code: true } },
      subject: { select: { title: true } },
      config: { select: { teacherReminderMinutes: true } },
    },
    orderBy: { startsAt: "asc" },
  });
  return sessions.filter(session => session.config?.teacherReminderMinutes != null).map(session => ({
    sessionId: session.id, classId: session.classId, classCode: session.class.code,
    subjectName: session.subject?.title || session.class.code, startsAt: session.startsAt.toISOString(),
    reminderMinutes: session.config.teacherReminderMinutes,
  }));
}

export async function getClassReminderSchedule(user) {
  const now = new Date();
  const subjects = await prisma.subject.findMany({
    where: {
      classId: { not: null },
      members: { some: { userId: user.id } },
      semester: { is: { endDate: { gt: now } } },
    },
    select: {
      id: true,
      title: true,
      classCode: true,
      classId: true,
      startDate: true,
      startTime: true,
      endTime: true,
      weekRanges: true,
      class: { select: { code: true } },
      semester: { select: { startDate: true, endDate: true, weekRanges: true } },
    },
  });

  return subjects.flatMap(subject => getSubjectLessonWindows(subject)
    .filter(lesson => lesson.startsAt > now)
    .map(lesson => ({
      occurrenceId: `${subject.id}:${lesson.week}:${lesson.startsAt.getTime()}`,
      subjectId: subject.id,
      classId: subject.classId,
      classCode: subject.class?.code || subject.classCode,
      subjectName: subject.title,
      startsAt: lesson.startsAt.toISOString(),
    })))
    .sort((left, right) => left.startsAt.localeCompare(right.startsAt));
}

export async function getMySessionConfigs(user) {
  const now = new Date();
  const visibility = user.role === "TEACHER"
    ? { teacherId: user.id }
    : {
      OR: [
        { participants: { some: { studentId: user.id } } },
        { class: { is: { members: { some: { userId: user.id, status: "ACTIVE" } } } } },
      ],
    };
  const sessions = await prisma.attendanceSession.findMany({
    where: {
      ...visibility,
      status: { in: ["DRAFT", "SCHEDULED", "ACTIVE"] },
      expiresAt: { gt: now },
    },
    select: {
      id: true,
      sessionCode: true,
      classId: true,
      subjectId: true,
      startsAt: true,
      expiresAt: true,
      status: true,
      class: { select: { name: true, code: true } },
      subject: { select: { title: true } },
      config: {
        select: {
          requireBle: true,
          requireFace: true,
          faceLivenessRequired: true,
          allowLate: true,
          allowManualReview: true,
          allowOfflineAttempt: true,
          lateAfterMinutes: true,
          maxAttemptSeconds: true,
          bleRssiThreshold: true,
          bleMinScanCount: true,
          bleScanDurationSeconds: true,
          durationMinutes: true,
          teacherReminderMinutes: true,
          faceSimilarityThreshold: true,
          faceLivenessChallengeSeconds: true,
          updatedAt: true,
        },
      },
    },
    orderBy: { startsAt: "asc" },
  });

  return sessions.filter(session => session.config).map(session => ({
    sessionId: session.id,
    sessionCode: session.sessionCode,
    classId: session.classId,
    className: session.class.name,
    classCode: session.class.code,
    subjectId: session.subjectId,
    subjectName: session.subject?.title || session.class.code,
    startsAt: session.startsAt?.toISOString() || null,
    expiresAt: session.expiresAt.toISOString(),
    status: session.status,
    updatedAt: session.config.updatedAt.toISOString(),
    config: {
      requireBle: session.config.requireBle,
      requireFace: session.config.requireFace,
      faceLivenessRequired: session.config.faceLivenessRequired,
      allowLate: session.config.allowLate,
      allowManualReview: session.config.allowManualReview,
      allowOfflineAttempt: session.config.allowOfflineAttempt,
      lateAfterMinutes: session.config.lateAfterMinutes,
      maxAttemptSeconds: session.config.maxAttemptSeconds,
      bleRssiThreshold: session.config.bleRssiThreshold,
      bleMinScanCount: session.config.bleMinScanCount,
      bleScanDurationSeconds: session.config.bleScanDurationSeconds,
      durationMinutes: session.config.durationMinutes,
      teacherReminderMinutes: session.config.teacherReminderMinutes,
      faceSimilarityThreshold: session.config.faceSimilarityThreshold,
      faceLivenessChallengeSeconds: session.config.faceLivenessChallengeSeconds,
    },
  }));
}
