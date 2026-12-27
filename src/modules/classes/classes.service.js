import * as repo from "./classes.repository.js";
import prisma from "../../config/prisma.js";
import { getSubjectLessonWindows } from "../attendance/attendance.session-timing.js";
import { assertTeacherScheduleAvailable, lockSubjectSchedule } from "../schedule/teacher-schedule-conflict.js";
import { getIO } from "../../realtime/gateway/index.js";
import { SOCKET_EVENTS } from "../../realtime/events/index.js";
import { createSocketPayload } from "../../realtime/events/payload.js";
import { sendPushNotification, sendPushNotificationToUsers } from "../../shared/utils/fcm.js";
import { publishClassContent } from "./class-content-notifications.js";
import { canDeletePost } from "./post-permissions.js";
import {
  cleanupUnreferencedCloudinaryAttachments,
  normalizePostAttachments,
} from "./post-attachment-cleanup.js";

const getClassMember = (userId, classId) => prisma.classMember.findUnique({
  where: { userId_classId: { userId, classId } },
  include: { user: true },
});

const assertClassMember = async (user, classId) => {
  if (user.role === "ADMIN") return null;

  const member = await getClassMember(user.id, classId);
  if (!member) throw new Error("You are not a member of this class");
  return member;
};

const assertClassTeacher = async (user, classId) => {
  if (user.role === "ADMIN") return null;

  const member = await getClassMember(user.id, classId);
  if (!member || member.user.role !== "TEACHER") {
    throw new Error("Only a class teacher or admin can perform this action");
  }
  return member;
};

export const getClassDetails = async (classCode, user) => {
  const classObj = await repo.findClassByCode(classCode);
  if (!classObj) throw new Error("Class not found");
  await assertClassMember(user, classObj.id);
  const classData = await repo.findClassWithPosts(classObj.id);
  if (!classData) throw new Error("Class details not found");

  return {
    id: classData.id.toString(),
    name: classData.name,
    posts: classData.posts.map((post) => ({
      id: post.id,
      title: post.title,
      content: post.content,
      type: post.type,
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      dueDate: post.dueDate,
      classId: post.classId,
      author: {
        id: post.author.id,
        name: post.author.name,
        avatar: post.author.avatar || "",
        email: post.author.email,
        role: post.author.role,
      },
      attachments: post.attachments,
      comments: post.comments || [],
    })),
  };
};

export const getClassPostPage = async (classCode, user, page = 1, limit = 20) => {
  const classObj = await repo.findClassByCode(classCode);
  if (!classObj) throw new Error("Class not found");
  await assertClassMember(user, classObj.id);

  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
  const result = await repo.findClassPostPage(classObj.id, safePage, safeLimit);
  return {
    posts: result.posts.map((post) => ({
      id: post.id,
      title: post.title,
      content: post.content,
      type: post.type,
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      dueDate: post.dueDate,
      classId: post.classId,
      author: {
        id: post.author.id,
        name: post.author.name,
        avatar: post.author.avatar || "",
        email: post.author.email,
        role: post.author.role,
      },
      attachments: post.attachments,
      comments: [],
      commentCount: post._count.comments,
    })),
    page: safePage,
    limit: safeLimit,
    total: result.total,
    totalPages: Math.ceil(result.total / safeLimit),
  };
};

export const getPostById = async (postId, userId) => {
  const post = await repo.findPostById(postId);
  if (!post) throw new Error("Post not found");

  const isMember = await repo.checkClassMembership(userId, post.classId);
  if (!isMember) {
    throw new Error("You are not a member of this class");
  }

  return {
    id: post.id,
    title: post.title,
    content: post.content,
    type: post.type,
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
    dueDate: post.dueDate,
    classId: post.classId,
    author: {
      id: post.author.id,
      name: post.author.name,
      avatar: post.author.avatar || "",
      email: post.author.email,
      role: post.author.role,
    },
    attachments: post.attachments,
    comments: post.comments || [],
  };
};

