import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createEnsureAttendanceExpiry } from "../src/modules/attendance/sessions/attendance.expiry.middleware.js";
import {
  createFaceEvidenceImageService,
  createFaceEvidenceService,
} from "../src/modules/attendance/face/attendance.face-checkin.service.js";
import {
  getCachedAttendanceRemoteConfig,
  initAttendanceRemoteConfigSync,
  resetAttendanceRemoteConfigCache,
  updateAdminAttendanceConfig,
} from "../src/modules/attendance/shared/attendance.remote-config.js";
import {
  purgeExpiredAttendanceFaceEvidence,
  purgeExpiredAuthTokens,
} from "../src/modules/attendance/jobs/attendance.retention.service.js";
import { assertStudentScheduleAvailable } from "../src/modules/schedule/teacher-schedule-conflict.js";
import { createGetMyClasses } from "../src/modules/classes/classes.service.js";
import { createRateLimit } from "../src/shared/middleware/rate-limit.middleware.js";
import { withDistributedLock } from "../src/shared/utils/distributed-lock.js";
import { hashToken } from "../src/shared/utils/hash.js";
import { pubClient, subClient } from "../src/realtime/redis.js";

pubClient.disconnect();
subClient.disconnect();

test("ensureAttendanceExpiry coalesces concurrent burst requests into a single global index sweep", async () => {
  let sweepCalls = 0;
  let releaseSweep;
  const sweepGate = new Promise((resolve) => {
    releaseSweep = resolve;
  });

  const middleware = createEnsureAttendanceExpiry({
    finalize: async (scope) => {
      sweepCalls += 1;
      assert.equal(scope, undefined, "global index sweep should avoid per-user OR/EXISTS filters");
      await sweepGate;
      return 0;
    },
  });

  let nextCalls = 0;
  const pending = Array.from({ length: 50 }, () =>
    middleware({ user: { id: 10, role: "STUDENT" } }, { status: () => ({ json: () => {} }) }, () => {
      nextCalls += 1;
    }),
  );

  await new Promise(setImmediate);
  assert.equal(sweepCalls, 1);
  releaseSweep();
  await Promise.all(pending);
  assert.equal(nextCalls, 50);

  // A subsequent request after the burst completes triggers a new sweep
  await middleware({ user: { id: 11, role: "STUDENT" } }, { status: () => ({ json: () => {} }) }, () => {
    nextCalls += 1;
  });
  assert.equal(sweepCalls, 2);
  assert.equal(nextCalls, 51);
});

