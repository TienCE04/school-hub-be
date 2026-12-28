import prisma from "../../config/prisma.js";
import { Prisma } from "@prisma/client";
import { normalizeSubjectWeekRanges } from "./subject-week-ranges.js";
import {
  assertRoomScheduleAvailable,
  assertStudentScheduleAvailable,
  assertStudentSubjectCodeAvailable,
  assertTeacherScheduleAvailable,
  lockSubjectSchedule,
} from "./teacher-schedule-conflict.js";
import {
  ensureScheduleClass,
  addScheduleClassMembers,
  assertTeachersRemovableFromSessions,
  cleanupRemovedStudentsFromClass,
} from "./schedule-class.js";
import { getSubjectLessonWindows } from "../attendance/sessions/attendance.session-timing.js";
import { getAttendanceWindow } from "../attendance/sessions/attendance.checkin-window.js";

// GET all semesters
export const getAllSemesters = () => {
  return prisma.semester.findMany({
    orderBy: { startDate: "desc" },
    select: {
      id: true,
      semesterName: true,
      startDate: true,
      endDate: true,
      totalWeeks: true,
      weekRanges: true,
      _count: { select: { subjects: true } },
    }
  });
};

// CREATE semester
export const createSemester = (data) => {
  return prisma.semester.create({
    data: {
      semesterName: data.semesterName,
      startDate: data.startDate,
      endDate: data.endDate,
      totalWeeks: data.totalWeeks,
      weekRanges: data.weekRanges
    }
  });
};

// CREATE subject in semester
export const createSubjectCreator = ({ database = prisma } = {}) => (semesterId, data) => {
  const memberIds = [...new Set([
    data.teacherId,
    ...(data.studentIds || []),
  ].filter(Boolean))];

  return database.$transaction(async (tx) => {
    await lockSubjectSchedule(tx);
    const semester = await tx.semester.findUnique({ where: { id: semesterId } });
    if (!semester) throw new Error("Semester not found");
    const weekRanges = normalizeSubjectWeekRanges(data.weekRanges, semester, data.startDate);
    await assertTeacherScheduleAvailable(tx, data.teacherId, { ...data, weekRanges, semester });
    await assertStudentScheduleAvailable(tx, data.studentIds || [], { ...data, weekRanges, semester });
    await assertRoomScheduleAvailable(tx, { ...data, weekRanges, semester });
    await assertStudentSubjectCodeAvailable(
      tx,
      data.studentIds || [],
      { semesterId, subjectCode: data.subjectCode },
    );
    const classroom = await ensureScheduleClass(tx, semesterId, data);
    await addScheduleClassMembers(tx, classroom.id, memberIds);
    return tx.subject.create({
      data: {
        title: data.title,
        subjectCode: data.subjectCode,
        classCode: classroom.code,
        location: data.location,
        startTime: data.startTime,
        endTime: data.endTime,
        startDate: data.startDate,
        weekRanges: weekRanges === null ? undefined : weekRanges,
        session: data.session,
        classId: classroom.id,
        semesterId,
        members: memberIds.length > 0 ? {
          create: memberIds.map((userId) => ({ userId }))
        } : undefined
      }
    });
  }, { maxWait: 10_000, timeout: 30_000 });
};

export const addSubjectToSemester = createSubjectCreator();

// GET user's schedule (subjects)
export const findUserSubjects = (userId, semesterId) => {
  return prisma.semester.findUnique({
    where: { id: semesterId },
    include: {
      subjects: {
        where: {
          members: {
            some: { userId }
          }
        },
        include: {
          members: {
            include: {
              user: { select: { role: true } },
            },
          },
        },
      }
    }
  });
};

export const updateSemester = (id, data) => {
  return prisma.semester.update({
    where: { id },
    data
  });
};

export const deleteSemester = (id) => {
  return prisma.semester.delete({
    where: { id }
  });
};

export const findSemesterWithSubjects = (id) => {
  return prisma.semester.findUnique({
    where: { id },
    include: { subjects: true }
  });
};
export const findSubjectById = (id) => {
  return prisma.subject.findUnique({
    where: { id },
    include: {
      semester: { select: { startDate: true, endDate: true, totalWeeks: true, weekRanges: true } },
      members: {
        orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
        include: { user: { select: { id: true, name: true, email: true, role: true } } },
      },
      class: { select: { id: true, name: true, code: true } },
    },
  });
};