export const createPost = async (data, user) => {
  const classExists = await repo.findClassByCode(data.classCode);
  if (!classExists) throw new Error("Class not found");
  await assertClassMember(user, classExists.id);
  if (!["ANNOUNCEMENT", "ASSIGNMENT"].includes(data.type)) {
    throw new Error("Invalid post type");
  }
  if (data.type === "ASSIGNMENT" && !data.dueDate) {
    throw new Error("Due date is required for assignments");
  }

  if (data.type === "ASSIGNMENT" && !["TEACHER", "ADMIN"].includes(user.role)) {
    throw new Error("Only a teacher or admin can create an assignment");
  }

  const postData = { ...data, classId: classExists.id };
  delete postData.classCode;

  const post = await repo.createPost(user.id, postData);

  await publishClassContent({ post, actor: user, action: "created" });

  return post;
};

export const updatePost = async (postId, data, user) => {
  const post = await repo.findPostById(postId);
  if (!post) throw new Error("Post not found");
  await assertClassMember(user, post.classId);

  if (post.authorId !== user.id && user.role !== "ADMIN") {
    throw new Error("Permission denied to update this post");
  }

  const updateData = {};
  if (data.title !== undefined) {
    if (!data.title?.trim()) throw new Error("Title is required");
    updateData.title = data.title.trim();
  }
  if (data.content !== undefined) {
    if (!data.content?.trim()) throw new Error("Content is required");
    updateData.content = data.content.trim();
  }
  if (data.type !== undefined) {
    if (!["ANNOUNCEMENT", "ASSIGNMENT"].includes(data.type)) {
      throw new Error("Invalid post type");
    }
    if (data.type !== post.type) {
      throw new Error("Post type cannot be changed");
    }
    updateData.type = data.type;
  }
  if (data.dueDate !== undefined) {
    const parsedDueDate = data.dueDate ? new Date(data.dueDate) : null;
    if (parsedDueDate && Number.isNaN(parsedDueDate.getTime())) {
      throw new Error("Invalid dueDate");
    }
    updateData.dueDate = parsedDueDate;
  }
  if (post.type === "ASSIGNMENT" && !["TEACHER", "ADMIN"].includes(user.role)) {
    throw new Error("Only a teacher or admin can update an assignment");
  }

  let removedAttachmentUrls = [];
  if (data.attachments !== undefined) {
    const normalizedAttachments = normalizePostAttachments(data.attachments);
    updateData.attachments = normalizedAttachments;
    const incomingUrls = new Set(normalizedAttachments.map((att) => att.url));
    removedAttachmentUrls = (post.attachments || [])
      .filter((att) => att?.url && !incomingUrls.has(att.url))
      .map((att) => att.url);
  }

  const updatedPost = await repo.updatePost(postId, updateData);

  if (removedAttachmentUrls.length > 0) {
    await cleanupUnreferencedCloudinaryAttachments(removedAttachmentUrls);
  }

  await publishClassContent({ post: updatedPost, actor: user, action: "updated" });

  return updatedPost;
};

export const deletePost = async (postId, user) => {
  const post = await repo.findPostById(postId);
  if (!post) throw new Error("Post not found");
  const member = await assertClassMember(user, post.classId);

  if (!canDeletePost(user, post, member)) {
    throw new Error("Permission denied to delete this post");
  }

  const { deletedAttachmentUrls } = await repo.deletePost(postId);

  if (deletedAttachmentUrls.length > 0) {
    await cleanupUnreferencedCloudinaryAttachments(deletedAttachmentUrls);
  }

  try {
    const io = getIO();
    const eventName = post.type === "ASSIGNMENT" ? SOCKET_EVENTS.ASSIGNMENT_DELETED : SOCKET_EVENTS.POST_DELETED;
    const payload = createSocketPayload(post.type === "ASSIGNMENT" ? "assignment" : "post", eventName, {
        postId: postId.toString(),
        assignmentId: post.type === "ASSIGNMENT" ? postId.toString() : undefined,
        classId: post.classId.toString(),
        classCode: post.class.code,
        action: "deleted",
        type: post.type === "ASSIGNMENT" ? "DELETE_ASSIGNMENT" : "DELETE_POST"
    });
    io.to(`class:${post.classId}`).emit(eventName, payload);
  } catch (err) {
    console.error("Socket error on deletePost:", err);
  }

  return { message: "Post deleted successfully" };
};

