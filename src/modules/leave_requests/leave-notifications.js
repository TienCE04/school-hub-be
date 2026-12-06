import prisma from "../../config/prisma.js";
import { getIO } from "../../realtime/gateway/index.js";
import { createSocketPayload } from "../../realtime/events/payload.js";
import { sendPushNotificationToUsers } from "../../shared/utils/fcm.js";

export const notifyLeaveRequest = async (request, created = false) => {
  try {
    const recipients = created ? (await prisma.classMember.findMany({ where: {
      classId: request.classId, status: "ACTIVE", user: { role: "TEACHER" },
    }, select: { userId: true } })).map(row => row.userId) : [request.studentId];
    const date = new Date(request.date).toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const payload = createSocketPayload("notification", "notification_received", {
      id: `leave-request:${request.id}:${request.status}:${request.updatedAt}`,
      notificationType: "Attendance", notificationKind: created ? "LEAVE_REQUEST_CREATED" : "LEAVE_REQUEST_REVIEWED",
      title: created ? "Đơn xin nghỉ mới" : request.status === "APPROVED" ? "Đơn xin nghỉ đã được duyệt" : "Đơn xin nghỉ bị từ chối",
      content: `${request.className} · ${date}\n${created ? request.student?.name + ": " + request.reason : (request.reviewNote || (request.status === "APPROVED" ? "Các buổi vắng phù hợp sẽ được chuyển thành có phép." : "Liên hệ giảng viên để biết thêm chi tiết."))}`,
      classId: request.classId, classCode: request.classCode, className: request.className, createdAt: request.updatedAt,
    });
    try { const io = getIO(); for (const id of recipients) io.to(`user:${id}`).emit("notification_received", payload); }
    catch (error) { console.error("Leave socket notification failed:", error.message); }
    await sendPushNotificationToUsers(recipients, payload);
  } catch (error) { console.error("Leave notification failed:", error.message); }
};
