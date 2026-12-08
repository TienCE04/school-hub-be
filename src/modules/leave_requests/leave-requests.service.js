import prisma from "../../config/prisma.js";
import { leaveDayRange, lockLeaveDay, excuseLeaveAbsences } from "./leave-attendance.js";

const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const idOf = value => { const id = Number(value); if (!Number.isSafeInteger(id) || id <= 0) throw error("Mã định danh không hợp lệ"); return id; };
const include = { class: true, student: { select: { id: true, name: true, studentCode: true, avatar: true } }, reviewedBy: { select: { name: true } } };
const parseReason = value => {
  const reason = typeof value === "string" ? value.trim() : "";
  if (!reason || reason.length > 1000) throw error("Lý do phải có từ 1 đến 1.000 ký tự");
  return reason;
};
const parseEvidence = value => {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.href.length > 2000) throw error("");
    return url.href;
  } catch { throw error("Liên kết minh chứng không hợp lệ"); }
};
const dto = request => ({
  id: request.id, studentId: request.studentId, classId: request.classId,
  date: request.date.toISOString(), reason: request.reason, evidence: request.evidence,
  status: request.status, createdAt: request.createdAt.toISOString(), updatedAt: request.updatedAt.toISOString(),
  className: request.class?.name, classCode: request.class?.code, student: request.student,
  reviewedAt: request.reviewedAt?.toISOString() || null, reviewedBy: request.reviewedBy?.name || null,
  reviewNote: request.reviewNote || null,
});
const stats = requests => requests.reduce((sum, row) => {
  sum.total++; sum[row.status.toLowerCase()]++; return sum;
}, { total: 0, pending: 0, approved: 0, rejected: 0 });

