import prisma from "../../config/prisma.js";
import { Prisma } from "@prisma/client";
import { normalizeSubjectWeekRanges } from "./subject-week-ranges.js";
import { assertTeacherScheduleAvailable, lockSubjectSchedule } from "./teacher-schedule-conflict.js";
import { ensureScheduleClass, addScheduleClassMembers } from "./schedule-class.js";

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
      members: { include: { user: { select: { id: true, name: true, email: true, role: true } } } },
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
        members: { where: { user: { role: "TEACHER" } }, select: { userId: true } },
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
    const scheduleChanged = ["startDate", "startTime", "endTime", "weekRanges"]
      .some((field) => subjectData[field] !== undefined);
    const candidate = {
      startDate: subjectData.startDate ?? current.startDate,
      startTime: subjectData.startTime ?? current.startTime,
      endTime: subjectData.endTime ?? current.endTime,
      weekRanges: scheduleChanged || teacherId !== undefined
        ? normalizeSubjectWeekRanges(subjectData.weekRanges === undefined ? current.weekRanges : subjectData.weekRanges,
          current.semester, subjectData.startDate ?? current.startDate)
        : current.weekRanges,
      semester: current.semester,
    };
    if (scheduleChanged || teacherId !== undefined) {
      const teacherIds = teacherId === undefined ? current.members.map((member) => member.userId)
        : teacherId === null ? [] : [teacherId];
      for (const assignedTeacherId of teacherIds) {
        await assertTeacherScheduleAvailable(tx, assignedTeacherId, candidate, id);
      }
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
      await tx.class.update({ where: { id: current.classId }, data: { code: classCode } });
    }

    if (teacherId !== undefined) {
      await tx.subjectMember.deleteMany({
        where: { subjectId: id, user: { role: "TEACHER" } },
      });
      if (teacherId !== null) {
        await tx.subjectMember.create({ data: { subjectId: id, userId: teacherId } });
      }
    }

    if (studentIds !== undefined) {
      await tx.subjectMember.deleteMany({
        where: { subjectId: id, user: { role: "STUDENT" } },
      });
      if (studentIds.length > 0) {
        await tx.subjectMember.createMany({
          data: studentIds.map((userId) => ({ subjectId: id, userId })),
          skipDuplicates: true,
        });
        if (updated.classId) {
          await addScheduleClassMembers(tx, updated.classId, studentIds);
        }
      }
    }

    return updated;
  }, { maxWait: 10_000, timeout: 30_000 });
};

export const updateSubject = createSubjectUpdater();

export const deleteSubject = (id) => {
  return prisma.subject.delete({ where: { id } });
};