export const createComment = async (postId, user, content, attachments) => {
  const post = await repo.findPostById(postId);
  if (!post) throw new Error("Post not found");

  const isMember = await repo.checkClassMembership(user.id, post.classId);
  if (!isMember) throw new Error("You are not a member of this class");

  const comment = await repo.createComment(user.id, postId, content, attachments);

  await publishClassContent({ post, comment, actor: user, action: "created" });

  return comment;
};

export const updateComment = async (postId, commentId, user, content) => {
  const comment = await repo.findCommentById(commentId);
  if (!comment || comment.postId !== postId) throw new Error("Comment not found in this post");
  await assertClassMember(user, comment.post.classId);
  if (comment.authorId !== user.id && user.role !== "ADMIN") {
    throw new Error("Permission denied to edit this comment");
  }

  const updated = await repo.updateComment(commentId, content);
  await publishClassContent({ post: comment.post, comment: updated, actor: user, action: "updated" });
  return updated;
};

export const deleteComment = async (postId, commentId, user) => {
  const comment = await repo.findCommentById(commentId);
  if (!comment || comment.postId !== postId) throw new Error("Comment not found in this post");
  await assertClassMember(user, comment.post.classId);

  if (comment.authorId !== user.id && user.role !== "ADMIN") {
    throw new Error("Permission denied to delete this comment");
  }

  await repo.deleteComment(commentId);

  try {
    const io = getIO();
    const payload = createSocketPayload("comment", SOCKET_EVENTS.COMMENT_DELETED, {
        commentId: commentId.toString(),
        postId: comment.postId.toString(),
        classId: comment.post.classId.toString(),
        classCode: comment.post.class.code,
        action: "deleted",
    });
    io.to(`class:${comment.post.classId}`).emit(SOCKET_EVENTS.COMMENT_DELETED, payload);
  } catch (err) {
    console.error("Socket error on deleteComment:", err);
  }

  return { message: "Comment deleted successfully" };
};

export const getAssignmentStats = async (postId, classCode, user) => {
  const classObj = await repo.findClassByCode(classCode);
  if (!classObj) throw new Error("Class not found");
  const classId = classObj.id;
  await assertClassTeacher(user, classId);

  const post = await prisma.post.findFirst({ where: { id: postId, classId, type: "ASSIGNMENT" } });
  if (!post) throw new Error("Assignment not found in this class");

  const [totalStudents, submittedCount, lateCount] = await Promise.all([
    prisma.classMember.count({
      where: { classId, user: { role: "STUDENT" } },
    }),
    prisma.submission.count({
      where: { postId, status: { in: ["SUBMITTED", "LATE", "GRADED"] } },
    }),
    prisma.submission.count({
      where: { postId, status: "LATE" },
    }),
  ]);

  return {
    totalStudents,
    submittedCount,
    notSubmittedCount: Math.max(0, totalStudents - submittedCount),
    lateCount,
  };
};

export const getAssignments = async (classCode, page, limit, user) => {
  const classExists = await repo.findClassByCode(classCode);
  if (!classExists) throw new Error("Class not found");
  await assertClassMember(user, classExists.id);

  return repo.findAssignmentsByClass(classExists.id, page, limit);
};