export const createLeaveRequestService = ({ database = prisma } = {}) => {
  const assertMember = async (db, userId, classId, role) => {
    const member = await db.classMember.findUnique({ where: { userId_classId: { userId, classId } }, include: { user: true } });
    if (!member || member.status !== "ACTIVE" || member.user.role !== role) throw error("Bạn không có quyền truy cập lớp này", 403);
  };
  const assertManager = async (db, user, classId) => {
    if (user.role !== "ADMIN") await assertMember(db, user.id, classId, "TEACHER");
  };
  return {
    createLeaveRequest: async data => {
      const classId = idOf(data.classId);
      const range = leaveDayRange(data.date);
      const reason = parseReason(data.reason);
      const evidence = parseEvidence(data.evidence);
      return database.$transaction(async tx => {
        await lockLeaveDay(tx, classId, range.gte);
        await assertMember(tx, data.studentId, classId, "STUDENT");
        const duplicate = await tx.leaveRequest.findFirst({ where: {
          studentId: data.studentId, classId, date: range, status: { in: ["PENDING", "APPROVED"] },
        } });
        if (duplicate) throw error("Bạn đã có đơn chờ duyệt hoặc được duyệt cho lớp và ngày này", 409);
        return dto(await tx.leaveRequest.create({ data: { studentId: data.studentId, classId, date: range.gte, reason, evidence }, include }));
      }, { maxWait: 10_000, timeout: 30_000 });
    },
    updateStudentLeaveRequest: async (user, rawId, data) => {
      const id = idOf(rawId);
      const classId = idOf(data.classId);
      const range = leaveDayRange(data.date);
      const reason = parseReason(data.reason);
      const evidence = parseEvidence(data.evidence);
      return database.$transaction(async tx => {
        const existing = await tx.leaveRequest.findUnique({ where: { id } });
        if (!existing || existing.studentId !== user.id) throw error("Không tìm thấy đơn xin nghỉ", 404);

        const locks = [
          { classId: existing.classId, date: existing.date },
          { classId, date: range.gte },
        ].sort((left, right) => left.classId - right.classId || left.date.getTime() - right.date.getTime());
        for (const lock of locks) await lockLeaveDay(tx, lock.classId, lock.date);

        const current = await tx.leaveRequest.findUnique({ where: { id } });
        if (!current || current.studentId !== user.id) throw error("Không tìm thấy đơn xin nghỉ", 404);
        if (current.classId !== existing.classId || current.date.getTime() !== existing.date.getTime()) {
          throw error("Đơn vừa được chỉnh sửa. Hãy tải lại danh sách", 409);
        }
        if (current.status !== "PENDING") throw error("Chỉ có thể chỉnh sửa đơn đang chờ duyệt", 409);
        await assertMember(tx, user.id, classId, "STUDENT");
        const duplicate = await tx.leaveRequest.findFirst({ where: {
          id: { not: id }, studentId: user.id, classId, date: range, status: { in: ["PENDING", "APPROVED"] },
        } });
        if (duplicate) throw error("Bạn đã có đơn chờ duyệt hoặc được duyệt cho lớp và ngày này", 409);

        const saved = await tx.leaveRequest.updateMany({ where: { id, studentId: user.id, status: "PENDING" }, data: {
          classId, date: range.gte, reason, evidence,
        } });
        if (saved.count !== 1) throw error("Đơn đã được xử lý. Hãy tải lại danh sách", 409);
        return dto(await tx.leaveRequest.findUnique({ where: { id }, include }));
      }, { maxWait: 10_000, timeout: 30_000 });
    },
    deleteStudentLeaveRequest: async (user, rawId) => {
      const id = idOf(rawId);
      return database.$transaction(async tx => {
        const existing = await tx.leaveRequest.findUnique({ where: { id }, include });
        if (!existing || existing.studentId !== user.id) throw error("Không tìm thấy đơn xin nghỉ", 404);
        await lockLeaveDay(tx, existing.classId, existing.date);
        const current = await tx.leaveRequest.findUnique({ where: { id }, include });
        if (!current || current.studentId !== user.id) throw error("Không tìm thấy đơn xin nghỉ", 404);
        if (current.classId !== existing.classId || current.date.getTime() !== existing.date.getTime()) {
          throw error("Đơn vừa được chỉnh sửa. Hãy tải lại danh sách", 409);
        }
        if (current.status !== "PENDING") throw error("Chỉ có thể xóa đơn đang chờ duyệt", 409);
        const deleted = await tx.leaveRequest.deleteMany({ where: { id, studentId: user.id, status: "PENDING" } });
        if (deleted.count !== 1) throw error("Đơn đã được xử lý. Hãy tải lại danh sách", 409);
        return dto(current);
      }, { maxWait: 10_000, timeout: 30_000 });
    },
    getStudentLeaveRequests: async studentId => (await database.leaveRequest.findMany({ where: { studentId }, include, orderBy: { createdAt: "desc" } })).map(dto),
    getStudentStatistics: async studentId => stats(await database.leaveRequest.findMany({ where: { studentId }, select: { status: true } })),
    getClassLeaveRequests: async (user, rawId) => {
      const classId = idOf(rawId); await assertManager(database, user, classId);
      return (await database.leaveRequest.findMany({ where: { classId }, include, orderBy: [{ status: "asc" }, { createdAt: "desc" }] })).map(dto);
    },
    getClassStatistics: async (user, rawId) => {
      const classId = idOf(rawId); await assertManager(database, user, classId);
      return stats(await database.leaveRequest.findMany({ where: { classId }, select: { status: true } }));
    },
    updateLeaveRequestStatus: async (user, rawId, status, rawNote = "") => {
      const id = idOf(rawId);
      if (!["APPROVED", "REJECTED"].includes(status)) throw error("Chỉ có thể duyệt hoặc từ chối đơn");
      const note = typeof rawNote === "string" ? rawNote.trim() : "";
      if (note.length > 500) throw error("Ghi chú duyệt tối đa 500 ký tự");
      return database.$transaction(async tx => {
        const request = await tx.leaveRequest.findUnique({ where: { id } });
        if (!request) throw error("Không tìm thấy đơn xin nghỉ", 404);
        await assertManager(tx, user, request.classId);
        await lockLeaveDay(tx, request.classId, request.date);
        const current = await tx.leaveRequest.findUnique({ where: { id } });
        if (!current) throw error("Không tìm thấy đơn xin nghỉ", 404);
        if (current.classId !== request.classId || current.date.getTime() !== request.date.getTime()) {
          throw error("Đơn vừa được chỉnh sửa. Hãy tải lại danh sách", 409);
        }
        const saved = await tx.leaveRequest.updateMany({ where: { id, status: "PENDING" }, data: {
          status, reviewedById: user.id, reviewedAt: new Date(), reviewNote: note || null,
        } });
        if (saved.count !== 1) throw error("Đơn đã được xử lý. Hãy tải lại danh sách", 409);
        const updated = await tx.leaveRequest.findUnique({ where: { id }, include });
        const sessionIds = status === "APPROVED" ? await excuseLeaveAbsences(tx, updated) : [];
        return { ...dto(updated), updatedSessionIds: [...new Set(sessionIds)], excusedCount: sessionIds.length };
      }, { maxWait: 10_000, timeout: 30_000 });
    },
  };
};
export const { createLeaveRequest, getStudentLeaveRequests, getStudentStatistics, getClassLeaveRequests,
  getClassStatistics, updateLeaveRequestStatus, updateStudentLeaveRequest, deleteStudentLeaveRequest } = createLeaveRequestService();
