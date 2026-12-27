import { attendanceScheduleEvents } from "../jobs/attendance.scheduler-events.js";
import prisma from "../../../config/prisma.js";
import { lockLeaveDay, applyApprovedSessionLeaves } from "../../leave_requests/leave-attendance.js";
import { notifyAttendanceRecordsChanged, invalidateReminderSchedule, notifyAttendanceOpened } from "../notifications/attendance.realtime.js";
import { hashToken } from "../../../shared/utils/hash.js";
import { findSubjectLessonWindow } from "./attendance.session-timing.js";
import { getAttendanceWindow } from "./attendance.checkin-window.js";
import { assertNoActiveAttendanceSession, lockAttendanceSessionScope } from "./attendance.active-session-guard.js";
import { getAttendanceRemoteConfig } from "../shared/attendance.remote-config.js";
import {
  addAuditLog, assertSessionManager, conflict, createBleToken,
  formatVietnamDate, getBleTokenExpiry, getBleTokenRotateSeconds, notFound, parseAttendanceDate,
  parseRequiredId, toIso,
} from "../shared/attendance.service.shared.js";

const issueBleToken = async (tx, session, now) => {
  const token = createBleToken();
  const tokenHash = hashToken(token);
  const expiresAt = getBleTokenExpiry(now, session.expiresAt);

  await tx.attendanceSessionConfig.upsert({
    where: { sessionId: session.id },
    create: {
      sessionId: session.id,
      allowOfflineAttempt: false,
      bleTokenHash: tokenHash,
      bleTokenExpiresAt: expiresAt,
      bleStartedAt: now,
      bleStoppedAt: null,
    },
    update: {
      bleTokenHash: tokenHash,
      bleTokenExpiresAt: expiresAt,
      bleStartedAt: now,
      bleStoppedAt: null,
    },
  });

  await tx.attendanceSessionChallenge.create({
    data: {
      sessionId: session.id,
      type: "BLE_TOKEN",
      challengeHash: tokenHash,
      tokenFingerprint: tokenHash,
      issuedAt: now,
      expiresAt,
      singleUse: false,
    },
  });

  return { token, expiresAt };
};