export const createClass = async (data, user) => {
  const semester = await prisma.semester.findUnique({ where: { id: data.semesterId }, select: { id: true } });
  if (!semester) throw new Error("Semester not found");
  let code = String(data.code ?? "").trim();
  if (!code) {
    code = await generateUniqueClassCode();
  } else {
    const exists = await prisma.class.findUnique({ where: { code } });
    if (exists) {
      throw new Error("Class code already exists");
    }
  }

  // A schedule code can represent several meeting rows for the same class.
  const scheduleSubjects = await prisma.subject.findMany({
    where: { classCode: code, semesterId: data.semesterId },
    include: { members: true },
    orderBy: { id: "asc" },
  });
  const assignedScheduleSubjects = user?.role === "TEACHER"
    ? scheduleSubjects.filter((item) => item.members.some((member) => member.userId === user.id))
    : scheduleSubjects;

  if (user?.role === "TEACHER" && scheduleSubjects.length > 0 && assignedScheduleSubjects.length === 0) {
    throw new Error("You can only create a class from a schedule assigned to you");
  }

  if (assignedScheduleSubjects.some((item) => item.classId)) {
    throw new Error("This subject already has an associated class");
  }
  const subject = assignedScheduleSubjects[0];

  const { code: _code, ...restData } = data; // Remove code from data to avoid conflict if any

  // Prepare members for the Class
  // Add the creator and every member from the matching assigned schedule rows.
  const memberIds = new Set(user ? [user.id] : []);
  assignedScheduleSubjects.forEach((item) => item.members.forEach((member) => memberIds.add(member.userId)));
  const membersToCreate = [...memberIds].map((userId) => ({ userId }));

  const newClass = await prisma.$transaction(async (tx) => {
    const createdClass = await tx.class.create({
      data: {
        ...restData,
        code,
        members: membersToCreate.length > 0 ? { create: membersToCreate } : undefined,
      },
    });
    if (subject) {
      await tx.subject.update({ where: { id: subject.id }, data: { classId: createdClass.id } });
    }
    return createdClass;
  });

  return newClass;
};

const generateUniqueClassCode = async () => {
  let code;
  let exists = true;

  while (exists) {
    code = Math.floor(100000 + Math.random() * 900000).toString();

    const found = await prisma.class.findUnique({
      where: { code },
    });

    if (!found) exists = false;
  }

  return code;
};

export const getClassMembers = async (classCode, user) => {
  const classExists = await repo.findClassByCode(classCode);
  if (!classExists) throw new Error("Class not found");
  await assertClassMember(user, classExists.id);

  const members = await repo.findClassMembers(classExists.id);

  return members.map((m) => ({
    id: m.user.id,
    name: m.user.name,
    email: m.user.email,
    avatar: m.user.avatar,
    role: m.user.role,
    joinedAt: m.joinedAt,
  }));
};

export const getClassRosterPage = async (classCode, user, page = 1, limit = 20, search = "") => {
  const classExists = await repo.findClassByCode(classCode);
  if (!classExists) throw new Error("Class not found");
  await assertClassMember(user, classExists.id);
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
  const result = await repo.getClassRosterPage(classExists.id, safePage, safeLimit, search);
  return {
    ...result,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.ceil(result.total / safeLimit),
  };
};

export const createGetMyClasses = ({
  findClassesByUserId = repo.findClassesByUserId,
  countPendingAttendanceReviewsByClassIds = repo.countPendingAttendanceReviewsByClassIds,
} = {}) => async (userId, semesterId) => {
  const memberships = await findClassesByUserId(userId, semesterId);
  const classIds = [...new Set(memberships.map((m) => m.class?.id).filter((id) => Number.isInteger(id)))];
  const reviewCountsByClass = await countPendingAttendanceReviewsByClassIds(classIds);

  return memberships.map((m) => {
    const {
      members,
      subject,
      semester,
      leaveRequests,
      ...classData
    } = m.class;
    const activeMembers = (members || []).filter((member) => member.status === "ACTIVE");
    const studentCount = activeMembers.filter((member) => member.user?.role === "STUDENT").length;
    return {
      ...classData,
      membersCount: members ? members.length : 0,
      studentCount,
      subjectId: subject?.id || null,
      semesterId: m.class.semesterId,
      subjectName: subject?.title || null,
      subjectSessionCount: countSubjectTeachingWeeks(subject, semester),
      subjectStartTime: subject?.startTime || null,
      subjectEndTime: subject?.endTime || null,
      pendingAttendanceReviewCount: reviewCountsByClass.get(classData.id) || 0,
      pendingLeaveRequestCount: leaveRequests ? leaveRequests.length : 0,
      joinedAt: m.joinedAt,
    };
  });
};

export const getMyClasses = createGetMyClasses();

const countSubjectTeachingWeeks = (subject, semester) => {
  return getSubjectLessonWindows({ ...subject, semester }).length;
};

