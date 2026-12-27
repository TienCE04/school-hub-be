import { randomInt } from "node:crypto";

// Caller holds the schedule lock and commits the class, roster and subject together.
export const ensureScheduleClass = async (tx, semesterId, data, subjectId = null) => {
  let code = String(data.classCode || "").trim();
  if (!code) {
    do {
      code = String(randomInt(100000, 1000000));
    } while (await tx.class.findUnique({ where: { code }, select: { id: true } }));
  }
  let classroom = await tx.class.findUnique({
    where: data.classId ? { id: data.classId } : { code },
    include: { subject: { select: { id: true } } },
  });
  if (data.classId && !classroom) throw new Error("Class not found");
  if (classroom) {
    if (classroom.semesterId !== semesterId) throw new Error("Class semester must match subject semester");
    if (data.classCode && classroom.code !== code) throw new Error("Class code must match the selected class");
    if (classroom.subject && classroom.subject.id !== subjectId) {
      throw new Error(`Lớp ${classroom.code} đã có lịch học. Hãy sửa lịch hiện có hoặc dùng mã lớp khác.`);
    }
  } else {
    classroom = await tx.class.create({ data: {
      code, semesterId, name: `${data.title} - ${code}`,
    } });
  }
  return classroom;
};

export const addScheduleClassMembers = async (tx, classId, userIds) => {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return;
  await tx.classMember.createMany({
    data: ids.map((userId) => ({ classId, userId })), skipDuplicates: true,
  });
  await tx.classMember.updateMany({
    where: { classId, userId: { in: ids }, status: { not: "ACTIVE" } },
    data: { status: "ACTIVE", leftAt: null },
  });
};

export const assertTeachersRemovableFromSessions = async (
  tx,
  { classId = null, subjectId = null, teacherIds = [] } = {},
) => {
  const ids = [...new Set((teacherIds || []).filter(Boolean))];
  if (!ids.length || typeof tx?.attendanceSession?.count !== "function") return;
  const scopes = [];
  if (classId != null) scopes.push({ classId });
  if (subjectId != null) scopes.push({ subjectId });
  if (!scopes.length) return;

  const blockingCount = await tx.attendanceSession.count({
    where: {
      OR: scopes,
      teacherId: { in: ids },
      status: { in: ["ACTIVE", "SCHEDULED", "DRAFT"] },
    },
  });
  if (blockingCount > 0) {
    throw new Error("Không thể gỡ giảng viên đang có phiên điểm danh chưa kết thúc trong lớp này");
  }
};

export const cleanupRemovedStudentsFromClass = async (tx, classId, studentIds = []) => {
  const ids = [...new Set((studentIds || []).filter(Boolean))];
  if (!classId || !ids.length) return;

  if (typeof tx?.attendanceSessionParticipant?.updateMany === "function") {
    await tx.attendanceSessionParticipant.updateMany({
      where: {
        studentId: { in: ids },
        status: "ACTIVE",
        session: { classId, status: "ACTIVE" },
      },
      data: { status: "REMOVED" },
    });
  }

  if (typeof tx?.leaveRequest?.deleteMany === "function") {
    await tx.leaveRequest.deleteMany({
      where: {
        classId,
        studentId: { in: ids },
        status: "PENDING",
      },
    });
  }
};