export const startTeacherSession = async (user, rawSessionId) => {
  const sessionId = parseRequiredId(rawSessionId, "sessionId");
  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    const session = await tx.attendanceSession.findUnique({
      where: { id: sessionId },
      include: {
        config: true,
        device: true,
        subject: {
          select: {
            startDate: true,
            startTime: true,
            endTime: true,
            weekRanges: true,
            semester: { select: { startDate: true, endDate: true, weekRanges: true } },
          },
        },
      },
    });
    if (!session) throw notFound("Không tìm thấy phiên điểm danh");
    await assertSessionManager(tx, user, session);
    if (!["DRAFT", "SCHEDULED"].includes(session.status)) {
      throw conflict("SESSION_NOT_STARTABLE", "Phiên điểm danh không ở trạng thái có thể bắt đầu");
    }
    if (session.status === "SCHEDULED" && !session.startsAt) {
      throw conflict("SESSION_START_TIME_MISSING", "Phiên đã lên lịch nhưng thiếu thời gian bắt đầu");
    }
    await lockAttendanceSessionScope(tx, session.classId, session.teacherId);
    await assertNoActiveAttendanceSession(tx, {
      classId: session.classId,
      teacherId: session.teacherId,
      excludeSessionId: sessionId,
      now,
    });
    if (session.expiresAt <= now) {
      throw conflict("SESSION_EXPIRED", "Thời gian của phiên điểm danh đã kết thúc");
    }
    if (!session.device || session.device.ownerId !== session.teacherId || session.device.status !== "ACTIVE") {
      throw conflict("DEVICE_UNAVAILABLE", "Điện thoại phát BLE không còn hoạt động");
    }
    if (!session.subject) {
      throw conflict("SUBJECT_UNAVAILABLE", "Không tìm thấy thời khóa biểu của môn học");
    }

    const lessonWindow = findSubjectLessonWindow(session.subject, now);
    if (!lessonWindow) {
      throw conflict("SESSION_OUTSIDE_CLASS_TIME", "Chỉ có thể mở phiên trong giờ học đã lên lịch");
    }
    if (session.status === "SCHEDULED" || (session.status === "DRAFT" && session.startsAt)) {
      const plannedWindow = findSubjectLessonWindow(session.subject, session.startsAt);
      if (!plannedWindow || plannedWindow.startsAt.getTime() !== lessonWindow.startsAt.getTime()) {
        throw conflict("SESSION_NOT_STARTABLE", "Phiên chỉ có thể bắt đầu trong buổi học đã chọn");
      }
    }

    const { onTimeEndsAt, expiresAt: rawExpiresAt } = getAttendanceWindow(now, session.config ?? {});
    if (onTimeEndsAt > lessonWindow.endsAt) {
      throw conflict("SESSION_DURATION_EXCEEDS_SUBJECT", "Không đủ thời gian cho phiên điểm danh trước khi buổi học kết thúc");
    }
    const isDueScheduledStart = session.status === "SCHEDULED" && session.startsAt && now >= session.startsAt;
    if (!isDueScheduledStart && rawExpiresAt > lessonWindow.endsAt) {
      throw conflict(
        "SESSION_LATE_WINDOW_EXCEEDS_SUBJECT",
        "Tổng thời gian điểm danh và thời gian cho phép muộn vượt quá giờ kết thúc buổi học",
      );
    }
    const expiresAt = rawExpiresAt > lessonWindow.endsAt ? lessonWindow.endsAt : rawExpiresAt;

    const claimed = await tx.attendanceSession.updateMany({
      where: { id: sessionId, status: { in: ["DRAFT", "SCHEDULED"] } },
      // `startsAt` becomes the actual opening time. This also makes an early
      // start of a scheduled session immediately available for student check-in.
      data: {
        status: "ACTIVE",
        startsAt: now,
        expiresAt,
        attendanceDate: parseAttendanceDate(
          formatVietnamDate(session.status === "DRAFT" && session.startsAt ? session.startsAt : now),
        ),
      },
    });
    if (claimed.count !== 1) {
      throw conflict("SESSION_NOT_STARTABLE", "Phiên điểm danh đã được xử lý ở nơi khác");
    }

    const roster = await tx.classMember.findMany({
      where: {
        classId: session.classId,
        status: "ACTIVE",
        user: { role: "STUDENT" },
      },
      select: {
        id: true,
        userId: true,
        user: { select: { studentCode: true, name: true } },
      },
      orderBy: { id: "asc" },
    });
    if (roster.length === 0) {
      throw conflict("CLASS_HAS_NO_STUDENTS", "Lớp chưa có sinh viên đang hoạt động");
    }

    await tx.attendanceSessionParticipant.createMany({
      data: roster.map((member) => ({
        sessionId,
        studentId: member.userId,
        classMemberId: member.id,
        studentCodeSnapshot: member.user.studentCode,
        studentNameSnapshot: member.user.name,
        status: "ACTIVE",
      })),
      skipDuplicates: true,
    });
    await tx.attendanceRecord.createMany({
      data: roster.map((member) => ({
        sessionId,
        studentId: member.userId,
        status: "PENDING",
        verificationStatus: "NOT_STARTED",
        source: "ONLINE",
      })),
      skipDuplicates: true,
    });

    const activeSession = { ...session, startsAt: now, expiresAt };
    const bleToken = await issueBleToken(tx, activeSession, now);
    await addAuditLog(tx, {
      actorId: user.id,
      sessionId,
      action: "START_SESSION",
      entityType: "AttendanceSession",
      entityId: sessionId,
      metadata: {
        participantCount: roster.length,
        scheduledStartsAt: session.status === "SCHEDULED" ? toIso(session.startsAt) : null,
        startedEarly: session.status === "SCHEDULED" && session.startsAt > now,
      },
    });

    return {
      sessionId,
      sessionCode: session.sessionCode,
      expiresAt,
      participantCount: roster.length,
      bleToken,
      classId: session.classId,
      teacherId: session.teacherId,
      wasScheduled: session.status === "SCHEDULED",
    };
  });

  attendanceScheduleEvents.emit("changed");
  invalidateReminderSchedule(result.classId, result.teacherId);
  // Push delivery must not hold up other sessions scheduled for the same time.
  void notifyAttendanceOpened(result.sessionId);
  return {
    sessionId: result.sessionId,
    status: "ACTIVE",
    participantCount: result.participantCount,
    bleBroadcast: {
      sessionCode: result.sessionCode,
      token: result.bleToken.token,
      expiresAt: toIso(result.bleToken.expiresAt),
      rotateEverySeconds: getBleTokenRotateSeconds(),
    },
    sessionExpiresAt: toIso(result.expiresAt),
  };
};

