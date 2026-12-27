import prisma from "../../../config/prisma.js";
import { assertClassManager, notFound, parseRequiredId, toIso } from "../shared/attendance.service.shared.js";
import { createRecordStatusSummary, RECORD_STATUSES } from "../checkin/attendance.checkin.shared.js";

const authorizeClass = async (user, rawClassId) => {
  const classId = parseRequiredId(rawClassId, "classId");
  await assertClassManager(prisma, user, classId);
  if (!(await prisma.class.findUnique({ where: { id: classId }, select: { id: true } }))) {
    throw notFound("Không tìm thấy lớp");
  }
  return classId;
};

export const getTeacherClassStudentStats = async (user, rawClassId) => {
  const classId = await authorizeClass(user, rawClassId);
  const [members, counts] = await Promise.all([
    prisma.classMember.findMany({
      where: { classId, status: "ACTIVE", user: { is: { role: "STUDENT" } } },
      select: { user: { select: { id: true, name: true, studentCode: true } } },
      orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
    }),
    prisma.attendanceRecord.groupBy({
      by: ["studentId", "status"],
      where: { session: { is: { classId, status: { in: ["ACTIVE", "ENDED"] } } } },
      _count: { _all: true },
    }),
  ]);
  const totals = new Map();
  for (const row of counts) {
    const total = totals.get(row.studentId) || { countCheckIn: 0, totalSessions: 0, statusCounts: createRecordStatusSummary() };
    total.statusCounts[row.status] += row._count._all;
    total.totalSessions += row._count._all;
    if (["PRESENT", "LATE"].includes(row.status)) total.countCheckIn += row._count._all;
    totals.set(row.studentId, total);
  }
  const students = members.map(({ user: student }) => {
    const total = totals.get(student.id);
    const statusCounts = total?.statusCounts || createRecordStatusSummary();
    const decided = statusCounts.PRESENT + statusCounts.LATE + statusCounts.ABSENT + statusCounts.REJECTED;
    return {
      studentId: student.id,
      studentName: student.name || "",
      studentCode: student.studentCode || "",
      countCheckIn: total?.countCheckIn || 0,
      totalSessions: total?.totalSessions || 0,
      statusCounts,
      attendanceRate: decided ? Math.round((statusCounts.PRESENT + statusCounts.LATE) * 1000 / decided) / 10 : null,
    };
  });
  const statusCounts = Object.fromEntries(RECORD_STATUSES.map((status) => [status, students.reduce((sum, student) => sum + student.statusCounts[status], 0)]));
  return { students, summary: { totalStudents: students.length, statusCounts } };
};

export const getTeacherStudentRecords = async (user, rawClassId, rawStudentId) => {
  const classId = await authorizeClass(user, rawClassId);
  const studentId = parseRequiredId(rawStudentId, "studentId");
  const records = await prisma.attendanceRecord.findMany({
    where: { studentId, session: { is: { classId, status: { in: ["ACTIVE", "ENDED"] } } } },
    select: {
      id: true, sessionId: true, status: true, verificationStatus: true, checkedInAt: true,
      session: { select: { attendanceDate: true, startsAt: true } },
      attempts: {
        where: {
          faceVerification: {
            is: {
              OR: [
                { evidenceUrl: { not: null } },
                { evidenceMimeType: { not: null } },
              ],
            },
          },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: {
          faceVerification: {
            select: { evidenceUrl: true, evidenceMimeType: true },
          },
        },
      },
    },
    orderBy: [{ session: { attendanceDate: "desc" } }, { session: { startsAt: "desc" } }, { id: "desc" }],
  });
  return { records: records.map((record) => {
    const faceVerification = record.attempts[0]?.faceVerification || null;
    const hasEvidenceImage = Boolean(faceVerification?.evidenceUrl || faceVerification?.evidenceMimeType);
    return {
      recordId: record.id,
      sessionId: record.sessionId,
      attendanceDate: toIso(record.session.attendanceDate),
      startsAt: toIso(record.session.startsAt),
      status: record.status,
      verificationStatus: record.verificationStatus,
      checkedInAt: toIso(record.checkedInAt),
      hasEvidenceImage,
      evidenceImageUrl: faceVerification?.evidenceUrl
        || (hasEvidenceImage ? `/api/attendance/records/${record.id}/evidence-image` : null),
    };
  }) };
};
