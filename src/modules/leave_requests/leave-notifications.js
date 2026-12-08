import prisma from "../../config/prisma.js";
import { getIO } from "../../realtime/gateway/index.js";
import { createSocketPayload } from "../../realtime/events/payload.js";
import { sendPushNotificationToUsers } from "../../shared/utils/fcm.js";

export const notifyLeaveRequest = async (request, event = "REVIEWED") => {
  try {
    const reviewed = event === "REVIEWED";
    const recipients = reviewed ? [request.studentId] : (await prisma.classMember.findMany({ where: {
      classId: request.classId, status: "ACTIVE", user: { role: "TEACHER" },
    }, select: { userId: true } })).map(row => row.userId);
    const uniqueRecipients = [...new Set(recipients)];
    const date = new Date(request.date).toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const created = event === "CREATED";
    const updated = event === "UPDATED";
    const deleted = event === "DELETED";
    const title = created ? "Đơn xin nghỉ mới" : updated ? "Đơn xin nghỉ được chỉnh sửa" : deleted
      ? "Đơn xin nghỉ đã bị xóa" : request.status === "APPROVED" ? "Đơn xin nghỉ đã được duyệt" : "Đơn xin nghỉ bị từ chối";
    const content = created ? `${request.className} · ${date}\n${request.student?.name || "Sinh viên"}: ${request.reason}`
      : updated ? `${request.className} · ${date}\n${request.student?.name || "Sinh viên"} đã cập nhật đơn xin nghỉ.`
      : deleted ? `${request.className} · ${date}\n${request.student?.name || "Sinh viên"} đã xóa đơn xin nghỉ.`
      : request.reviewNote || (request.status === "APPROVED" ? "Các buổi vắng phù hợp sẽ được chuyển thành có phép." : "Liên hệ giảng viên để biết thêm chi tiết.");
    const createdAt = request.updatedAt || new Date().toISOString();
    const payload = createSocketPayload("notification", "notification_received", {
      id: `leave-request:${request.id}:${event}:${createdAt}`,
      notificationType: "Attendance", notificationKind: `LEAVE_REQUEST_${event}`,
      title, content,
      classId: request.classId, classCode: request.classCode, className: request.className, createdAt,
    });
    try { const io = getIO(); for (const id of uniqueRecipients) io.to(`user:${id}`).emit("notification_received", payload); }
    catch (error) { console.error("Leave socket notification failed:", error.message); }
    await sendPushNotificationToUsers(uniqueRecipients, payload);
  } catch (error) { console.error("Leave notification failed:", error.message); }
};
