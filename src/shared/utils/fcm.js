import { getFirebaseAdmin } from '../../config/firebase.js';
import prisma from '../../config/prisma.js';
import { NOTIFICATION_CATEGORIES, SOCKET_PAYLOAD_TYPES } from '../constants/notification.constants.js';

const copyScalarFields = (source, target, fields) => {
  fields.forEach((field) => {
    if (source[field] !== null && source[field] !== undefined) {
      target[field] = source[field];
    }
  });
};

/**
 * Maps the generic socket payload to the flat data map expected by Android app
 */
export const mapPayloadToAndroidData = async (payload) => {
  const body = payload.data || {};
  const now = Date.now();
  const data = { createdAt: body.createdAt || payload.createdAt || now };
  if (payload.type === "attendance_config" && payload.event === "session_config_changed") {
    const config = body.config || {};
    Object.assign(data, {
      notificationId: body.notificationId || `attendance-config:${body.sessionId}:${body.updatedAt || now}`,
      type: NOTIFICATION_CATEGORIES.ATTENDANCE,
      notificationKind: "SESSION_CONFIG_UPDATED",
      title: body.title || "",
      content: body.content || "",
      createdAt: body.updatedAt || data.createdAt,
    });
    copyScalarFields(body, data, [
      "sessionId", "sessionCode", "sessionStatus", "classId", "className", "classCode",
      "subjectId", "subjectName", "startsAt", "expiresAt", "updatedAt",
    ]);
    copyScalarFields(config, data, [
      "requireBle", "requireFace", "faceLivenessRequired", "allowLate", "allowManualReview",
      "allowOfflineAttempt", "lateAfterMinutes", "maxAttemptSeconds", "bleRssiThreshold",
      "bleMinScanCount", "bleScanDurationSeconds", "durationMinutes", "teacherReminderMinutes",
      "faceSimilarityThreshold", "faceLivenessChallengeSeconds",
    ]);
    data.configUpdatedAt = body.updatedAt || now;
  } else if (payload.type === "chat" && ["new_message", "message_received"].includes(payload.event)) {
    Object.assign(data, {
      notificationId: `message:${body.id}`, type: NOTIFICATION_CATEGORIES.MESSAGE,
      title: body.sender?.name || "Tin nhắn mới",
      content: body.content?.trim() || "Đã gửi tệp đính kèm",
      avatar: body.sender?.avatar || "", senderId: body.senderId,
      conversationId: body.conversationId,
    });
  } else if (["post", "assignment", "comment"].includes(payload.type)
      && ["post_created", "post_updated", "assignment_created", "assignment_updated", "comment_added", "comment_updated"].includes(payload.event)) {
    const assignment = payload.type === "assignment";
    Object.assign(data, {
      notificationId: body.notificationId || `${payload.type}:${assignment ? body.assignmentId : body.postId}:${payload.event}:${body.createdAt || ""}`,
      type: assignment ? NOTIFICATION_CATEGORIES.ASSIGNMENT : NOTIFICATION_CATEGORIES.POST,
      title: body.title || (assignment ? "Bài tập mới" : "Bài đăng mới"),
      content: payload.type === "comment"
        ? body.postContentPreview || body.content || body.preview
        : body.content || body.preview || (assignment ? "Mở để xem nội dung và hạn nộp bài tập." : "Mở để xem nội dung bài đăng."),
      avatar: body.avatar || "",
    });
    copyScalarFields(body, data, ["postId", "assignmentId", "classCode", "classId", "authorId", "actorId", "actorName",
      "className", "subjectName", "postTitle", "postContentPreview", "postAuthorName", "commentId", "notificationKind", "action", "eventTime", "attachmentCount", "dueDate"]);
    if (!data.classCode && body.classId) {
      const cls = await prisma.class.findUnique({ where: { id: Number(body.classId) }, select: { code: true } });
      data.classCode = cls?.code || "";
    }
  } else if (payload.type === SOCKET_PAYLOAD_TYPES.NOTIFICATION) {
    Object.assign(data, {
      notificationId: body.id || body.notificationId || `notification:${now}`,
      type: body.notificationType || NOTIFICATION_CATEGORIES.UNIVERSITY,
      title: body.title || "Thông báo mới", content: body.content || "Mở để xem chi tiết.",
    });
    copyScalarFields(body, data, ["assignmentId", "submissionId", "postId", "classId", "classCode", "className", "sessionId", "recordId", "status", "notificationKind", "grade"]);
  } else {
    return null; // Edits, receipts and invalidations are not user notifications.
  }
  if (data.grade !== undefined && data.grade !== null) data.content += `\nĐiểm: ${data.grade}`;
  if (!["post", "comment"].includes(payload.type) && data.classCode && !String(data.content).includes(data.classCode)) {
    data.content = `${data.classCode} · ${data.content}`;
  }
  for (const key of Object.keys(data)) {
    if (data[key] === null || data[key] === undefined) delete data[key];
    else data[key] = String(data[key]);
  }
  delete data.grade;
  data.title = data.title.slice(0, 160);
  data.content = data.content.slice(0, 1400);
  // Keep UTF-8 Vietnamese text within FCM's data message size budget.
  while (Buffer.byteLength(JSON.stringify(data), "utf8") > 3500 && data.content.length > 64) {
    data.content = data.content.slice(0, -64);
  }
  return data;
};