export const rotateTeacherSessionBleToken = async (user, rawSessionId) => {
  const sessionId = parseRequiredId(rawSessionId, "sessionId");
  await getAttendanceRemoteConfig();
  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const session = await tx.attendanceSession.findUnique({ where: { id: sessionId } });
    if (!session) throw notFound("Không tìm thấy phiên điểm danh");
    await assertSessionManager(tx, user, session);
    if (session.status !== "ACTIVE" || session.expiresAt <= now) {
      throw conflict("SESSION_NOT_ACTIVE", "Phiên điểm danh không còn hoạt động");
    }
    const bleToken = await issueBleToken(tx, session, now);
    return { sessionCode: session.sessionCode, bleToken };
  });

  return {
    sessionId,
    bleBroadcast: {
      sessionCode: result.sessionCode,
      token: result.bleToken.token,
      expiresAt: toIso(result.bleToken.expiresAt),
      rotateEverySeconds: getBleTokenRotateSeconds(),
    },
  };
};

export const finalizeAttendanceSession = async (tx, session, actorId, reason) => {
  await lockLeaveDay(tx, session.classId, session.attendanceDate);
  const now = new Date();
  const transition = await tx.attendanceSession.updateMany({
    where: { id: session.id, status: "ACTIVE" },
    data: { status: "ENDED", endedAt: now },
  });
  if (transition.count !== 1) return { finalized: false, absentCount: 0 };

  const expiredAttempts = await tx.attendanceAttempt.updateMany({
    where: {
      record: { sessionId: session.id },
      status: { in: ["RECEIVED", "VERIFYING"] },
    },
    data: {
      status: "EXPIRED",
      errorCode: reason === "SESSION_EXPIRED" ? "SESSION_EXPIRED" : "SESSION_ENDED",
      errorMessage: "Phiên điểm danh đã kết thúc",
      submittedAt: now,
    },
  });
  if (expiredAttempts.count > 0) {
    await tx.attendanceRecord.updateMany({
      where: { sessionId: session.id, status: "PENDING", verificationStatus: "VERIFYING" },
      data: { verificationStatus: "REJECTED" },
    });
  }
  await tx.attendanceRecord.updateMany({
    where: { sessionId: session.id, status: "PENDING" },
    data: { status: "ABSENT" },
  });
  await applyApprovedSessionLeaves(tx, session);
  const absentCount = await tx.attendanceRecord.count({ where: { sessionId: session.id, status: "ABSENT" } });
  await tx.attendanceSessionConfig.updateMany({
    where: { sessionId: session.id },
    data: {
      bleTokenHash: null,
      bleTokenExpiresAt: now,
      bleStoppedAt: now,
    },
  });
  await addAuditLog(tx, {
    actorId,
    sessionId: session.id,
    action: "STOP_SESSION",
    entityType: "AttendanceSession",
    entityId: session.id,
    metadata: { reason },
  });
  await addAuditLog(tx, {
    actorId,
    sessionId: session.id,
    action: "FINALIZE_SESSION",
    entityType: "AttendanceSession",
    entityId: session.id,
    metadata: { absentCount, expiredAttemptCount: expiredAttempts.count, reason },
  });
  await tx.attendanceSessionChallenge.updateMany({
    where: { sessionId: session.id, type: "BLE_TOKEN", consumedAt: null },
    data: { consumedAt: now },
  });
  return { finalized: true, absentCount, endedAt: now };
};

