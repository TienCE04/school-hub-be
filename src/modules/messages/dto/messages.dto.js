import { chatId, chatError, normalizeAttachments } from "../messages.contract.js";

export const sendMessageDto = (data) => {
  if (!data || typeof data !== "object") throw chatError("Dữ liệu tin nhắn không hợp lệ");
  const { conversationId, content, attachments, receiverId } = data;

  if (!conversationId && !receiverId) {
    throw chatError("Conversation ID or Receiver ID is required");
  }

  const normalizedContent = typeof content === "string" ? content.trim() : "";
  const normalizedAttachments = normalizeAttachments(attachments);
  if (normalizedContent.length > 10000) throw chatError("Tin nhắn tối đa 10.000 ký tự");
  const clientMessageId = data.clientMessageId;
  if (clientMessageId != null && (typeof clientMessageId !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(clientMessageId))) throw chatError("clientMessageId không hợp lệ");
  if (!normalizedContent && normalizedAttachments.length === 0) {
    throw chatError("Message must have content or attachment");
  }

  return {
    conversationId: conversationId ? chatId(conversationId) : null,
    receiverId: receiverId ? chatId(receiverId) : null,
    content: normalizedContent,
    attachments: normalizedAttachments,
    ...(clientMessageId ? { clientMessageId } : {}),
  };
};