export const getSubjectsBySemester = (semesterId) => {
  return prisma.subject.findMany({
    where: { semesterId },
    orderBy: [{ startDate: "asc" }, { startTime: "asc" }, { title: "asc" }],
    include: {
      members: {
        orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
        include: {
          user: { select: { id: true, name: true, email: true, role: true, studentCode: true } },
        },
      },
      class: { select: { id: true, name: true, code: true } },
    },
  });
};

export const createSubjectUpdater = ({ database = prisma } = {}) => async (id, data) => {
  return database.$transaction(async (tx) => {
    await lockSubjectSchedule(tx);
    const current = await tx.subject.findUnique({
      where: { id },
      include: {
        semester: true,
        members: {
          orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
          include: { user: { select: { id: true, role: true } } },
        },
      },
    });
    if (!current) throw new Error("Subject not found");

    const {
      teacherId,
      studentIds,
      classId,
      classCode,
      ...subjectData
    } = data;

    if (classId !== undefined && classId !== null && classId !== current.classId && typeof tx.subject.findFirst === "function") {
      const occupied = await tx.subject.findFirst({
        where: { classId, NOT: { id } },
        select: { id: true },
      });
      if (occupied) {
        throw new Error("Lớp học này đã được gắn với một lịch học khác");
      }
    }

    const currentMembers = current.members || [];
    const currentTeacherIds = currentMembers
      .filter((member) => !member.user || member.user.role === "TEACHER")
      .map((member) => member.userId);
    const primaryTeacherId = currentTeacherIds[0] ?? null;
    const secondaryTeacherIds = currentTeacherIds.slice(1);

    let currentStudentIds = currentMembers
      .filter((member) => member.user?.role === "STUDENT")
      .map((member) => member.userId);
    if (
      studentIds !== undefined &&
      currentStudentIds.length === 0 &&
      typeof tx.subjectMember?.findMany === "function"
    ) {
      const existingStudents = await tx.subjectMember.findMany({
        where: { subjectId: id, user: { role: "STUDENT" } },
        select: { userId: true },
      });
      currentStudentIds = existingStudents.map((member) => member.userId);
    }

    const scheduleChanged = ["startDate", "startTime", "endTime", "weekRanges"]
      .some((field) => subjectData[field] !== undefined);
    const locationChanged = subjectData.location !== undefined;
    const subjectCodeChanged = subjectData.subjectCode !== undefined;
    const candidate = {
      subjectCode: subjectData.subjectCode ?? current.subjectCode,
      location: subjectData.location ?? current.location,
      startDate: subjectData.startDate ?? current.startDate,
      startTime: subjectData.startTime ?? current.startTime,
      endTime: subjectData.endTime ?? current.endTime,
      weekRanges: scheduleChanged || (current.semester && (teacherId !== undefined || studentIds !== undefined || locationChanged))
        ? normalizeSubjectWeekRanges(subjectData.weekRanges === undefined ? current.weekRanges : subjectData.weekRanges,
          current.semester, subjectData.startDate ?? current.startDate)
        : current.weekRanges,
      semester: current.semester,
    };
    if (scheduleChanged || teacherId !== undefined) {
      const effectiveTeacherIds = teacherId === undefined
        ? currentTeacherIds
        : [...new Set([...(teacherId === null ? [] : [teacherId]), ...secondaryTeacherIds])];
      for (const assignedTeacherId of effectiveTeacherIds) {
        await assertTeacherScheduleAvailable(tx, assignedTeacherId, candidate, id);
      }
    }
    if (scheduleChanged || studentIds !== undefined) {
      const effectiveStudentIds = studentIds === undefined ? currentStudentIds : studentIds;
      await assertStudentScheduleAvailable(tx, effectiveStudentIds, candidate, id);
    }
    if (scheduleChanged || locationChanged) {
      await assertRoomScheduleAvailable(tx, candidate, id);
    }
    if (studentIds !== undefined || subjectCodeChanged) {
      const effectiveStudentIds = studentIds === undefined ? currentStudentIds : studentIds;
      await assertStudentSubjectCodeAvailable(
        tx,
        effectiveStudentIds,
        { semesterId: current.semesterId, subjectCode: candidate.subjectCode },
        id,
      );
    }

    if (scheduleChanged) {
      const plannedSessions = await tx.attendanceSession.findMany({
        where: {
          subjectId: id,
          OR: [
            { status: "SCHEDULED" },
            { status: "DRAFT", startsAt: { not: null } },
          ],
        },
        select: {
          id: true,
          status: true,
          startsAt: true,
          expiresAt: true,
          config: { select: { durationMinutes: true, allowLate: true, lateAfterMinutes: true } },
        },
      });
      if (plannedSessions.length > 0) {
        const newWindows = getSubjectLessonWindows(candidate);
        for (const session of plannedSessions) {
          if (!session.startsAt) continue;
          if (session.status === "SCHEDULED") {
            const lessonWindow = newWindows.find(
              (window) => session.startsAt >= window.startsAt && session.startsAt < window.endsAt,
            );
            if (!lessonWindow || session.expiresAt > lessonWindow.endsAt) {
              throw new Error("Không thể cập nhật lịch môn học vì có phiên điểm danh đã lên lịch nằm ngoài khung giờ học mới");
            }
          } else if (session.status === "DRAFT") {
            const lessonWindow = newWindows.find(
              (window) => session.startsAt >= window.startsAt && session.startsAt < window.endsAt,
            );
            if (!lessonWindow) {
              throw new Error("Không thể cập nhật lịch môn học vì có phiên điểm danh đã gắn buổi học nằm ngoài khung giờ học mới");
            }
            const { onTimeEndsAt, expiresAt: manualWindowEnd } = getAttendanceWindow(
              session.startsAt,
              session.config || {},
            );
            if (onTimeEndsAt > lessonWindow.endsAt || manualWindowEnd > lessonWindow.endsAt) {
              throw new Error("Không thể cập nhật lịch môn học vì có phiên điểm danh đã gắn buổi học vượt quá khung giờ học mới");
            }
          }
        }
      }
    }

    if (teacherId !== undefined && primaryTeacherId !== null && teacherId !== primaryTeacherId) {
      await assertTeachersRemovableFromSessions(tx, {
        classId: current.classId,
        subjectId: id,
        teacherIds: [primaryTeacherId],
      });
    }

    const updated = await tx.subject.update({
      where: { id },
      data: {
        ...subjectData,
        ...(subjectData.weekRanges !== undefined ? { weekRanges: candidate.weekRanges === null ? Prisma.DbNull : candidate.weekRanges } : {}),
        ...(classId !== undefined ? { classId } : {}),
        ...(classCode !== undefined ? { classCode } : {}),
      },
    });

    if (classCode !== undefined && current.classId && classCode !== current.classCode) {
      if (typeof tx.class?.findFirst === "function") {
        const duplicateClass = await tx.class.findFirst({
          where: { code: classCode, NOT: { id: current.classId } },
          select: { id: true },
        });
        if (duplicateClass) {
          throw new Error("Mã lớp đã tồn tại");
        }
      }
      await tx.class.update({ where: { id: current.classId }, data: { code: classCode } });
    }

    if (teacherId !== undefined) {
      if (primaryTeacherId !== null && teacherId !== primaryTeacherId) {
        await tx.subjectMember.deleteMany({
          where: { subjectId: id, userId: primaryTeacherId },
        });
        if (current.classId && typeof tx.classMember?.deleteMany === "function") {
          await tx.classMember.deleteMany({
            where: { classId: current.classId, userId: primaryTeacherId },
          });
        }
      }
      if (teacherId !== null) {
        if (typeof tx.subjectMember.createMany === "function") {
          await tx.subjectMember.createMany({
            data: [{ subjectId: id, userId: teacherId }],
            skipDuplicates: true,
          });
        } else {
          await tx.subjectMember.create({ data: { subjectId: id, userId: teacherId } });
        }
        if (updated.classId) {
          await addScheduleClassMembers(tx, updated.classId, [teacherId]);
        }
      }
    }

    if (studentIds !== undefined) {
      const nextStudentIds = [...new Set(studentIds.filter(Boolean))];
      const removedStudentIds = currentStudentIds.filter((userId) => !nextStudentIds.includes(userId));

      await tx.subjectMember.deleteMany({
        where: { subjectId: id, user: { role: "STUDENT" } },
      });
      if (nextStudentIds.length > 0) {
        await tx.subjectMember.createMany({
          data: nextStudentIds.map((userId) => ({ subjectId: id, userId })),
          skipDuplicates: true,
        });
      }
      if (updated.classId) {
        if (removedStudentIds.length > 0 && updated.classId === current.classId) {
          if (typeof tx.classMember?.deleteMany === "function") {
            await tx.classMember.deleteMany({
              where: { classId: updated.classId, userId: { in: removedStudentIds } },
            });
          }
          await cleanupRemovedStudentsFromClass(tx, updated.classId, removedStudentIds);
        }
        if (nextStudentIds.length > 0) {
          await addScheduleClassMembers(tx, updated.classId, nextStudentIds);
        }
      }
    }

    if (classId !== undefined && classId !== null && classId !== current.classId && typeof tx.subjectMember?.findMany === "function") {
      const subjectMembers = await tx.subjectMember.findMany({
        where: { subjectId: id },
        select: { userId: true },
      });
      await addScheduleClassMembers(tx, updated.classId, subjectMembers.map((member) => member.userId));
    }

    return updated;
  }, { maxWait: 10_000, timeout: 30_000 });
};

