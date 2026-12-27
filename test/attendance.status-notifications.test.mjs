import { test } from "node:test";
import assert from "node:assert/strict";
import { createAttendanceStatusNotifier } from "../src/modules/attendance/notifications/attendance.status-notifications.js";
import { mapPayloadToAndroidData } from "../src/shared/utils/fcm.js";
import { pubClient, subClient } from "../src/realtime/redis.js";
pubClient.disconnect();
subClient.disconnect();

const result = { recordId: 3, studentId: 7, status: "LATE", reviewNote: "Đối soát tại lớp", reviewedAt: "2026-12-06T03:00:00Z" };
const session = { id: 2, classId: 9, attendanceDate: new Date("2026-12-05T17:00:00Z"),
  class: { name: "Lớp A", code: "A01" }, subject: { title: "Toán" } };
const database = { attendanceRecord: { findUnique: async () => ({ session }) } };

test("status changes notify only the affected student and preserve the same ID and destination over socket/FCM", async () => {
  const deliveries = [], pushes = [];
  const notify = createAttendanceStatusNotifier({ database,
    ioProvider: () => ({ to: room => ({ emit: (event, payload) => deliveries.push({ room, event, payload }) }) }),
    push: async (users, payload) => pushes.push({ users, payload }),
  });
  const payload = await notify(result, { id: 1, name: "Thầy An" });
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].room, "user:7");
  assert.deepEqual(pushes[0].users, [7]);
  const data = await mapPayloadToAndroidData(pushes[0].payload);
  assert.equal(data.notificationId, payload.data.id);
  assert.equal(data.type, "Attendance");
  assert.equal(data.sessionId, "2");
  assert.equal(data.notificationKind, "ATTENDANCE_STATUS_UPDATED");
  assert.match(data.content, /Thầy An.*6\/12\/2026.*Đi muộn/);
  assert.match(data.content, /Đối soát tại lớp/);
  const second = await notify({ ...result, status: "PRESENT", reviewedAt: "2026-12-06T03:01:00Z" }, { id: 1 });
  assert.notEqual(second.data.id, payload.data.id);
});

test("socket failure still sends push; delivery failures do not fail a committed correction", async () => {
  let pushCount = 0;
  const notify = createAttendanceStatusNotifier({ database,
    ioProvider: () => { throw new Error("socket offline"); },
    push: async () => { pushCount++; throw new Error("push offline"); },
  });
  await assert.doesNotReject(notify(result, { id: 1 }));
  assert.equal(pushCount, 1);
});
