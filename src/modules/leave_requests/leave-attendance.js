import { addAuditLog } from "../attendance/shared/attendance.service.shared.js";

export const leaveDay = (value) => {
  if (!(value instanceof Date) && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value))) {
    throw Object.assign(new Error("Ngày xin nghỉ không hợp lệ"), { statusCode: 400 });
  }
  if (typeof value === "string") {
    const calendarDay = value.slice(0, 10);
    const parsedDay = new Date(`${calendarDay}T00:00:00Z`);
    if (Number.isNaN(parsedDay.getTime()) || parsedDay.toISOString().slice(0, 10) !== calendarDay) {
      throw Object.assign(new Error("Ngày xin nghỉ không hợp lệ"), { statusCode: 400 });
    }
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw Object.assign(new Error("Ngày xin nghỉ không hợp lệ"), { statusCode: 400 });
  return new Date(date.getTime() + 7 * 60 * 60_000).toISOString().slice(0, 10);
};
export const leaveDayRange = (value) => {
  const day = leaveDay(value);
  const start = new Date(`${day}T00:00:00+07:00`);
  return { gte: start, lt: new Date(start.getTime() + 86_400_000) };
};
// Approval and session finalization use the same lock, including when they run concurrently.
export const lockLeaveDay = (tx, classId, date) => {
  const dayKey = Number(leaveDay(date).replaceAll("-", ""));
  return tx.$queryRaw`SELECT pg_advisory_xact_lock(${classId}::integer, ${dayKey}::integer) IS NULL AS locked`;
};

export const excuseLeaveAbsences = async (tx, request, sessionId = null) => {
  const records = await tx.attendanceRecord.findMany({ where: {
    studentId: request.studentId, status: "ABSENT",
    session: { classId: request.classId, attendanceDate: leaveDayRange(request.date), status: { in: ["ACTIVE", "ENDED"] },
      ...(sessionId ? { id: sessionId } : {}) },
  } });
  const changed = [];
  for (const record of records) {
    const now = new Date();
    const note = `Đơn xin nghỉ #${request.id}: ${request.reason}`.slice(0, 500);
    const saved = await tx.attendanceRecord.updateMany({ where: { id: record.id, status: "ABSENT" }, data: {
      status: "EXCUSED", leaveRequestId: request.id, source: "MANUAL", checkedInAt: null,
      reviewedById: request.reviewedById, reviewedAt: now, reviewNote: note,
    } });
    if (saved.count !== 1) continue;
    if (request.reviewedById) await tx.attendanceReview.create({ data: {
      recordId: record.id, reviewerId: request.reviewedById, decision: "MARK_EXCUSED", note,
      previousStatus: "ABSENT", newStatus: "EXCUSED",
      previousVerificationStatus: record.verificationStatus, newVerificationStatus: record.verificationStatus,
      reasonCode: "APPROVED_LEAVE_REQUEST",
    } });
    await addAuditLog(tx, { actorId: request.reviewedById || null, sessionId: record.sessionId,
      action: "REVIEW_RECORD", entityType: "AttendanceRecord", entityId: record.id,
      metadata: { previousStatus: "ABSENT", newStatus: "EXCUSED", leaveRequestId: request.id } });
    changed.push(record.sessionId);
  }
  return changed;
};

export const applyApprovedSessionLeaves = async (tx, session) => {
  const requests = await tx.leaveRequest.findMany({ where: {
    classId: session.classId, date: leaveDayRange(session.attendanceDate), status: "APPROVED",
  }, orderBy: { id: "asc" } });
  for (const request of requests) await excuseLeaveAbsences(tx, request, session.id);
};
