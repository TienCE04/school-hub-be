import { attendanceScheduleEvents } from "../jobs/attendance.scheduler-events.js";
import crypto from "node:crypto";
import prisma from "../../../config/prisma.js";
import { invalidateReminderSchedule, notifyAttendanceSessionConfigChanged } from "../notifications/attendance.realtime.js";
import { normalizeSessionConfig } from "../sessions/attendance.session-config.js";
import { getAttendanceRemoteConfig } from "../shared/attendance.remote-config.js";
import { getSubjectLessonWindows, resolveSessionTiming } from "../sessions/attendance.session-timing.js";
import { assertNoActiveAttendanceSession, lockAttendanceSessionScope } from "../sessions/attendance.active-session-guard.js";
import {
  addAuditLog, assertClassManager, assertSessionManager, attendanceError, badRequest, conflict,
  formatVietnamDate, getTeacherSessionDisplayStatus, notFound, parseAttendanceDate,
  parseDate, parseOptionalInt, parseRequiredId, toTeacherSessionDto,
} from "../shared/attendance.service.shared.js";

export const createTeacherSession = async (user, rawClassId, body = {}) => {
  const classId = parseRequiredId(rawClassId, "classId");
  const requestedSubjectId = parseOptionalInt(body.subjectId, "subjectId");
  const deviceId = parseRequiredId(body.deviceId, "deviceId");
  const startMode = body.startMode;
  if (!["MANUAL", "SCHEDULED"].includes(startMode)) {
    throw badRequest("startMode must be MANUAL or SCHEDULED");
  }

  const remoteConfig = await getAttendanceRemoteConfig();
  const config = normalizeSessionConfig(body.config === undefined ? {} : body.config, {}, remoteConfig);

  const classRow = await prisma.class.findUnique({ where: { id: classId }, select: { id: true } });
  if (!classRow) throw notFound("Không tìm thấy lớp học");
  await assertClassManager(prisma, user, classId);

  const [subject, device] = await Promise.all([
    prisma.subject.findUnique({
      where: requestedSubjectId === undefined ? { classId } : { id: requestedSubjectId },
      select: {
        id: true,
        classId: true,
        startDate: true,
        startTime: true,
        endTime: true,
        weekRanges: true,
        semester: { select: { startDate: true, endDate: true, weekRanges: true } },
      },
    }),
    prisma.attendanceDevice.findUnique({ where: { id: deviceId } }),
  ]);
  if (!subject || subject.classId !== classId) {
    throw badRequest("subjectId must belong to the selected class and have a scheduled class time");
  }
  const subjectId = subject.id;
  const now = new Date();
  const { startsAt, expiresAt } = resolveSessionTiming(
    startMode, body.startsAt, config.durationMinutes, subject, now, config,
  );
  const reminderAt = startsAt || getSubjectLessonWindows(subject)
    .find((window) => window.startsAt > now)?.startsAt || null;
  const attendanceDate = parseAttendanceDate(formatVietnamDate(startsAt || now));

  if (!device || device.ownerId !== user.id || device.status !== "ACTIVE") {
    throw badRequest("deviceId must identify an active device registered to this teacher");
  }

  const sessionCode = crypto.randomBytes(8).toString("hex").toUpperCase();
  const created = await prisma.$transaction(async (tx) => {
    await lockAttendanceSessionScope(tx, classId, user.id);
    await assertNoActiveAttendanceSession(tx, { classId, teacherId: user.id });

    const session = await tx.attendanceSession.create({
      data: {
        classId,
        subjectId: subjectId ?? null,
        teacherId: user.id,
        deviceId,
        sessionCode,
        attendanceDate,
        startsAt,
        reminderAt,
        expiresAt,
        status: startMode === "SCHEDULED" ? "SCHEDULED" : "DRAFT",
        config: {
          create: {
            ...config,
            // Offline check-in is deferred for this implementation phase.
            allowOfflineAttempt: false,
          },
        },
      },
      include: {
        class: { select: { id: true, name: true, code: true } },
        subject: { select: { id: true, title: true, subjectCode: true } },
        device: true,
        config: true,
        _count: { select: { participants: true } },
      },
    });
    await addAuditLog(tx, {
      actorId: user.id,
      sessionId: session.id,
      action: "CREATE_SESSION",
      entityType: "AttendanceSession",
      entityId: session.id,
      metadata: { classId, subjectId, deviceId, startMode },
    });
    return session;
  });

  attendanceScheduleEvents.emit("changed");
  return toTeacherSessionDto(created);
};