test("submitFaceEvidence and uploadFaceEvidenceImage release DB transaction BEFORE Cloudinary network upload", async () => {
  const validJpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]).toString("base64");
  const now = Date.now();
  const matched = [1, ...Array(15).fill(0)];
  const model = { modelName: "MobileFaceNet", modelVersion: "test", dimension: 16 };
  const session = {
    id: 1,
    status: "ACTIVE",
    config: { durationMinutes: 15, lateAfterMinutes: 5, allowLate: true, maxAttemptSeconds: 180, faceLivenessRequired: true },
    startsAt: new Date(now - 5 * 60_000),
    expiresAt: new Date(now + 10 * 60_000),
  };
  const record = { id: 2, sessionId: 1, studentId: 3, session, status: "PENDING", verificationStatus: "VERIFYING" };
  const attempt = { id: 4, recordId: 2, status: "VERIFYING", initiatedAt: new Date(now - 10_000), createdAt: new Date(now - 10_000) };
  const challenge = {
    id: 1,
    sessionId: 1,
    attemptId: 4,
    type: "FACE_CHALLENGE",
    faceAction: "SMILE",
    nonce: "nonce-1",
    challengeHash: hashToken("nonce-1"),
    consumedAt: null,
    issuedAt: new Date(now),
    expiresAt: new Date(now + 60_000),
  };
  let verification = null;
  let activeTransactions = 0;
  let activeTxDuringUpload = -1;

  const tx = {
    $queryRaw: async () => [],
    attendanceAttempt: {
      findUnique: async ({ select }) =>
        select
          ? { record: { studentId: 3, sessionId: 1 } }
          : { ...attempt, record, faceVerification: verification, bleEvidence: { status: "VERIFIED" } },
      update: async ({ data }) => Object.assign(attempt, data),
    },
    attendanceRecord: {
      updateMany: async ({ where, data }) => {
        if (record.status !== where.status) return { count: 0 };
        Object.assign(record, data);
        return { count: 1 };
      },
    },
    faceProfile: {
      findUnique: async () => ({
        ...model,
        status: "ACTIVE",
        samples: [{ ...model, sampleType: "FRONT", embedding: matched }],
      }),
    },
    attendanceFaceVerification: {
      upsert: async ({ create, update }) => {
        verification = verification ? { ...verification, ...update } : create;
        return verification;
      },
      update: async ({ data }) => {
        Object.assign(verification, data);
        return verification;
      },
    },
    attendanceSessionChallenge: {
      count: async () => (challenge.consumedAt ? 1 : 0),
      findFirst: async () => challenge,
      updateMany: async ({ data }) => {
        Object.assign(challenge, data);
        return { count: 1 };
      },
      update: async ({ data }) => {
        Object.assign(challenge, data);
        return challenge;
      },
    },
  };

  const database = {
    $transaction: async (fn) => {
      activeTransactions += 1;
      try {
        return await fn(tx);
      } finally {
        activeTransactions -= 1;
      }
    },
  };

  const submit = createFaceEvidenceService({
    database,
    decodeEmbedding: (v) => v,
    getRemoteConfig: async () => ({ faceEvidenceCloudinaryEnabled: true, faceSimilarityThreshold: 0.8 }),
    uploadToCloudinary: async () => {
      activeTxDuringUpload = activeTransactions;
      return { url: "https://res.cloudinary.com/demo/image/upload/v1/attempt-4.jpg" };
    },
  });

  const res = await submit(3, 4, {
    ...model,
    challengeNonce: "nonce-1",
    completedChallengeType: "SMILE",
    livenessPassed: true,
    probeEmbedding: matched,
    qualityScore: 0.95,
    evidenceImageBase64: validJpegBase64,
  });

  assert.equal(res.attendanceStatus, "PRESENT");
  assert.equal(activeTxDuringUpload, 0, "Cloudinary upload must NOT hold an open DB transaction");
  assert.equal(verification.evidenceUrl, "https://res.cloudinary.com/demo/image/upload/v1/attempt-4.jpg");

  // Also test race cleanup in uploadFaceEvidenceImage when two concurrent uploads race
  verification.evidenceUrl = null;
  verification.evidenceImage = null;
  let deletedDuplicateUrls = [];
  let releaseUploads;
  const uploadBarrier = new Promise((r) => {
    releaseUploads = r;
  });
  let uploadCounter = 0;

  const uploadDeferred = createFaceEvidenceImageService({
    database,
    getRemoteConfig: async () => ({ faceEvidenceCloudinaryEnabled: true }),
    uploadToCloudinary: async () => {
      const num = ++uploadCounter;
      assert.equal(activeTransactions, 0, "Deferred upload must NOT hold an open DB transaction");
      await uploadBarrier;
      return { url: `https://res.cloudinary.com/demo/image/upload/v1/race-${num}.jpg` };
    },
    deleteFromCloudinary: async (url) => {
      deletedDuplicateUrls.push(url);
    },
  });

  const racePromise = Promise.all([
    uploadDeferred(3, 4, { evidenceImageBase64: validJpegBase64 }),
    uploadDeferred(3, 4, { evidenceImageBase64: validJpegBase64 }),
  ]);
  await new Promise(setImmediate);
  releaseUploads();
  const [r1, r2] = await racePromise;

  assert.equal([r1.idempotent, r2.idempotent].sort().join(","), "false,true");
  assert.equal(deletedDuplicateUrls.length, 1, "Losing concurrent Cloudinary upload must be cleaned up");
});

