import { test } from "node:test";
import assert from "node:assert/strict";
import { createMessageService } from "../src/modules/messages/messages.service.js";
import { sendMessageDto } from "../src/modules/messages/dto/messages.dto.js";
import { toMessageDto } from "../src/modules/messages/messages.contract.js";
import { pubClient, subClient } from "../src/realtime/redis.js";
pubClient.disconnect(); subClient.disconnect();

const fixture = ({ socketDown = false } = {}) => {
  let state = { messages: [], participants: [1, 2].map(userId => ({ userId, conversationId: 9, lastReadMessageId: 0, lastReadAt: new Date(0) })) };
  let sequence = 0n;
  const pushes = [], sockets = [];
  const tx = {
    $queryRaw: async strings => strings.join("").includes("nextval") ? [{ revision: ++sequence }] : [],
    user: { findUnique: async () => ({ id: 2 }) },
    participant: {
      findMany: async ({ where }) => state.participants.filter(p => p.conversationId === where.conversationId),
      findUnique: async ({ where }) => state.participants.find(p => p.userId === where.userId_conversationId.userId),
      updateMany: async ({ where, data }) => {
        const p = state.participants.find(p => p.userId === where.userId && p.lastReadMessageId < where.lastReadMessageId.lt);
        if (p) Object.assign(p, data); return { count: p ? 1 : 0 };
      },
    },
    conversation: { update: async () => {}, findFirst: async () => ({ id: 9 }) },
    message: {
      findUnique: async ({ where }) => state.messages.find(m => where.id ? m.id === where.id
        : m.senderId === where.senderId_clientMessageId.senderId && m.clientMessageId === where.senderId_clientMessageId.clientMessageId),
      create: async ({ data }) => {
        const now = new Date(1_000 + Number(sequence));
        const message = { ...data, id: state.messages.length + 1, revision: ++sequence, isDeleted: false, isEdited: false,
          attachments: (data.attachments?.create || []).map((att, id) => ({ id, ...att })),
          sender: { id: data.senderId, name: "Người gửi" }, createdAt: now, updatedAt: now };
        state.messages.push(message); return message;
      },
      findFirst: async ({ where }) => state.messages.filter(m => m.conversationId === where.conversationId && (!where.id || m.id === where.id)).at(-1),
      findMany: async ({ where, orderBy, take }) => {
        let rows = state.messages.filter(m => m.conversationId === where.conversationId
          && (!where.revision || m.revision > where.revision.gt) && (!where.id || m.id < where.id.lt));
        rows = [...rows].sort((a, b) => orderBy.revision === "asc" ? Number(a.revision - b.revision) : b.id - a.id);
        return rows.slice(0, take);
      },
      update: async ({ where, data }) => { const m = state.messages.find(m => m.id === where.id); Object.assign(m, data, { updatedAt: new Date() }); return m; },
    },
  };
  let serial = Promise.resolve();
  const database = { ...tx, $transaction: work => {
    const result = serial.then(async () => { const snapshot = structuredClone(state); try { return await work(tx); } catch (e) { state = snapshot; throw e; } });
    serial = result.catch(() => {}); return result;
  } };
  const service = createMessageService({ database,
    ioProvider: () => { if (socketDown) throw new Error("socket down"); return { to: room => ({ emit: (event, payload) => sockets.push({ room, event, payload }) }) }; },
    push: async (userId, payload) => pushes.push({ userId, payload }),
  });
  const request = (id = "local-message-001") => sendMessageDto({ conversationId: 9, content: "Xin chào", clientMessageId: id,
    attachments: [{ name: "Giấy tờ.pdf", url: "https://files.test/paper.pdf", mimeType: "application/pdf", size: 420 }] });
  return { service, pushes, sockets, request, get state() { return state; } };
};

test("simultaneous retries save one message, preserve attachment metadata and send one push", async () => {
  const f = fixture();
  const [a, b] = await Promise.all([f.service.sendMessage(1, f.request()), f.service.sendMessage(1, f.request())]);
  assert.equal(a.id, b.id); assert.equal(f.state.messages.length, 1); assert.equal(f.pushes.length, 1);
  assert.equal(a.attachments[0].mimeType, "application/pdf"); assert.equal(a.attachments[0].size, 420);
  assert.equal(a.status, "SENT"); assert.equal(a.isRead, false);
});
test("a socket outage cannot turn a committed send into an error or suppress push", async () => {
  const f = fixture({ socketDown: true });
  const result = await f.service.sendMessage(1, f.request());
  assert.equal(result.id, 1); assert.equal(f.pushes.length, 1);
});
test("read receipts are scoped to the conversation, bounded to a displayed message and monotonic", async () => {
  const f = fixture();
  await f.service.sendMessage(1, f.request()); await f.service.sendMessage(1, f.request("local-message-002"));
  const read = await f.service.markAsRead(2, 9, 1);
  assert.equal(read.conversationId, 9); assert.equal(read.readerId, 2); assert.equal(read.lastReadMessageId, 1);
  assert.equal(toMessageDto(f.state.messages[0], 1, f.state.participants).status, "SEEN");
  assert.equal(toMessageDto(f.state.messages[1], 1, f.state.participants).status, "SENT");
  await f.service.markAsRead(2, 9, 2); await f.service.markAsRead(2, 9, 1);
  assert.equal(f.state.participants[1].lastReadMessageId, 2);
  await assert.rejects(f.service.markAsRead(3, 9, 2), { statusCode: 403 });
  await assert.rejects(f.service.markAsRead(2, 9, 500), { statusCode: 404 });
});
test("revision paging catches more than 30 messages plus edits and redacted recalls", async () => {
  const f = fixture();
  for (let i = 0; i < 65; i++) await f.service.sendMessage(1, f.request(`local-message-${String(i).padStart(4, "0")}`));
  const first = await f.service.getMessageChanges(2, 9, "0", 30);
  const second = await f.service.getMessageChanges(2, 9, first.cursor, 30);
  const third = await f.service.getMessageChanges(2, 9, second.cursor, 30);
  assert.equal(first.hasMore, true); assert.equal(third.hasMore, false);
  assert.equal(first.messages.length + second.messages.length + third.messages.length, 65);
  await f.service.mutateMessage(1, 1, "Đã sửa", false);
  const changes = await f.service.getMessageChanges(2, 9, third.cursor);
  assert.equal(changes.messages[0].content, "Đã sửa");
  const deleted = await f.service.mutateMessage(1, 1, "", true);
  assert.equal(deleted.isDeleted, true); assert.equal(deleted.content, ""); assert.deepEqual(deleted.attachments, []);
  await assert.rejects(f.service.mutateMessage(1, 1, "Khôi phục", false), { statusCode: 409 });
  await assert.rejects(f.service.mutateMessage(2, 2, "Giả mạo", false), { statusCode: 403 });
  await assert.rejects(f.service.getMessageChanges(3, 9, "0"), { statusCode: 403 });
});
test("message validators reject unsafe attachments, invalid IDs, oversized payloads and invalid cursors", async () => {
  const f = fixture();
  assert.throws(() => sendMessageDto(null), { statusCode: 400 });
  for (const request of [{ conversationId: -1, content: "x" }, { conversationId: 9, content: "x".repeat(10001) },
    { conversationId: 9, attachments: ["javascript:alert(1)"] }, { conversationId: 9, content: "x", clientMessageId: "?" }]) {
    assert.throws(() => sendMessageDto(request), { statusCode: 400 });
  }
  await assert.rejects(f.service.getMessageChanges(1, 9, "99999999999999999999"), { statusCode: 400 });
});