export const createTeacherSessionUpdater = ({
  database = prisma, invalidate = invalidateReminderSchedule,
  notifyConfig = notifyAttendanceSessionConfigChanged, scheduleEvents = attendanceScheduleEvents,
  clock = () => new Date(),
} = {}) => async (user, rawSessionId, body = {}) => {
  const sessionId = parseRequiredId(rawSessionId, "sessionId");
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) {
    throw badRequest("Vui lòng nhập thông tin phiên cần sửa");
  }
  const allowed = new Set(["startMode", "startsAt", "config", "expectedUpdatedAt"]);
  if (Object.keys(body).some(key => !allowed.has(key))) throw badRequest("Thông tin sửa phiên không hợp lệ");
  if (!["startMode", "startsAt", "config"].some(key => Object.hasOwn(body, key))) throw badRequest("Không có thông tin cần cập nhật");

  const updated = await database.$transaction(async tx => {
    const initial = await tx.attendanceSession.findUnique({ where: { id: sessionId }, select: { id: true, classId: true, teacherId: true } });
    if (!initial) throw notFound("Không tìm thấy phiên điểm danh");
    await assertSessionManager(tx, user, initial);
    await lockAttendanceSessionScope(tx, initial.classId, initial.teacherId);
    const session = await tx.attendanceSession.findUnique({
      where: { id: sessionId },
      include: { config: true, _count: { select: { participants: true, records: true } } },
    });
    if (!session) throw notFound("Không tìm thấy phiên điểm danh");
    await assertSessionManager(tx, user, session);
    await assertClassManager(tx, user, session.classId);
    const now = clock();
    if (!["DRAFT", "SCHEDULED"].includes(session.status) || session.expiresAt <= now ||
        (session.status === "SCHEDULED" && session.startsAt <= now) ||
        session._count.participants > 0 || session._count.records > 0) {
      throw conflict("SESSION_NOT_EDITABLE", "Chỉ có thể sửa phiên chưa bắt đầu và chưa có dữ liệu điểm danh");
    }
    if (body.expectedUpdatedAt !== undefined &&
        (typeof body.expectedUpdatedAt !== "string" || new Date(body.expectedUpdatedAt).getTime() !== session.updatedAt.getTime())) {
      throw conflict("SESSION_ALREADY_UPDATED", "Phiên đã thay đổi. Hãy mở lại thông tin mới nhất trước khi lưu");
    }
    const config = normalizeSessionConfig(body.config, session.config || {});
    const startMode = body.startMode === undefined ? (session.status === "SCHEDULED" ? "SCHEDULED" : "MANUAL") : body.startMode;
    const rawStartsAt = Object.hasOwn(body, "startsAt") ? body.startsAt : session.startsAt;
    const subject = await tx.subject.findUnique({
      where: { id: session.subjectId ?? -1 },
      select: { id: true, classId: true, startDate: true, startTime: true, endTime: true, weekRanges: true,
        semester: { select: { startDate: true, endDate: true, weekRanges: true } } },
    });
    if (!subject || subject.classId !== session.classId) throw badRequest("Không tìm thấy lịch học của môn học");
    const unchangedStart = session.startsAt && rawStartsAt != null &&
      new Date(rawStartsAt).getTime() === session.startsAt.getTime();
    const { startsAt, expiresAt } = resolveSessionTiming(startMode, rawStartsAt, config.durationMinutes, subject, now, config, unchangedStart ? 0 : 5);
    const reminderAt = startsAt || getSubjectLessonWindows(subject).find(window => window.startsAt > now)?.startsAt || null;
    const date = formatVietnamDate(startsAt || now);
    const saved = await tx.attendanceSession.update({
      where: { id: sessionId },
      data: {
        status: startMode === "SCHEDULED" ? "SCHEDULED" : "DRAFT",
        startsAt, expiresAt, reminderAt, attendanceDate: parseAttendanceDate(date),
        reminderClaimedAt: null, reminderSentAt: null,
        config: { upsert: { create: { ...config, allowOfflineAttempt: false }, update: config } },
      },
      include: { class: { select: { id: true, name: true, code: true } },
        subject: { select: { id: true, title: true, subjectCode: true } }, device: true,
        config: true, _count: { select: { participants: true } } },
    });
    await addAuditLog(tx, {
      actorId: user.id, sessionId, action: "UPDATE_SESSION", entityType: "AttendanceSession", entityId: sessionId,
      metadata: { previousStatus: session.status, startsAt: saved.startsAt?.toISOString() || null, changedFields: Object.keys(body).filter(key => key !== "expectedUpdatedAt") },
    });
    return saved;
  });
  invalidate(updated.classId, updated.teacherId);
  scheduleEvents.emit("changed");
  await notifyConfig(updated.id);
  return toTeacherSessionDto(updated);
};

export const updateTeacherSession = createTeacherSessionUpdater();