export const getStudentClassesBySemester = async (userId, semesterId) => {
  const [semester, memberships] = await repo.findStudentClassesBySemester(userId, semesterId);
  if (!semester) {
    const error = new Error("Semester not found");
    error.statusCode = 404;
    throw error;
  }

  return {
    semester: {
      id: semester.id,
      semesterName: semester.semesterName,
    },
    classes: memberships.map(({ class: classObj }) => ({
      id: classObj.id,
      name: classObj.name,
      description: classObj.description,
      code: classObj.code,
      subjectName: classObj.subject?.title || null,
      subjectCode: classObj.subject?.subjectCode || null,
      session: classObj.subject?.session || null,
      startTime: classObj.subject?.startTime || null,
      endTime: classObj.subject?.endTime || null,
      location: classObj.subject?.location || null,
      teacherName: classObj.members?.[0]?.user?.name || null,
    })),
  };
};

export const getAllClasses = async (page = 1, limit = 20, search = "") => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const result = await repo.findAllClasses(safePage, safeLimit, search);
  return {
    classes: result.classes.map((classObj) => ({
      id: classObj.id,
      name: classObj.name,
      description: classObj.description,
      code: classObj.code,
      semesterId: classObj.semesterId,
      createdAt: classObj.createdAt,
      updatedAt: classObj.updatedAt,
      members: classObj.members.map((member) => ({ ...member.user, joinedAt: member.joinedAt })),
      membersCount: classObj._count.members,
      postsCount: classObj._count.posts,
      subject: classObj.subject,
    })),
    total: result.total,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.ceil(result.total / safeLimit),
  };
};

export const getAdminClassMembers = async (classId, page = 1, limit = 20, search = "") => {
  if (!(await repo.findClassById(classId))) throw new Error("Class not found");
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
  const result = await repo.getClassMembersPage(classId, safePage, safeLimit, search);
  return {
    ...result,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.ceil(result.total / safeLimit),
  };
};

export const getAvailableClassStudents = async (classId, search = "") => {
  if (!(await repo.findClassById(classId))) throw new Error("Class not found");
  const normalizedSearch = String(search).trim();
  if (normalizedSearch.length < 2) return [];
  return repo.findAvailableClassStudents(classId, normalizedSearch);
};

