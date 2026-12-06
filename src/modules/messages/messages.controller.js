import * as service from "./messages.service.js";
import { sendMessageDto } from "./dto/messages.dto.js";

const handle = (operation, status = 200) => async (req, res) => {
  try { res.status(status).json(await operation(req)); }
  catch (error) {
    const code = error.statusCode || 500;
    if (code >= 500) console.error("Message API failed:", error);
    res.status(code).json({ message: code >= 500 ? "Không thể xử lý tin nhắn. Vui lòng thử lại." : error.message });
  }
};
export const getConversations = handle(req => service.getUserConversations(req.user.id, Number(req.query.skip || 0), Number(req.query.take || 30)));
export const getConversationById = handle(req => service.getConversationById(req.user.id, req.params.id));
export const getOrCreatePrivateConversation = handle(async req => ({ conversationId: (await service.getOrCreatePrivateConversation(req.user.id, req.query.receiverId)).id }));
export const postMessage = handle(req => service.sendMessage(req.user.id, sendMessageDto(req.body)), 201);
export const getMessages = handle(req => service.getConversationMessages(req.user.id, req.params.id,
  Number(req.query.limit || 30), req.query.after, req.query.before, req.query.beforeId));
export const getChanges = handle(req => service.getMessageChanges(req.user.id, req.params.id, req.query.afterRevision || "0", Number(req.query.limit || 100)));
export const markAsRead = handle(req => service.markAsRead(req.user.id, req.params.id, req.body?.throughMessageId));
export const patchMessage = handle(req => service.editMessage(req.user.id, req.params.id, req.body.content));
export const deleteMessage = handle(req => service.deleteMessage(req.user.id, req.params.id));
