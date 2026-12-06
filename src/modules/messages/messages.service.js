import prisma from "../../config/prisma.js";
import { getIO } from "../../realtime/gateway/index.js";
import { createSocketPayload } from "../../realtime/events/payload.js";
import { sendPushNotification } from "../../shared/utils/fcm.js";
import { deleteCloudinaryAttachment } from "../../config/cloudinary.js";
import { chatError, chatId, messageInclude, toMessageDto } from "./messages.contract.js";

const conversationInclude = { participants: { include: { user: { select: messageInclude.sender.select } } },
  messages: { orderBy: { id: "desc" }, take: 1, include: messageInclude } };
const pageSize = value => { const size = Number(value); if (!Number.isInteger(size) || size < 1 || size > 100) throw chatError("Số lượng phải từ 1 đến 100"); return size; };

export const createMessageService = ({ database = prisma, ioProvider = getIO, push = sendPushNotification,
  deleteAttachment = deleteCloudinaryAttachment } = {}) => {
  const members = async (db, userId, conversationId) => {
    const list = await db.participant.findMany({ where: { conversationId } });
    if (!list.some(p => p.userId === userId)) throw chatError("Forbidden", 403);
    return list;
  };
  const lockConversation = (tx, id) => tx.$queryRaw`SELECT "id" FROM "Conversation" WHERE "id" = ${id} FOR UPDATE`;
  const publish = async (message, participants, event = null) => {
    await Promise.allSettled(participants.map(async participant => {
      const eventName = event || (participant.userId === message.senderId ? "message_sent" : "message_received");
      const payload = createSocketPayload("chat", eventName, toMessageDto(message, participant.userId, participants));
      try { ioProvider().to(`user:${participant.userId}`).emit(eventName, payload); }
      catch (error) { console.error("Chat socket delivery failed:", error.message); }
      if (!event && participant.userId !== message.senderId) {
        try { await push(participant.userId, payload); } catch (error) { console.error("Chat push failed:", error.message); }
      }
    }));
  };
  const privateConversation = async (tx, senderId, receiverId) => {
    receiverId = chatId(receiverId);
    if (receiverId === senderId) throw chatError("Không thể tạo hội thoại với chính mình");
    if (!await tx.user.findUnique({ where: { id: receiverId }, select: { id: true } })) throw chatError("Người nhận không tồn tại", 404);
    const privateKey = [senderId, receiverId].sort((a, b) => a - b).join("_");
    // Use the legacy lexical key for compatibility with existing conversations.
    const legacyKey = [senderId, receiverId].sort().join("_");
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${legacyKey}, 0)) IS NULL AS locked`;
    const existing = await tx.conversation.findFirst({ where: { privateKey: { in: [privateKey, legacyKey] } } });
    if (existing) return existing;
    return tx.conversation.create({ data: { type: "PRIVATE", privateKey: legacyKey,
      participants: { create: [{ userId: senderId }, { userId: receiverId }] } } });
  };
  const conversationDto = async (conv, viewerId) => {
    const me = conv.participants.find(p => p.userId === viewerId);
    if (!me) throw chatError("Forbidden", 403);
    const peer = conv.participants.find(p => p.userId !== viewerId);
    const user = peer?.user;
    const last = conv.messages[0];
    return { id: conv.id, type: conv.type, name: conv.type === "PRIVATE" ? "PRIVATE" : conv.name,
      avatar: conv.avatar, participant: user ? { id: String(user.id), nameUser: user.name, email: user.email,
        mssv: user.studentCode || "", avatar: user.avatar || "", role: user.role } : null,
      lastMessage: last ? toMessageDto(last, viewerId, conv.participants) : null,
      lastTime: last ? last.createdAt.getTime() : conv.updatedAt.getTime(),
      peerReadMessageId: peer?.lastReadMessageId || 0,
      unreadCount: await database.message.count({ where: { conversationId: conv.id, senderId: { not: viewerId },
        id: { gt: me.lastReadMessageId }, isDeleted: false } }) };
  };
  const cleanupMessageAttachments = async (messageId, attachments = []) => {
    const deletedIds = [];
    for (const attachment of attachments) {
      if (attachment?.id == null || !attachment.url) continue;
      let referencedElsewhere;
      try {
        referencedElsewhere = await database.attachment?.findFirst?.({
          where: { url: attachment.url, messageId: { not: messageId } },
          select: { id: true },
        });
      } catch (error) {
        console.error(`Could not verify shared attachment (${attachment.id}); keeping its metadata:`, error.message);
        continue;
      }
      if (!referencedElsewhere) {
        let result;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            result = await deleteAttachment(attachment.url);
            break;
          } catch (error) {
            if (attempt === 1) {
              console.error(`Recalled message attachment deletion failed after one retry (${attachment.id}):`, error.message);
              break;
            }
            console.warn(`Retrying Cloudinary attachment deletion (${attachment.id}) after error:`, error.message);
          }
        }
        if (result && !result.managed) {
          console.warn("Skipping deletion of an attachment outside this Cloudinary account/folder");
        }
      }
      // The message has already been recalled. Do not retain attachment
      // metadata for a background job after the one storage retry is exhausted.
      deletedIds.push(attachment.id);
    }
    if (deletedIds.length) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await database.attachment?.deleteMany?.({ where: { messageId, id: { in: deletedIds } } });
          break;
        } catch (error) {
          if (attempt === 1) console.error(`Recalled message attachment metadata deletion failed after one retry (${messageId}):`, error.message);
          else console.warn(`Retrying recalled message attachment metadata deletion (${messageId}) after error:`, error.message);
        }
      }
    }
  };
  return {
    getOrCreatePrivateConversation: (userId, receiverId) => database.$transaction(tx => privateConversation(tx, userId, receiverId)),
    getUserConversations: async (userId, skip = 0, take = 30) => {
      if (!Number.isInteger(skip) || skip < 0) throw chatError("skip không hợp lệ");
      const rows = await database.conversation.findMany({ where: { participants: { some: { userId } } },
        include: conversationInclude, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], skip, take: pageSize(take) });
      return Promise.all(rows.map(conv => conversationDto(conv, userId)));
    },
    getConversationById: async (userId, rawId) => {
      const conv = await database.conversation.findUnique({ where: { id: chatId(rawId) }, include: conversationInclude });
      if (!conv) throw chatError("Not found", 404);
      return conversationDto(conv, userId);
    },
    sendMessage: async (senderId, data) => {
      const result = await database.$transaction(async tx => {
        if (data.clientMessageId) {
          const key = `message:${senderId}:${data.clientMessageId}`;
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS locked`;
          const existing = await tx.message.findUnique({ where: { senderId_clientMessageId: { senderId, clientMessageId: data.clientMessageId } }, include: messageInclude });
          if (existing) {
            const participants = await members(tx, senderId, existing.conversationId);
            if ((data.conversationId && data.conversationId !== existing.conversationId)
                || (data.receiverId && !participants.some(p => p.userId === data.receiverId))) throw chatError("Mã gửi tin đã được dùng cho hội thoại khác", 409);
            return { message: existing, participants, created: false };
          }
        }
        const conversationId = data.conversationId || (await privateConversation(tx, senderId, data.receiverId)).id;
        await lockConversation(tx, conversationId);
        const participants = await members(tx, senderId, conversationId);
        const message = await tx.message.create({ data: { senderId, conversationId, content: data.content,
          clientMessageId: data.clientMessageId || null,
          attachments: data.attachments.length ? { create: data.attachments } : undefined }, include: messageInclude });
        await tx.conversation.update({ where: { id: conversationId }, data: { updatedAt: message.createdAt } });
        return { message, participants, created: true };
      }, { maxWait: 10_000, timeout: 30_000 });
      if (result.created) await publish(result.message, result.participants);
      return toMessageDto(result.message, senderId, result.participants);
    },
    getConversationMessages: async (userId, rawId, limit = 30, after, before, beforeId) => {
      const conversationId = chatId(rawId);
      const participants = await members(database, userId, conversationId);
      const where = { conversationId };
      if (after != null) {
        if (!Number.isFinite(Number(after)) || Number(after) < 0) throw chatError("Mốc đồng bộ không hợp lệ");
        where.updatedAt = { gt: new Date(Number(after)) };
      }
      else if (beforeId) where.id = { lt: chatId(beforeId) };
      else if (before != null) {
        if (!Number.isFinite(Number(before)) || Number(before) < 0) throw chatError("Mốc lịch sử không hợp lệ");
        where.createdAt = { lt: new Date(Number(before)) };
      }
      const rows = await database.message.findMany({ where, orderBy: after != null ? [{ updatedAt: "asc" }, { id: "asc" }] : { id: "desc" }, take: pageSize(limit), include: messageInclude });
      return rows.map(msg => toMessageDto(msg, userId, participants));
    },
    getMessageChanges: async (userId, rawId, rawCursor = "0", limit = 100) => {
      const conversationId = chatId(rawId);
      if (!/^\d{1,20}$/.test(String(rawCursor))) throw chatError("Cursor không hợp lệ");
      if (BigInt(rawCursor) > 9223372036854775807n) throw chatError("Cursor không hợp lệ");
      const participants = await members(database, userId, conversationId);
      const rows = await database.message.findMany({ where: { conversationId, revision: { gt: BigInt(rawCursor) } },
        orderBy: { revision: "asc" }, take: pageSize(limit), include: messageInclude });
      return { messages: rows.map(msg => toMessageDto(msg, userId, participants)),
        cursor: rows.length ? String(rows.at(-1).revision) : String(rawCursor), hasMore: rows.length === Number(limit) };
    },
    markAsRead: async (userId, rawId, throughMessageId) => {
      const conversationId = chatId(rawId);
      const result = await database.$transaction(async tx => {
        await members(tx, userId, conversationId);
        const target = await tx.message.findFirst({ where: { conversationId, ...(throughMessageId ? { id: chatId(throughMessageId) } : {}) }, orderBy: { id: "desc" } });
        if (throughMessageId && !target) throw chatError("Tin nhắn không thuộc hội thoại", 404);
        const lastReadMessageId = target?.id || 0;
        await tx.participant.updateMany({ where: { conversationId, userId, lastReadMessageId: { lt: lastReadMessageId } },
          data: { lastReadMessageId, lastReadAt: target?.createdAt || new Date() } });
        const participant = await tx.participant.findUnique({ where: { userId_conversationId: { userId, conversationId } } });
        return { conversationId, readerId: userId, lastReadMessageId: participant.lastReadMessageId, readAt: participant.lastReadAt.getTime(), status: "SEEN" };
      });
      const participants = await database.participant.findMany({ where: { conversationId } });
      try { const io = ioProvider(); for (const p of participants) io.to(`user:${p.userId}`).emit("message_status_updated", createSocketPayload("chat", "message_status_updated", result)); }
      catch (error) { console.error("Read receipt delivery failed:", error.message); }
      return result;
    },
    mutateMessage: async (userId, rawId, content, deleting) => {
      const result = await database.$transaction(async tx => {
        const original = await tx.message.findUnique({ where: { id: chatId(rawId) } });
        if (!original) throw chatError("Not found", 404);
        await lockConversation(tx, original.conversationId);
        const message = await tx.message.findUnique({ where: { id: original.id }, include: messageInclude });
        if (message.senderId !== userId) throw chatError("Forbidden", 403);
        const participants = await members(tx, userId, message.conversationId);
        if (message.isDeleted) { if (!deleting) throw chatError("Tin đã thu hồi không thể sửa", 409); return { message, participants }; }
        if (!deleting && typeof content !== "string") throw chatError("Nội dung không hợp lệ");
        const text = typeof content === "string" ? content.trim() : "";
        if (!deleting && ((!text && !message.attachments.length) || text.length > 10000)) throw chatError("Nội dung phải có từ 1 đến 10.000 ký tự");
        const [{ revision }] = await tx.$queryRaw`SELECT nextval('"Message_revision_seq"') AS revision`;
        const updated = await tx.message.update({ where: { id: message.id }, data: deleting
          ? { isDeleted: true, content: "", revision } : { content: text, isEdited: true, revision }, include: messageInclude });
        return { message: updated, participants };
      });
      await publish(result.message, result.participants, deleting ? "message_deleted" : "message_edited");
      if (deleting) {
        try {
          await cleanupMessageAttachments(result.message.id, result.message.attachments);
        } catch (error) {
          console.error(`Recalled message attachment cleanup failed (${result.message.id}):`, error.message);
        }
      }
      return toMessageDto(result.message, userId, result.participants);
    },
  };
};
const service = createMessageService();
export const { getUserConversations, getConversationById, getOrCreatePrivateConversation, sendMessage,
  getConversationMessages, getMessageChanges, markAsRead } = service;
export const editMessage = (userId, id, content) => service.mutateMessage(userId, id, content, false);
export const deleteMessage = (userId, id) => service.mutateMessage(userId, id, "", true);
