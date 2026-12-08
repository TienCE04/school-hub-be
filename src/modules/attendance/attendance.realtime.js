import prisma from "../../config/prisma.js";
import { getIO } from "../../realtime/gateway/index.js";
import { SOCKET_EVENTS } from "../../realtime/events/index.js";
import { createSocketPayload } from "../../realtime/events/payload.js";
import { sendPushNotificationToUsers } from "../../shared/utils/fcm.js";

// Called only after the start transaction commits; failures do not undo a start.
export const notifyAttendanceOpened = async (sessionId) => {
  try {
    const session = await prisma.attendanceSession.findUnique({
      where: { id: sessionId },
      include: {
        class: { select: { id: true, name: true, code: true } },
        subject: { select: { title: true, location: true } },
        teacher: { select: { name: true } },
        participants: { where: { status: "ACTIVE" }, select: { studentId: true } },
      },
    });
    if (!session || session.status !== "ACTIVE") return;
    const format = new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit" });
    const content = [
      `${session.class.name} (${session.class.code})`, session.teacher.name,
      `${format.format(session.startsAt)} – ${format.format(session.expiresAt)}`,
      session.subject?.location,
    ].filter(Boolean).join(" · ");
    const payload = createSocketPayload("notification", "notification_received", {
      id: `attendance-open:${session.id}`, notificationType: "Attendance", notificationKind: "SESSION_OPENED",
      title: `Điểm danh đang mở · ${session.subject?.title || session.class.name}`, content,
      classId: session.classId, classCode: session.class.code, sessionId: session.id,
      createdAt: session.startsAt.toISOString(),
    });
    const recipients = session.participants.map((p) => p.studentId);
    try {
      const io = getIO();
      for (const id of recipients) io.to(`user:${id}`).emit("notification_received", payload);
    } catch (error) {
      console.error("Could not emit attendance opened:", error.message);
    }
    await sendPushNotificationToUsers(recipients, payload);
  } catch (error) {
    console.error("Could not notify attendance opened:", error.message);
  }
};

// Connected phones can refresh their schedule immediately; no reminder is sent.
export function invalidateReminderSchedule(classId, teacherId) {
  try {
    const event = "attendance_schedule_changed";
    getIO().to(`class:${classId}`).to(`user:${teacherId}`)
      .emit(event, createSocketPayload("attendance_schedule", event, {}));
  } catch (error) {
    console.error("Could not emit attendance schedule change:", error.message);
  }
}

// Send the saved session configuration to active students so they can cache it locally.
export const notifyAttendanceSessionConfigChanged = async (sessionId) => {
  try {
    const session = await prisma.attendanceSession.findUnique({
      where: { id: Number(sessionId) },
      include: {
        class: { select: { id: true, name: true, code: true } },
        subject: { select: { title: true } },
        config: true,
      },
    });
    if (!session || !["DRAFT", "SCHEDULED"].includes(session.status) || !session.config) return false;

    const members = await prisma.classMember.findMany({
      where: { classId: session.classId, status: "ACTIVE" },
      select: { userId: true, user: { select: { role: true } } },
    });
    const recipients = members.filter(member => member.user.role === "STUDENT").map(member => member.userId);
    const config = session.config;
    const updatedAt = config.updatedAt.toISOString();
    const payload = createSocketPayload("attendance_config", "session_config_changed", {
      notificationId: `attendance-config:${session.id}:${config.updatedAt.getTime()}`,
      notificationKind: "SESSION_CONFIG_UPDATED",
      sessionId: session.id,
      sessionCode: session.sessionCode,
      sessionStatus: session.status,
      classId: session.classId,
      className: session.class.name,
      classCode: session.class.code,
      subjectId: session.subjectId,
      subjectName: session.subject?.title || session.class.code,
      startsAt: session.startsAt?.toISOString() || null,
      expiresAt: session.expiresAt.toISOString(),
      updatedAt,
      config: {
        requireBle: config.requireBle,
        requireFace: config.requireFace,
        faceLivenessRequired: config.faceLivenessRequired,
        allowLate: config.allowLate,
        allowManualReview: config.allowManualReview,
        allowOfflineAttempt: config.allowOfflineAttempt,
        lateAfterMinutes: config.lateAfterMinutes,
        maxAttemptSeconds: config.maxAttemptSeconds,
        bleRssiThreshold: config.bleRssiThreshold,
        bleMinScanCount: config.bleMinScanCount,
        bleScanDurationSeconds: config.bleScanDurationSeconds,
        durationMinutes: config.durationMinutes,
        teacherReminderMinutes: config.teacherReminderMinutes,
        faceSimilarityThreshold: config.faceSimilarityThreshold,
        faceLivenessChallengeSeconds: config.faceLivenessChallengeSeconds,
      },
    });
    await sendPushNotificationToUsers(recipients, payload);
    return true;
  } catch (error) {
    console.error("Could not notify students about attendance config:", error.message);
    return false;
  }
};

// Send an invalidation only after the caller's transaction has committed.
export const notifyAttendanceRecordsChanged = async ({ sessionId, recordId, attemptId }) => {
  try {
    const select = { id: true, classId: true, teacherId: true };
    let session;
    if (sessionId) {
      session = await prisma.attendanceSession.findUnique({ where: { id: Number(sessionId) }, select });
    } else if (recordId) {
      const record = await prisma.attendanceRecord.findUnique({
        where: { id: Number(recordId) }, select: { session: { select } },
      });
      session = record?.session;
    } else if (attemptId) {
      const attempt = await prisma.attendanceAttempt.findUnique({
        where: { id: Number(attemptId) }, select: { record: { select: { session: { select } } } },
      });
      session = attempt?.record?.session;
    }
    if (!session) return;
    const event = SOCKET_EVENTS.ATTENDANCE_RECORDS_CHANGED;
    // Union delivery keeps older apps working and sends only one event to sockets in both rooms.
    getIO().to(`attendance:${session.id}`).to(`user:${session.teacherId}`).emit(event, createSocketPayload("attendance", event, {
      sessionId: session.id, classId: session.classId,
    }));
  } catch (error) {
    // Realtime delivery must never turn a committed attendance update into an API failure.
    console.error("Could not emit attendance update:", error.message);
  }
};