export const getTeacherUpcomingLessonOptions = async (user, rawClassId, rawSubjectId, allWeeks = false) => {
  const classId = parseRequiredId(rawClassId, "classId");
  const subjectId = parseRequiredId(rawSubjectId, "subjectId");
  if (user.role === "STUDENT") {
    const member = await prisma.classMember.findUnique({
      where: { userId_classId: { userId: user.id, classId } },
      select: { status: true, user: { select: { role: true } } },
    });
    if (!member || member.status !== "ACTIVE" || member.user.role !== "STUDENT") {
      throw attendanceError(403, "FORBIDDEN", "Bạn không có quyền truy cập lớp này");
    }
  } else {
    const classRow = await prisma.class.findUnique({ where: { id: classId }, select: { id: true } });
    if (!classRow) throw notFound("Không tìm thấy lớp học");
    await assertClassManager(prisma, user, classId);
  }

  const subject = await prisma.subject.findUnique({
    where: { id: subjectId },
    select: {
      id: true,
      classId: true,
      startDate: true,
      startTime: true,
      endTime: true,
      weekRanges: true,
      semester: { select: { startDate: true, endDate: true, weekRanges: true } },
    },
  });
  if (!subject || subject.classId !== classId) {
    throw badRequest("subjectId must belong to the selected class and have a scheduled class time");
  }

  const now = new Date();
  const upcoming = getSubjectLessonWindows(subject).filter((window) => window.endsAt > now);
  return (allWeeks ? upcoming : upcoming.slice(0, 3))
    .map((window) => ({
      week: window.week,
      startsAt: window.startsAt.toISOString(),
      endsAt: window.endsAt.toISOString(),
    }));
};

export const getTeacherClassSessions = async (user, rawClassId, query = {}) => {
  const classId = parseRequiredId(rawClassId, "classId");
  const from = parseDate(query.from, "from");
  const to = parseDate(query.to, "to", true);
  if (from && to && from > to) throw badRequest("from must be before or equal to to");
  await assertClassManager(prisma, user, classId);

  const where = { classId };
  if (from || to) {
    where.attendanceDate = {};
    if (from) where.attendanceDate.gte = from;
    if (to) where.attendanceDate.lte = to;
  }
  const sessions = await prisma.attendanceSession.findMany({
    where,
    include: {
      class: { select: { id: true, name: true, code: true } },
      subject: { select: { id: true, title: true, subjectCode: true } },
      device: true,
      config: true,
      _count: { select: { participants: true } },
    },
    orderBy: [{ attendanceDate: "desc" }, { startsAt: "desc" }],
  });
  const counts = sessions.length ? await prisma.attendanceRecord.groupBy({
    by: ["sessionId"],
    where: { sessionId: { in: sessions.map((session) => session.id) }, status: { in: ["PRESENT", "LATE"] } },
    _count: { _all: true },
  }) : [];
  const countBySession = new Map(counts.map((count) => [count.sessionId, count._count._all]));
  const now = new Date();
  return sessions.map((session) => ({ ...toTeacherSessionDto({
    ...session,
    status: getTeacherSessionDisplayStatus(session, now),
    countCheckIn: countBySession.get(session.id) || 0,
  }), canManage: user.role === "ADMIN" || session.teacherId === user.id }));
};

export const createTeacherSessionDeletion = ({ database = prisma, invalidate = invalidateReminderSchedule, scheduleEvents = attendanceScheduleEvents } = {}) => async (user, rawSessionId) => {
  const sessionId = parseRequiredId(rawSessionId, "sessionId");
  const result = await database.$transaction(async (tx) => {
    const initialSession = await tx.attendanceSession.findUnique({
      where: { id: sessionId },
      select: { id: true, classId: true, teacherId: true },
    });
    if (!initialSession) throw notFound("Không tìm thấy phiên điểm danh");

    // Use the same scope lock as session start so a concurrent start and delete
    // cannot both succeed based on the previous session status.
    await lockAttendanceSessionScope(tx, initialSession.classId, initialSession.teacherId);

    const session = await tx.attendanceSession.findUnique({
      where: { id: sessionId },
      include: { _count: { select: { participants: true, records: true } } },
    });
    if (!session) throw notFound("Không tìm thấy phiên điểm danh");
    await assertSessionManager(tx, user, session);

    if (!["DRAFT", "SCHEDULED", "ENDED"].includes(session.status)) {
      throw conflict("SESSION_NOT_DELETABLE", "Chỉ có thể xoá phiên chưa bắt đầu hoặc đã kết thúc");
    }
    if (session.status === "SCHEDULED" && session.startsAt && session.startsAt <= new Date()) {
      throw conflict("SESSION_NOT_DELETABLE", "Không thể xoá phiên đã đến giờ bắt đầu");
    }
    if (session.status !== "ENDED" && (session._count.participants > 0 || session._count.records > 0)) {
      throw conflict("SESSION_HAS_ATTENDANCE_DATA", "Không thể xoá phiên đã có dữ liệu điểm danh");
    }

    await addAuditLog(tx, {
      actorId: user.id,
      sessionId,
      action: "DELETE_SESSION",
      entityType: "AttendanceSession",
      entityId: sessionId,
      metadata: { classId: session.classId, previousStatus: session.status,
        deletedParticipantCount: session._count.participants, deletedRecordCount: session._count.records },
    });
    await tx.attendanceSession.delete({ where: { id: sessionId } });
    return {
      sessionId,
      classId: session.classId,
      teacherId: session.teacherId,
      wasScheduled: session.status === "SCHEDULED",
    };
  });

  invalidate(result.classId, result.teacherId);
  scheduleEvents.emit("changed");
  return { sessionId: result.sessionId, deleted: true };
};

export const deleteTeacherSession = createTeacherSessionDeletion();
