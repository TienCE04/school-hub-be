export const sendMessageDto = (data) => {
  const { conversationId, content, attachments, receiverId } = data;

  if (!conversationId && !receiverId) {
    throw new Error("Conversation ID or Receiver ID is required");
  }

  const normalizedContent = typeof content === "string" ? content.trim() : "";
  const normalizedAttachments = Array.isArray(attachments) ? attachments : [];
  if (!normalizedContent && normalizedAttachments.length === 0) {
    throw new Error("Message must have content or attachment");
  }

  return {
    conversationId: conversationId ? Number(conversationId) : null,
    receiverId: receiverId ? Number(receiverId) : null,
    content: normalizedContent,
    attachments: normalizedAttachments
  };
};