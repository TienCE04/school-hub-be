import prisma from "../../../config/prisma.js";
import { getIO } from "../../../realtime/gateway/index.js";
import { createSocketPayload } from "../../../realtime/events/payload.js";
import { sendPushNotificationToUsers } from "../../../shared/utils/fcm.js";
import { VIETNAM_TIME_ZONE } from "../shared/attendance.service.shared.js";

const statusLabels = {
  PRESENT: "Có mặt", LATE: "Đi muộn", ABSENT: "Vắng mặt", EXCUSED: "Vắng có phép",
};

const vietnamLocaleDateFormatter = new Intl.DateTimeFormat("vi-VN", { timeZone: VIETNAM_TIME_ZONE });

export const buildAttendanceStatusNotification = (result, session, actor) => {
  const changedAt = result.updatedAt || result.reviewedAt;
  const date = vietnamLocaleDateFormatter.format(new Date(session.attendanceDate));
  return createSocketPayload("notification", "notification_received", {
    id: `attendance-status:${result.recordId}:${changedAt}:${result.status}`,
    notificationType: "Attendance",
    notificationKind: "ATTENDANCE_STATUS_UPDATED",
    title: `Điểm danh đã được cập nhật · ${session.subject?.title || session.class.name}`,
    content: `${actor.name || "Giảng viên"} đã sửa điểm danh ngày ${date} thành ${statusLabels[result.status] || result.status}.\nLý do: ${result.reviewNote}`,
    classId: session.classId, classCode: session.class.code,
    className: session.class.name, sessionId: session.id,
    recordId: result.recordId, status: result.status, createdAt: changedAt,
  });
};

// Run after the attendance transaction commits; a delivery failure must not fail the edit.
export const createAttendanceStatusNotifier = ({
  database = prisma, ioProvider = getIO, push = sendPushNotificationToUsers,
} = {}) => async (result, actor) => {
  try {
    const record = await database.attendanceRecord.findUnique({
      where: { id: result.recordId },
      select: { session: { select: {
        id: true, classId: true, attendanceDate: true,
        class: { select: { code: true, name: true } },
        subject: { select: { title: true } },
      } } },
    });
    if (!record) return;
    const payload = buildAttendanceStatusNotification(result, record.session, actor);
    try {
      ioProvider().to(`user:${result.studentId}`).emit("notification_received", payload);
    } catch (error) {
      console.error("Could not emit attendance status notification:", error.message);
    }
    // Both transports use one ID so the app persists/displays the notification once.
    await push([result.studentId], payload);
    return payload;
  } catch (error) {
    console.error("Could not notify attendance status update:", error.message);
  }
};

export const notifyAttendanceStatusUpdated = createAttendanceStatusNotifier();