test("assertStudentScheduleAvailable batches 150 students into ONE SQL query instead of 150 N+1 queries", async () => {
  const semester = {
    id: 1,
    startDate: new Date("2026-12-01T00:00:00+07:00"),
    endDate: new Date("2027-03-31T23:59:59+07:00"),
    totalWeeks: 16,
    weekRanges: [{ startWeek: 1, endWeek: 16 }],
  };
  const candidate = {
    startDate: new Date("2026-12-01T00:00:00+07:00"),
    startTime: new Date("2026-12-01T09:00:00+07:00"),
    endTime: new Date("2026-12-01T11:00:00+07:00"),
    weekRanges: [{ startWeek: 1, endWeek: 8 }],
    semester,
  };

  let findManyCalls = 0;
  let capturedWhere = null;
  const studentIds = Array.from({ length: 150 }, (_, idx) => idx + 100);

  const txNoConflict = {
    $queryRaw: async () => [],
    subject: {
      findMany: async ({ where }) => {
        findManyCalls += 1;
        capturedWhere = where;
        return [
          {
            id: 50,
            subjectCode: "IT2000",
            classCode: "B02",
            startDate: new Date("2026-12-01T00:00:00+07:00"),
            startTime: new Date("2026-12-01T13:00:00+07:00"),
            endTime: new Date("2026-12-01T15:00:00+07:00"),
            weekRanges: [{ startWeek: 1, endWeek: 8 }],
            semester,
          },
        ];
      },
    },
  };

  await assertStudentScheduleAvailable(txNoConflict, studentIds, candidate, 99);
  assert.equal(findManyCalls, 1, "Must execute exactly 1 SQL query for 150 students");
  assert.equal(capturedWhere.members.some.userId.in.length, 150);

  const txWithConflict = {
    $queryRaw: async () => [],
    subject: {
      findMany: async () => [
        {
          id: 51,
          subjectCode: "IT3080",
          classCode: "C01",
          startDate: new Date("2026-12-01T00:00:00+07:00"),
          startTime: new Date("2026-12-01T10:00:00+07:00"),
          endTime: new Date("2026-12-01T12:00:00+07:00"),
          weekRanges: [{ startWeek: 1, endWeek: 8 }],
          semester,
        },
      ],
    },
  };

  await assert.rejects(
    () => assertStudentScheduleAvailable(txWithConflict, studentIds, candidate, 99),
    /Sinh viên đã có môn IT3080 \(C01\) trùng lịch/,
  );
});

