export const chatError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export const chatId = value => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw chatError("Mã hội thoại hoặc tin nhắn không hợp lệ");
  return id;
};
export const messageInclude = { sender: { select: {
  id: true, name: true, email: true, studentCode: true, avatar: true, role: true,
} }, attachments: true };
export const toMessageDto = (message, viewerId, participants = []) => {
  const outgoing = message.senderId === viewerId;
  const readers = participants.filter(p => outgoing ? p.userId !== viewerId : p.userId === viewerId);
  const read = readers.length > 0 && readers.every(p => p.lastReadMessageId >= message.id);
  return {
    id: message.id, conversationId: message.conversationId, senderId: message.senderId, sender: message.sender,
    clientMessageId: message.clientMessageId || null, revision: String(message.revision || 0),
    content: message.isDeleted ? "" : message.content, attachments: message.isDeleted ? [] : message.attachments,
    isEdited: message.isEdited, isDeleted: message.isDeleted,
    createdAt: message.createdAt.getTime(), updatedAt: message.updatedAt.getTime(),
    isRead: read, status: outgoing && read ? "SEEN" : "SENT",
  };
};
export const normalizeAttachments = values => {
  if (values == null) return [];
  if (!Array.isArray(values) || values.length > 5) throw chatError("Mỗi tin nhắn tối đa 5 tệp");
  return values.map(value => {
    const att = typeof value === "string" ? { url: value } : value;
    let url;
    try { url = new URL(att?.url); } catch { throw chatError("Liên kết tệp không hợp lệ"); }
    if (url.protocol !== "https:" || url.href.length > 2000) throw chatError("Liên kết tệp phải dùng HTTPS");
    const extension = url.pathname.split(".").at(-1)?.toLowerCase();
    const fallback = ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", pdf: "application/pdf", mp3: "audio/mpeg" })[extension];
    const size = att.size == null ? null : Number(att.size);
    if (size != null && (!Number.isSafeInteger(size) || size < 0)) throw chatError("Dung lượng tệp không hợp lệ");
    return { url: url.href, name: String(att.name || url.pathname.split("/").at(-1) || "Tệp đính kèm").slice(0, 255),
      mimeType: String(att.mimeType || fallback || "application/octet-stream").slice(0, 100), size };
  });
};
