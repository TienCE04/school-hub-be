import * as repo from "./classes.repository.js";
import prisma from "../../config/prisma.js";
import { getSubjectLessonWindows } from "../attendance/sessions/attendance.session-timing.js";
import { getIO } from "../../realtime/gateway/index.js";
import { SOCKET_EVENTS } from "../../realtime/events/index.js";
import { createSocketPayload } from "../../realtime/events/payload.js";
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
      _count,
      activeStudentCount,
      ...classData
    } = m.class;
    const activeMembers = (members || []).filter((member) => member.status === "ACTIVE");
    const studentCount = Number.isInteger(activeStudentCount)
      ? activeStudentCount
      : activeMembers.filter((member) => member.user?.role === "STUDENT").length;
    const membersCount = Number.isInteger(_count?.members)
      ? _count.members
      : (members ? members.length : 0);
    const pendingLeaveRequestCount = Number.isInteger(_count?.leaveRequests)
      ? _count.leaveRequests
      : (leaveRequests ? leaveRequests.length : 0);
    return {
      ...classData,
      membersCount,
      studentCount,
      subjectId: subject?.id || null,
      semesterId: m.class.semesterId,
      subjectName: subject?.title || null,
      subjectSessionCount: countSubjectTeachingWeeks(subject, semester),
      subjectStartTime: subject?.startTime || null,
      subjectEndTime: subject?.endTime || null,
      pendingAttendanceReviewCount: reviewCountsByClass.get(classData.id) || 0,
      pendingLeaveRequestCount,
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

export const createUpdateClass = ({
  database = prisma,
  findClassForAdmin = repo.findClassForAdmin,
  assertTeacher = assertClassTeacher,
} = {}) => async (classId, data, user) => {
  const classObj = await findClassForAdmin(classId);
  if (!classObj) throw new Error("Class not found");
  if (user.role !== "ADMIN") await assertTeacher(user, classId);

  const forbiddenMembershipFields = ["teacherId", "studentIds", "addUserIds", "removeUserIds"];
  if (forbiddenMembershipFields.some((field) => Object.prototype.hasOwnProperty.call(data || {}, field))) {
    throw new Error("Chỉ được cập nhật giảng viên hoặc sinh viên tại phần quản lý lịch học");
  }

  const updateData = {};
  if (data.name !== undefined) {
    updateData.name = String(data.name).trim();
    if (!updateData.name) throw new Error("Class name is required");
  }
  if (data.description !== undefined) updateData.description = String(data.description).trim() || null;
  if (data.semesterId !== undefined) {
    const semesterId = Number(data.semesterId);
    if (!Number.isSafeInteger(semesterId) || semesterId <= 0) throw new Error("Invalid semester ID");
    if (semesterId !== classObj.semesterId) {
      if (classObj.subject && classObj.subject.semesterId !== semesterId) {
        throw new Error("Class semester must match its linked subject");
      }
      if (user.role !== "ADMIN") {
        throw new Error("Only admin can change a class semester");
      }
      const semester = await database.semester.findUnique({ where: { id: semesterId }, select: { id: true } });
      if (!semester) throw new Error("Semester not found");
      updateData.semesterId = semesterId;
    }
  }
  if (data.code !== undefined) {
    const nextCode = String(data.code).trim();
    if (!nextCode) throw new Error("Class code is required");
    if (nextCode !== classObj.code) {
      if (user.role !== "ADMIN") {
        throw new Error("Only admin can change a class code");
      }
      const duplicate = await database.class.findFirst({ where: { code: nextCode, NOT: { id: classId } } });
      if (duplicate) throw new Error("Class code already exists");
      updateData.code = nextCode;
    }
  }

  return database.$transaction(async (tx) => {
    const updated = Object.keys(updateData).length > 0
      ? await tx.class.update({ where: { id: classId }, data: updateData })
      : classObj;

    if (updateData.code !== undefined) {
      await tx.subject.updateMany({ where: { classId }, data: { classCode: updateData.code } });
    }

    return updated;
  }, { maxWait: 10_000, timeout: 30_000 });
};

export const updateClass = createUpdateClass();

export const deleteClass = async (classId) => {
  const classObj = await repo.findClassForAdmin(classId);
  if (!classObj) throw new Error("Class not found");
  return repo.deleteClass(classId);
};