export const updateClass = async (classId, data, user) => {
  const classObj = await repo.findClassForAdmin(classId);
  if (!classObj) throw new Error("Class not found");
  if (user.role !== "ADMIN") await assertClassTeacher(user, classId);

  const updateData = {};
  if (data.name !== undefined) {
    updateData.name = String(data.name).trim();
    if (!updateData.name) throw new Error("Class name is required");
  }
  if (data.description !== undefined) updateData.description = String(data.description).trim() || null;
  if (data.semesterId !== undefined) {
    const semesterId = Number(data.semesterId);
    if (!Number.isSafeInteger(semesterId) || semesterId <= 0) throw new Error("Invalid semester ID");
    const semester = await prisma.semester.findUnique({ where: { id: semesterId }, select: { id: true } });
    if (!semester) throw new Error("Semester not found");
    if (classObj.subject && classObj.subject.semesterId !== semesterId) {
      throw new Error("Class semester must match its linked subject");
    }
    updateData.semesterId = semesterId;
  }
  if (data.code !== undefined) {
    updateData.code = String(data.code).trim();
    if (!updateData.code) throw new Error("Class code is required");
    const duplicate = await prisma.class.findFirst({ where: { code: updateData.code, NOT: { id: classId } } });
    if (duplicate) throw new Error("Class code already exists");
  }

  const hasTeacherChange = Object.prototype.hasOwnProperty.call(data, "teacherId");
  if (hasTeacherChange && user.role !== "ADMIN") throw new Error("Only admin can reassign a class teacher");
  let teacherId = null;
  if (hasTeacherChange && data.teacherId !== null && data.teacherId !== undefined) {
    teacherId = Number(data.teacherId);
    if (!Number.isInteger(teacherId)) throw new Error("Invalid teacher ID");
    const teacher = await prisma.user.findUnique({ where: { id: teacherId }, select: { id: true, role: true } });
    if (!teacher || teacher.role !== "TEACHER") throw new Error("Assigned user must be a teacher");
  }

  return prisma.$transaction(async (tx) => {
    if (hasTeacherChange) {
      await lockSubjectSchedule(tx);
      if (teacherId !== null && classObj.subject) {
        const subject = await tx.subject.findUnique({
          where: { id: classObj.subject.id },
          include: { semester: true },
        });
        if (!subject) throw new Error("Subject not found");
        await assertTeacherScheduleAvailable(tx, teacherId, subject, subject.id);
      }
    }
    const updated = Object.keys(updateData).length > 0
      ? await tx.class.update({ where: { id: classId }, data: updateData })
      : classObj;

    if (updateData.code !== undefined) {
      await tx.subject.updateMany({ where: { classId }, data: { classCode: updateData.code } });
    }

    // Older classes may already have the same class code and semester as a
    // schedule, but still be missing the Subject.classId relation. Resolve
    // that relation when the class is edited so sessions can load the schedule.
    const scheduleIdentifiersWereSubmitted =
      Object.prototype.hasOwnProperty.call(data, "code") ||
      Object.prototype.hasOwnProperty.call(data, "semesterId");
    if (!classObj.subject && updated.semesterId != null && scheduleIdentifiersWereSubmitted) {
      await lockSubjectSchedule(tx);
      const scheduleSubjects = await tx.subject.findMany({
        where: { classCode: updated.code, semesterId: updated.semesterId },
        include: { members: { select: { userId: true } } },
        orderBy: { id: "asc" },
      });
      const assignedScheduleSubjects = user.role === "TEACHER"
        ? scheduleSubjects.filter((subject) => subject.members.some((member) => member.userId === user.id))
        : scheduleSubjects;

      if (user.role === "TEACHER" && scheduleSubjects.length > 0 && assignedScheduleSubjects.length === 0) {
        throw new Error("You can only link a class to a schedule assigned to you");
      }
      if (assignedScheduleSubjects.some((subject) => subject.classId)) {
        throw new Error("This subject already has an associated class");
      }

      const subjectToLink = assignedScheduleSubjects[0];
      if (subjectToLink) {
        await tx.subject.update({ where: { id: subjectToLink.id }, data: { classId } });

        const memberIds = [...new Set(assignedScheduleSubjects.flatMap(
          (subject) => subject.members.map((member) => member.userId),
        ))];
        if (memberIds.length > 0) {
          await tx.classMember.createMany({
            data: memberIds.map((userId) => ({ classId, userId })),
            skipDuplicates: true,
          });
          await tx.classMember.updateMany({
            where: { classId, userId: { in: memberIds } },
            data: { status: "ACTIVE", leftAt: null },
          });
        }
      }
    }

    if (hasTeacherChange) {
      const currentTeachers = await tx.classMember.findMany({
        where: { classId },
        include: { user: { select: { id: true, role: true } } },
      });
      const removeIds = currentTeachers
      .filter((member) => member.user.role === "TEACHER")
        // .filter((member) => member.user.role === "TEACHER" && member.user.id !== teacherId)
        .map((member) => member.userId);
      if (removeIds.length > 0) {
        await tx.classMember.deleteMany({ where: { classId, userId: { in: removeIds } } });
      }
      if (teacherId !== null) {
        await tx.classMember.createMany({
          data: [{ classId, userId: teacherId }],
          skipDuplicates: true,
        });
      }
      if (classObj.subject) {
        await tx.subjectMember.deleteMany({ where: { subjectId: classObj.subject.id, user: { role: "TEACHER" } } });
        if (teacherId !== null) await tx.subjectMember.create({ data: { subjectId: classObj.subject.id, userId: teacherId } });
      }
    }
    return updated;
  }, { maxWait: 10_000, timeout: 30_000 });
};

const assertClassSemesterNotEnded = (classObj, now = new Date(), message = "Cannot join a class in a semester that has already ended") => {
  const semesterEnd = classObj?.semester?.endDate || classObj?.subject?.semester?.endDate;
  if (semesterEnd && new Date(semesterEnd) <= now) {
    throw new Error(message);
  }
};