test("campus-NAT-aware rate limiter isolates authenticated users sharing the same Wi-Fi IP", async () => {
  const limiter = createRateLimit({
    windowMs: 60_000,
    max: 2,
    keyPrefix: "test:campus-checkin",
    keyByUser: true,
    redis: null,
  });

  const sharedCampusIp = "203.162.10.50";
  const invoke = async (userId) => {
    let statusCode = 200;
    let allowed = false;
    const req = { ip: sharedCampusIp, user: { id: userId }, baseUrl: "/api/attendance", path: "/attempts" };
    const res = {
      set() {},
      status(code) {
        statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    };
    await limiter(req, res, () => {
      allowed = true;
    });
    return { statusCode, allowed };
  };

  // 100 different students behind the exact same campus NAT IP each succeed
  for (let studentId = 1; studentId <= 100; studentId++) {
    assert.deepEqual(await invoke(studentId), { statusCode: 200, allowed: true });
    assert.deepEqual(await invoke(studentId), { statusCode: 200, allowed: true });
  }

  // Student 1 exceeding their personal quota gets 429, while Student 101 on same IP still succeeds
  assert.deepEqual(await invoke(1), { statusCode: 429, allowed: false });
  assert.deepEqual(await invoke(101), { statusCode: 200, allowed: true });
});

test("withDistributedLock serializes multi-instance background jobs and releases via compare-and-delete", async () => {
  const store = new Map();
  const fakeRedis = {
    status: "ready",
    async set(key, token, _px, _ttl, nx) {
      if (nx === "NX" && store.has(key)) return null;
      store.set(key, token);
      return "OK";
    },
    async eval(_script, _numKeys, key, token) {
      if (store.get(key) === token) {
        store.delete(key);
        return 1;
      }
      return 0;
    },
  };

  let executions = 0;
  let releaseFirst;
  const gate = new Promise((r) => {
    releaseFirst = r;
  });

  const [replicaA, replicaB] = await Promise.all([
    withDistributedLock("test-job", 5_000, async () => {
      executions += 1;
      await gate;
      return "done-A";
    }, { redis: fakeRedis }),
    (async () => {
      await new Promise(setImmediate);
      const second = await withDistributedLock("test-job", 5_000, async () => {
        executions += 1;
        return "done-B";
      }, { redis: fakeRedis });
      releaseFirst();
      return second;
    })(),
  ]);

  assert.deepEqual(replicaA, { acquired: true, result: "done-A" });
  assert.deepEqual(replicaB, { acquired: false, result: null });
  assert.equal(executions, 1);
  assert.equal(store.size, 0, "Lock key must be cleaned up after completion");
});

test("initAttendanceRemoteConfigSync propagates admin config updates across replicas via Pub/Sub", async () => {
  resetAttendanceRemoteConfigCache();
  const bus = new EventEmitter();
  const fakePub = {
    status: "ready",
    async publish(channel, message) {
      bus.emit("message", channel, message);
      return 1;
    },
  };
  const fakeSub = Object.assign(bus, {
    async subscribe() {},
    async unsubscribe() {},
  });

  const stopSync = initAttendanceRemoteConfigSync({ pubClient: fakePub, subClient: fakeSub });
  try {
    const fakeDb = {
      attendanceGlobalConfig: {
        findUnique: async () => null,
        upsert: async ({ create }) => ({ ...create, updatedAt: new Date() }),
      },
    };
    resetAttendanceRemoteConfigCache();
    await updateAdminAttendanceConfig(1, { bleMinScanCount: 9 }, fakeDb);
    assert.equal(getCachedAttendanceRemoteConfig().bleMinScanCount, 9);

    // Simulate an update message arriving from another replica
    await fakePub.publish(
      "school-hub:attendance-config:updated",
      JSON.stringify({ config: { bleMinScanCount: 12, faceLivenessEnabled: false } }),
    );
    assert.equal(getCachedAttendanceRemoteConfig().bleMinScanCount, 12);
    assert.equal(getCachedAttendanceRemoteConfig().faceLivenessEnabled, false);
  } finally {
    await stopSync();
    resetAttendanceRemoteConfigCache();
  }
});

test("batched retention cleanup processes sessions by cursor and cleans expired auth tokens", async () => {
  const sessions = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }];
  const deletedUrls = [];
  let sessionBatchesQueried = 0;

  const fakeDatabase = {
    attendanceSession: {
      findMany: async ({ where, take }) => {
        sessionBatchesQueried += 1;
        return sessions.filter((s) => s.id > where.id.gt).slice(0, take);
      },
    },
    attendanceAttempt: {
      findMany: async ({ where }) =>
        where.record.sessionId.in.map((sid) => ({ id: sid * 10 })),
    },
    attendanceFaceVerification: {
      findMany: async ({ where }) =>
        where.attemptId.in.map((aid) => ({ evidenceUrl: `https://cdn.test/${aid}.jpg` })),
      updateMany: async ({ where }) => ({ count: where.attemptId.in.length }),
    },
    attendanceSessionChallenge: {
      deleteMany: async () => ({ count: 1 }),
    },
    refreshToken: {
      deleteMany: async () => ({ count: 7 }),
    },
    passwordResetToken: {
      deleteMany: async () => ({ count: 3 }),
    },
  };

  const cleared = await purgeExpiredAttendanceFaceEvidence({
    database: fakeDatabase,
    deleteAttachment: async (url) => {
      deletedUrls.push(url);
    },
    batchSize: 2,
  });

  assert.equal(cleared, 5);
  assert.equal(sessionBatchesQueried, 3, "5 sessions with batchSize=2 should take 3 cursor batches (2, 2, 1)");
  assert.equal(deletedUrls.length, 5);

  const tokenResult = await purgeExpiredAuthTokens({ database: fakeDatabase });
  assert.deepEqual(tokenResult, { refreshTokensDeleted: 7, passwordResetTokensDeleted: 3 });
});

test("createGetMyClasses supports SQL-aggregated _count and activeStudentCount without loading member arrays", async () => {
  const getMyClasses = createGetMyClasses({
    findClassesByUserId: async () => [
      {
        joinedAt: new Date("2026-09-01T00:00:00Z"),
        class: {
          id: 201,
          code: "IT4785",
          name: "Phát triển ứng dụng đa nền tảng",
          semesterId: 2,
          subject: null,
          semester: null,
          _count: { members: 82, leaveRequests: 4 },
          activeStudentCount: 80,
        },
      },
    ],
    countPendingAttendanceReviewsByClassIds: async () => new Map([[201, 2]]),
  });

  const result = await getMyClasses(1, 2);
  assert.equal(result.length, 1);
  assert.equal(result[0].membersCount, 82);
  assert.equal(result[0].studentCount, 80);
  assert.equal(result[0].pendingLeaveRequestCount, 4);
  assert.equal(result[0].pendingAttendanceReviewCount, 2);
});
