import { test } from "node:test";
import assert from "node:assert/strict";
import { buildClassContentNotification, createClassContentPublisher } from "../src/modules/classes/class-content-notifications.js";
import { mapPayloadToAndroidData } from "../src/shared/utils/fcm.js";
import { pubClient, subClient } from "../src/realtime/redis.js";
// These tests inject delivery dependencies; do not open external Redis connections.
pubClient.disconnect();
subClient.disconnect();

const actor = { id: 1, name: "Giảng viên A", avatar: "avatar.png" };
const classInfo = { id: 2, code: "147206", name: "Lớp kiểm thử", subject: { title: "Lập trình" } };
const post = { id: 3, classId: 2, type: "ANNOUNCEMENT", title: "Lịch thi", content: "<p>Ngày mai thi</p>",
  createdAt: new Date("2026-12-05T03:00:00Z"), updatedAt: new Date("2026-12-05T04:00:00Z"), attachments: [{}] };

for (const action of ["created", "updated"]) {
  test(`post ${action} carries class, actor, preview and a matching socket/FCM event ID`, async () => {
    const payload = buildClassContentNotification({ post, actor, classInfo, action });
    const data = await mapPayloadToAndroidData(payload);
    assert.equal(data.notificationId, payload.data.notificationId);
    assert.equal(data.className, classInfo.name);
    assert.equal(data.actorName, actor.name);
    assert.equal(data.subjectName, "Lập trình");
    assert.equal(data.postTitle, "Lịch thi");
    assert.equal(data.attachmentCount, "1");
    assert.ok(!data.content.includes("<p>"));
  });
}

test("post updates have their own event ID and repeated delivery of that update is stable", () => {
  const created = buildClassContentNotification({ post, actor, classInfo, action: "created" });
  const update = () => buildClassContentNotification({ post, actor, classInfo, action: "updated" });
  assert.notEqual(created.data.notificationId, update().data.notificationId);
  assert.equal(update().data.notificationId, update().data.notificationId);
});

test("large Vietnamese titles and content stay within the Android FCM data budget", async () => {
  const payload = buildClassContentNotification({ post: { ...post, title: "Điểm danh ".repeat(500), content: "Nội dung ".repeat(1000) },
    actor, classInfo, action: "updated" });
  const data = await mapPayloadToAndroidData(payload);
  assert.ok(Buffer.byteLength(JSON.stringify(data), "utf8") <= 3500);
});

for (const action of ["created", "updated"]) {
  test(`comment ${action} routes to the parent post and retains the comment ID`, async () => {
    const comment = { id: 8, content: "Bình luận", createdAt: post.createdAt, updatedAt: post.updatedAt };
    const payload = buildClassContentNotification({ post, comment, actor, classInfo, action });
    const data = await mapPayloadToAndroidData(payload);
    assert.equal(data.type, "Post");
    assert.equal(data.postId, "3");
    assert.equal(data.commentId, "8");
    assert.equal(data.notificationKind, action === "created" ? "COMMENT_ADDED" : "COMMENT_UPDATED");
  });
}

test("offline push delivery continues when socket delivery is unavailable and excludes the actor", async () => {
  let pushed;
  const publish = createClassContentPublisher({
    database: {
      class: { findUnique: async () => classInfo },
      classMember: { findMany: async ({ where }) => {
        assert.equal(where.status, "ACTIVE");
        assert.equal(where.userId.not, actor.id);
        return [{ userId: 10 }, { userId: 10 }, { userId: 11 }];
      } },
    },
    ioProvider: () => { throw new Error("test: no socket server"); },
    push: async (users, payload) => { pushed = { users, payload }; },
  });
  await publish({ post, actor, action: "updated" });
  assert.deepEqual(pushed.users, [10, 11]);
  assert.equal(pushed.payload.event, "post_updated");
});