export const createManageClassMembers = ({
  database = prisma,
  findClassForAdmin = repo.findClassForAdmin,
  checkTeacherSchedule = assertTeacherScheduleAvailable,
  lockSchedule = lockSubjectSchedule,
} = {}) => async (classId, data) => {
  const classObj = await findClassForAdmin(classId);
  if (!classObj) throw new Error("Class not found");

  const rawAddUserIds = (data.addUserIds || []).map(Number);
  const rawRemoveUserIds = (data.removeUserIds || []).map(Number);
  if (data.userId !== undefined) {
    const userId = Number(data.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("Invalid user ID");
    if (data.action === "add") rawAddUserIds.push(userId);
    if (data.action === "remove") rawRemoveUserIds.push(userId);
  }
  const addUserIds = [...new Set(rawAddUserIds)];
  const removeUserIds = [...new Set(rawRemoveUserIds)];
  if (
    addUserIds.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
    removeUserIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
  ) {
    throw new Error("Invalid user ID");
  }

  const userIds = [...new Set([...addUserIds, ...removeUserIds])];
  const users = userIds.length > 0
    ? await database.user.findMany({ where: { id: { in: userIds } }, select: { id: true, role: true } })
    : [];
  if (users.length !== userIds.length) throw new Error("One or more users were not found");

  const roleByUserId = new Map(users.map((u) => [u.id, u.role]));
  const addedTeacherIds = addUserIds.filter((id) => roleByUserId.get(id) === "TEACHER");

  return database.$transaction(async (tx) => {
    let removedCount = 0;
    let addedCount = 0;

    if (classObj.subject && addedTeacherIds.length > 0) {
      await lockSchedule(tx);
      const subject = await tx.subject.findUnique({
        where: { id: classObj.subject.id },
        include: { semester: true },
      });
      if (!subject) throw new Error("Subject not found");
      for (const teacherId of addedTeacherIds) {
        await checkTeacherSchedule(tx, teacherId, subject, subject.id);
      }
    }

    if (removeUserIds.length > 0) {
      const result = await tx.classMember.deleteMany({ where: { classId, userId: { in: removeUserIds } } });
      removedCount = result.count;
      if (classObj.subject) {
        await tx.subjectMember.deleteMany({
          where: { subjectId: classObj.subject.id, userId: { in: removeUserIds } },
        });
      }
    }
    if (addUserIds.length > 0) {
      const result = await tx.classMember.createMany({
        data: addUserIds.map((userId) => ({ classId, userId })),
        skipDuplicates: true,
      });
      addedCount = result.count;
      await tx.classMember.updateMany({
        where: { classId, userId: { in: addUserIds }, status: { not: "ACTIVE" } },
        data: { status: "ACTIVE", leftAt: null },
      });
      if (classObj.subject) {
        await tx.subjectMember.createMany({
          data: addUserIds.map((userId) => ({ subjectId: classObj.subject.id, userId })),
          skipDuplicates: true,
        });
      }
    }
    return { addedCount, removedCount };
  }, { maxWait: 10_000, timeout: 30_000 });
};

export const manageClassMembers = createManageClassMembers();

export const deleteClass = async (classId) => {
  const classObj = await repo.findClassForAdmin(classId);
  if (!classObj) throw new Error("Class not found");
  return repo.deleteClass(classId);
};

export const createJoinClassByCode = ({
  findClassByCodeWithSchedule = repo.findClassByCodeWithSchedule,
  checkClassMembership = repo.checkClassMembership,
  findJoinRequest = repo.findJoinRequest,
  createJoinRequest = repo.createJoinRequest,
  clock = () => new Date(),
} = {}) => async (userId, code) => {
  const classToJoin = await findClassByCodeWithSchedule(code);
  if (!classToJoin) {
    throw new Error("Class not found with the provided code");
  }

  assertClassSemesterNotEnded(classToJoin, clock());

  const isMember = await checkClassMembership(userId, classToJoin.id);
  if (isMember) {
    throw new Error("You are already a member of this class");
  }

  const existingReq = await findJoinRequest(userId, classToJoin.id);
  if (existingReq && existingReq.status === "PENDING") {
    throw new Error("You already have a pending request for this class");
  }

  await createJoinRequest(userId, classToJoin.id);

  try {
    const io = getIO();
    io.to(`class:${classToJoin.id}`).emit(SOCKET_EVENTS.CLASS_JOIN_REQUESTED, createSocketPayload("class", SOCKET_EVENTS.CLASS_JOIN_REQUESTED, {
      classId: classToJoin.id,
      userId,
      action: "requested",
    }));
  } catch (err) {
    console.error("Socket error on joinClassByCode:", err);
  }

  return {
    message: "Successfully sent join request. Please wait for approval.",
    classId: classToJoin.id,
  };
};

export const joinClassByCode = createJoinClassByCode();

export const getJoinRequests = async (user, classCode) => {
  const classObj = await repo.findClassByCode(classCode);
  if (!classObj) throw new Error("Class not found");

  await assertClassTeacher(user, classObj.id);

  return await repo.findJoinRequestsByClass(classObj.id);
};

export const createHandleJoinRequest = ({
  database = prisma,
  findClassByCodeWithSchedule = repo.findClassByCodeWithSchedule,
  findJoinRequestById = repo.findJoinRequestById,
  updateJoinRequestStatus = repo.updateJoinRequestStatus,
  assertTeacher = assertClassTeacher,
  clock = () => new Date(),
} = {}) => async (user, classCode, requestId, status) => {
  const classObj = await findClassByCodeWithSchedule(classCode);
  if (!classObj) throw new Error("Class not found");

  await assertTeacher(user, classObj.id);

  const joinReq = await findJoinRequestById(requestId);
  if (!joinReq || joinReq.classId !== classObj.id) {
    throw new Error("Join request not found");
  }

  if (joinReq.status !== "PENDING") {
    throw new Error("Join request is already handled");
  }

  if (status !== "APPROVED" && status !== "REJECTED") {
    throw new Error("Invalid status");
  }

  if (status === "APPROVED") {
    assertClassSemesterNotEnded(
      classObj,
      clock(),
      "Cannot approve join request for a semester that has already ended",
    );

    const { memberAdded } = await database.$transaction(async (tx) => {
      await tx.classJoinRequest.update({
        where: { id: requestId },
        data: { status: "APPROVED" },
      });

      const existingMember = await tx.classMember.findUnique({
        where: { userId_classId: { userId: joinReq.userId, classId: classObj.id } },
        select: { id: true, status: true },
      });

      let added = false;
      if (!existingMember) {
        await tx.classMember.create({
          data: { userId: joinReq.userId, classId: classObj.id },
        });
        added = true;
      } else if (existingMember.status !== "ACTIVE") {
        await tx.classMember.update({
          where: { userId_classId: { userId: joinReq.userId, classId: classObj.id } },
          data: { status: "ACTIVE", leftAt: null },
        });
        added = true;
      }

      if (classObj.subject) {
        await tx.subjectMember.createMany({
          data: [{ subjectId: classObj.subject.id, userId: joinReq.userId }],
          skipDuplicates: true,
        });
      }

      return { memberAdded: added };
    }, { maxWait: 10_000, timeout: 30_000 });

    if (memberAdded) {
      try {
        const io = getIO();
        io.to(`class:${classObj.id}`).emit(SOCKET_EVENTS.MEMBER_ADDED, createSocketPayload("class", SOCKET_EVENTS.MEMBER_ADDED, {
          classId: classObj.id,
          userId: joinReq.userId,
          action: "member_added",
        }));
        io.to(`user:${joinReq.userId}`).emit(SOCKET_EVENTS.CLASS_JOIN_APPROVED, createSocketPayload("class", SOCKET_EVENTS.CLASS_JOIN_APPROVED, {
          classId: classObj.id,
          action: "approved",
        }));
      } catch (err) {
        console.error("Socket error on member added:", err);
      }
    }
  } else if (status === "REJECTED") {
    await updateJoinRequestStatus(requestId, status);
    try {
      const io = getIO();
      io.to(`user:${joinReq.userId}`).emit(SOCKET_EVENTS.CLASS_JOIN_REJECTED, createSocketPayload("class", SOCKET_EVENTS.CLASS_JOIN_REJECTED, {
        classId: classObj.id,
        action: "rejected",
      }));
    } catch (err) {
      console.error("Socket error on request rejected:", err);
    }
  }

  return { message: `Request has been ${status.toLowerCase()}` };
};

export const handleJoinRequest = createHandleJoinRequest();