export const updateSubject = createSubjectUpdater();

export const createSubjectDeleter = ({ database = prisma } = {}) => async (id) => {
  return database.$transaction(async (tx) => {
    await lockSubjectSchedule(tx);
    const subject = await tx.subject.findUnique({
      where: { id },
      select: { id: true, classId: true },
    });
    if (!subject) throw new Error("Subject not found");
    const sessionScopes = [{ subjectId: id }];
    if (subject.classId) sessionScopes.push({ classId: subject.classId });
    const blockingSessionCount = await tx.attendanceSession.count({
      where: {
        OR: sessionScopes,
        status: { in: ["DRAFT", "SCHEDULED", "ACTIVE"] },
      },
    });
    if (blockingSessionCount > 0) {
      throw new Error("Không thể xóa môn học đang có phiên điểm danh chưa kết thúc");
    }

    if (subject.classId) {
      const anySessionCount = await tx.attendanceSession.count({
        where: { OR: sessionScopes },
      });
      if (anySessionCount > 0) {
        throw new Error("Không thể xóa lịch học vì lớp học gắn kèm đã có dữ liệu điểm danh");
      }

      if (typeof tx.post?.findMany === "function") {
        const posts = await tx.post.findMany({
          where: { classId: subject.classId },
          select: {
            id: true,
            comments: { select: { id: true } },
            submissions: { select: { id: true } },
          },
        });
        const postIds = posts.map((post) => post.id);
        const commentIds = posts.flatMap((post) => post.comments.map((comment) => comment.id));
        const submissionIds = posts.flatMap((post) => post.submissions.map((submission) => submission.id));
        if (postIds.length > 0) {
          const attachmentFilters = [{ postId: { in: postIds } }];
          if (commentIds.length > 0) attachmentFilters.push({ commentId: { in: commentIds } });
          if (submissionIds.length > 0) attachmentFilters.push({ submissionId: { in: submissionIds } });
          await tx.attachment.deleteMany({ where: { OR: attachmentFilters } });
          await tx.comment.deleteMany({ where: { postId: { in: postIds } } });
          await tx.submission.deleteMany({ where: { postId: { in: postIds } } });
          await tx.post.deleteMany({ where: { id: { in: postIds } } });
        }
      }
    }

    const deleted = await tx.subject.delete({ where: { id } });
    if (subject.classId && typeof tx.class?.delete === "function") {
      await tx.class.delete({ where: { id: subject.classId } });
    }
    return deleted;
  }, { maxWait: 10_000, timeout: 30_000 });
};

export const deleteSubject = createSubjectDeleter();