export const endTeacherSession = async (user, rawSessionId) => {
  const sessionId = parseRequiredId(rawSessionId, "sessionId");
  const result = await prisma.$transaction(async (tx) => {
    const session = await tx.attendanceSession.findUnique({ where: { id: sessionId } });
    if (!session) throw notFound("Không tìm thấy phiên điểm danh");
    await assertSessionManager(tx, user, session);
    if (session.status === "ENDED") {
      const absentCount = await tx.attendanceRecord.count({ where: { sessionId, status: "ABSENT" } });
      return { status: "ENDED", absentCount, endedAt: toIso(session.endedAt) };
    }
    if (session.status !== "ACTIVE") {
      throw conflict("SESSION_NOT_ACTIVE", "Chỉ có thể kết thúc phiên đang hoạt động");
    }

    const finalized = await finalizeAttendanceSession(tx, session, user.id, "TEACHER_ENDED");
    if (finalized.finalized) {
      return {
        status: "ENDED",
        absentCount: finalized.absentCount,
        endedAt: toIso(finalized.endedAt),
      };
    }
    const updated = await tx.attendanceSession.findUnique({ where: { id: sessionId } });
    return {
      status: updated.status,
      absentCount: finalized.absentCount,
      endedAt: toIso(updated.endedAt),
    };
  }, { maxWait: 10_000, timeout: 30_000 });
  attendanceScheduleEvents.emit("changed");
  return { sessionId, ...result };
};

const scheduledStartRetries = new Map();

// Scheduled sessions start on the server even if the teacher's screen is closed.
// startTeacherSession claims the DRAFT/SCHEDULED row atomically inside its transaction.
export const startDueAttendanceSessions = async () => {
  const now = new Date();
  const sessions = await prisma.attendanceSession.findMany({
    where: { status: "SCHEDULED", startsAt: { lte: now }, expiresAt: { gt: now } },
    select: { id: true, teacherId: true },
  });
  const dueIds = new Set(sessions.map((session) => session.id));
  for (const id of scheduledStartRetries.keys()) {
    if (!dueIds.has(id)) scheduledStartRetries.delete(id);
  }
  for (const session of sessions) {
    const previousFailure = scheduledStartRetries.get(session.id);
    if (previousFailure && previousFailure.retryAt > now.getTime()) continue;
    try {
      await startTeacherSession({ id: session.teacherId, role: "TEACHER" }, session.id);
      scheduledStartRetries.delete(session.id);
      await notifyAttendanceRecordsChanged({ sessionId: session.id });
    } catch (error) {
      // A still-scheduled row must always get a future deadline on failure;
      // otherwise an overdue start can cause a zero-delay scheduler loop.
      scheduledStartRetries.set(session.id, { retryAt: Date.now() + 10_000, code: error.code });
      if (previousFailure && previousFailure.code === error.code) continue;
      console.error(`Unable to start scheduled attendance session ${session.id}:`, error);
    }
  }
};

export const finalizeExpiredAttendanceSessions = async (scope = {}) => {
  const now = new Date();
  const expired = await prisma.attendanceSession.findMany({
    where: { ...scope, status: "ACTIVE", expiresAt: { lte: now } },
    select: { id: true },
  });

  let finalizedCount = 0;
  for (const { id } of expired) {
    const finalized = await prisma.$transaction(async (tx) => {
      const session = await tx.attendanceSession.findUnique({ where: { id } });
      if (!session || session.status !== "ACTIVE" || session.expiresAt > now) return false;
      return (await finalizeAttendanceSession(tx, session, null, "SESSION_EXPIRED")).finalized;
    }, { maxWait: 10_000, timeout: 30_000 });
    if (finalized) {
      finalizedCount += 1;
      await notifyAttendanceRecordsChanged({ sessionId: id });
    }
  }
  if (finalizedCount > 0) attendanceScheduleEvents.emit("changed");
  return finalizedCount;
};

// Use indexes to find the next boundary rather than counting down or keeping
// one timeout per session. Failed starts retain a bounded retry deadline.
export const getNextAttendanceDeadline = async () => {
  const now = new Date();
  const [active, scheduled] = await Promise.all([
    prisma.attendanceSession.findFirst({
      where: { status: "ACTIVE" }, orderBy: { expiresAt: "asc" }, select: { expiresAt: true },
    }),
    prisma.attendanceSession.findFirst({
      where: {
        status: "SCHEDULED", startsAt: { not: null }, expiresAt: { gt: now },
        ...(scheduledStartRetries.size ? { id: { notIn: [...scheduledStartRetries.keys()] } } : {}),
      },
      orderBy: { startsAt: "asc" }, select: { startsAt: true },
    }),
  ]);
  const deadlines = [active?.expiresAt?.getTime(), scheduled?.startsAt?.getTime(),
    ...[...scheduledStartRetries.values()].map((failure) => failure.retryAt)]
    .filter((value) => value != null);
  return deadlines.length ? Math.min(...deadlines) : null;
};
