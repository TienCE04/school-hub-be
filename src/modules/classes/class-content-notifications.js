import prisma from "../../config/prisma.js";
import { getIO } from "../../realtime/gateway/index.js";
import { sendPushNotificationToUsers } from "../../shared/utils/fcm.js";
import { createSocketPayload } from "../../realtime/events/payload.js";
import { SOCKET_EVENTS } from "../../realtime/events/index.js";

const iso = value => value ? new Date(value).toISOString() : null;
const preview = value => String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);

export const buildClassContentNotification = ({ post, comment, actor, classInfo, action }) => {
  const isComment = !!comment;
  const assignment = post.type === "ASSIGNMENT";
  const type = isComment ? "comment" : assignment ? "assignment" : "post";
  const event = isComment ? `comment_${action === "created" ? "added" : "updated"}` : `${type}_${action}`;
  const entity = comment || post;
  const eventTime = iso(action === "updated" ? entity.updatedAt : entity.createdAt) || new Date().toISOString();
  const actorName = String(actor.name || "Thành viên").slice(0, 80);
  const verb = isComment ? (action === "updated" ? "đã sửa bình luận" : "đã bình luận")
    : action === "updated" ? "đã cập nhật" : "đã đăng";
  const excerpt = preview(entity.content);
  const postContentPreview = isComment ? preview(post.content) : undefined;
  const postAuthorName = isComment ? String(post.author?.name || "").trim().slice(0, 80) : undefined;
  return createSocketPayload(type, event, {
    notificationId: `${event}:${entity.id}:${eventTime}`,
    notificationKind: event.toUpperCase(), action,
    type: isComment ? event.toUpperCase() : `${action === "created" ? "NEW" : "UPDATE"}_${assignment ? "ASSIGNMENT" : "POST"}`,
    postId: String(post.id), assignmentId: assignment ? String(post.id) : undefined,
    commentId: comment ? String(comment.id) : undefined,
    classId: String(classInfo.id), classCode: classInfo.code, className: String(classInfo.name || "").slice(0, 120),
    subjectName: String(classInfo.subject?.title || "").slice(0, 120),
    actorId: String(actor.id), actorName, authorId: String(actor.id), avatar: actor.avatar || "",
    postTitle: post.title.slice(0, 160), title: `${actorName} ${verb}: ${post.title}`.slice(0, 160),
    postContentPreview, postAuthorName,
    content: assignment
      ? [classInfo.name && `${classInfo.name} (${classInfo.code})`, excerpt].filter(Boolean).join(" · ")
      : excerpt,
    preview: excerpt, attachmentCount: entity.attachments?.length || 0,
    dueDate: iso(post.dueDate), createdAt: eventTime, eventTime,
  });
};

export const createClassContentPublisher = ({ database = prisma, ioProvider = getIO, push = sendPushNotificationToUsers } = {}) =>
  async ({ post, comment, actor, action }) => {
    try {
      const classInfo = await database.class.findUnique({
        where: { id: post.classId }, include: { subject: { select: { title: true } } },
      });
      if (!classInfo) return;
      const actorInfo = actor.name ? actor : await database.user.findUnique({
        where: { id: actor.id }, select: { id: true, name: true, avatar: true },
      });
      const payload = buildClassContentNotification({ post, comment, actor: actorInfo || actor, classInfo, action });
      let io = null;
      try {
        io = ioProvider();
        // Class-room events keep the visible class feed in sync.
        io.to(`class:${post.classId}`).emit(payload.event, payload);
      } catch (error) {
        console.error("Content socket delivery failed:", error.message);
      }
      const members = await database.classMember.findMany({
        where: { classId: post.classId, status: "ACTIVE", userId: { not: actor.id } }, select: { userId: true },
      });
      const recipients = [...new Set(members.map(member => member.userId))];
      const offlineRecipients = [];
      for (const userId of recipients) {
        const connected = io?.sockets?.adapter?.rooms?.get(`user:${userId}`)?.size > 0;
        if (!connected) {
          offlineRecipients.push(userId);
          continue;
        }

        try {
          const notification = createSocketPayload("notification", SOCKET_EVENTS.NOTIFICATION_RECEIVED, {
            ...payload.data,
            id: payload.data.notificationId,
            notificationType: payload.type === "assignment" ? "Assignment" : "Post",
          });
          io.to(`user:${userId}`).emit(SOCKET_EVENTS.NOTIFICATION_RECEIVED, notification);
        } catch (error) {
          console.error(`Content socket notification failed for user ${userId}:`, error.message);
          offlineRecipients.push(userId);
        }
      }

      // Deliver through one transport per recipient to avoid a socket notification
      // and an FCM notification being shown for the same post event.
      if (offlineRecipients.length) await push(offlineRecipients, payload);
      return payload;
    } catch (error) {
      console.error("Content notification delivery failed:", error.message);
    }
  };

export const publishClassContent = createClassContentPublisher();