/**
 * Sends an FCM push notification to a user's devices
 * @param {number} userId - The ID of the user to send the notification to
 * @param {object} payload - The JSON payload representing the event
 */
export const sendPushNotification = async (userId, payload) => {
  const admin = getFirebaseAdmin();
  if (!admin) {
    // Firebase not configured, silently skip
    return;
  }

  try {
    // Find all device tokens for the user
    const deviceTokens = await prisma.deviceToken.findMany({
      where: { userId: Number(userId) },
      select: { token: true }
    });

    if (!deviceTokens || deviceTokens.length === 0) {
      return; // No devices registered
    }

    const tokens = deviceTokens.map(dt => dt.token);

    // Build the data payload required by the Android app
    const fcmData = await mapPayloadToAndroidData(payload);
    if (!fcmData) return;

    const message = {
      data: fcmData,
      android: { priority: "high" },
      tokens: tokens, // Multicast message
    };

    // Note: We deliberately omit the "notification" block here.
    // Data-only messages let Android persist notifications and build the same UI
    // in foreground and background when FCM delivers the message.

    // Send the message
    const response = await admin.messaging().sendEachForMulticast(message);

    // Clean up invalid tokens (e.g. uninstalled app)
    const invalidTokens = [];
    response.responses.forEach((resp, idx) => {
      if (!resp.success) {
        const errCode = resp.error?.code;
        if (
          errCode === 'messaging/invalid-registration-token' ||
          errCode === 'messaging/registration-token-not-registered'
        ) {
          invalidTokens.push(tokens[idx]);
        }
      }
    });

    if (invalidTokens.length > 0) {
      await prisma.deviceToken.deleteMany({
        where: { token: { in: invalidTokens } }
      });
      console.log(`Cleaned up ${invalidTokens.length} invalid FCM tokens for user ${userId}`);
    }

  } catch (error) {
    console.error(`Failed to send push notification to user ${userId}:`, error);
  }
};

/**
 * Sends an FCM push notification to multiple users
 * @param {number[]} userIds - Array of user IDs
 * @param {object} payload - The JSON payload
 */
export const sendPushNotificationToUsers = async (userIds, payload) => {
  const admin = getFirebaseAdmin();
  if (!admin) return false;
  if (!userIds || userIds.length === 0) return true;

  try {
    const deviceTokens = await prisma.deviceToken.findMany({
      where: { userId: { in: userIds.map(Number) } },
      select: { token: true }
    });

    if (!deviceTokens || deviceTokens.length === 0) return true;

    const tokens = deviceTokens.map(dt => dt.token);

    const fcmData = await mapPayloadToAndroidData(payload);
    if (!fcmData) return true;
    const invalidTokens = [];
    for (let offset = 0; offset < tokens.length; offset += 500) {
      const tokenBatch = tokens.slice(offset, offset + 500);
      const response = await admin.messaging().sendEachForMulticast({
        data: fcmData,
        android: { priority: "high" },
        tokens: tokenBatch,
      });

      response.responses.forEach((resp, idx) => {
        if (!resp.success) {
          const errCode = resp.error?.code;
          if (
            errCode === 'messaging/invalid-registration-token' ||
            errCode === 'messaging/registration-token-not-registered'
          ) {
            invalidTokens.push(tokenBatch[idx]);
          }
        }
      });
    }

    if (invalidTokens.length > 0) {
      await prisma.deviceToken.deleteMany({
        where: { token: { in: invalidTokens } }
      });
    }
    return true;
  } catch (error) {
    console.error(`Failed to send multicast push notification:`, error);
    return false;
  }
};
