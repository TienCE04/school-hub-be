import { test } from "node:test";
import assert from "node:assert/strict";
import { createGetMyClasses } from "../src/modules/classes/classes.service.js";
import { pubClient, subClient } from "../src/realtime/redis.js";

pubClient.disconnect();
subClient.disconnect();

test("getMyClasses separates pendingAttendanceReviewCount (REVIEW records) from pendingLeaveRequestCount", async () => {
  let queriedClassIds = null;
  const getMyClasses = createGetMyClasses({
    findClassesByUserId: async () => [
      {
        joinedAt: new Date("2026-09-01T00:00:00Z"),
        class: {
          id: 101,
          code: "IT3080-01",
          name: "Mạng máy tính",
          semesterId: 1,
          members: [
            { id: 1, status: "ACTIVE", user: { role: "TEACHER" } },
            { id: 2, status: "ACTIVE", user: { role: "STUDENT" } },
            { id: 3, status: "ACTIVE", user: { role: "STUDENT" } },
          ],
          subject: null,
          semester: null,
          leaveRequests: [{ id: 11 }, { id: 12 }],
        },
      },
      {
        joinedAt: new Date("2026-09-02T00:00:00Z"),
        class: {
          id: 102,
          code: "IT4060-02",
          name: "Lập trình di động",
          semesterId: 1,
          members: [
            { id: 4, status: "ACTIVE", user: { role: "TEACHER" } },
            { id: 5, status: "ACTIVE", user: { role: "STUDENT" } },
          ],
          subject: null,
          semester: null,
          leaveRequests: [],
        },
      },
    ],
    countPendingAttendanceReviewsByClassIds: async (classIds) => {
      queriedClassIds = classIds;
      return new Map([
        [101, 3],
        [102, 1],
      ]);
    },
  });

  const classes = await getMyClasses(7, 1);
  assert.deepEqual(queriedClassIds, [101, 102]);
  assert.equal(classes.length, 2);

  assert.equal(classes[0].pendingAttendanceReviewCount, 3);
  assert.equal(classes[0].pendingLeaveRequestCount, 2);
  assert.equal(classes[0].studentCount, 2);

  assert.equal(classes[1].pendingAttendanceReviewCount, 1);
  assert.equal(classes[1].pendingLeaveRequestCount, 0);
  assert.equal(classes[1].studentCount, 1);
});
