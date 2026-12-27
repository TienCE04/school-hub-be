import { test } from "node:test";
import assert from "node:assert/strict";
import { createFaceEvidenceService } from "../src/modules/attendance/face/attendance.face-checkin.service.js";
import { hashToken } from "../src/shared/utils/hash.js";

process.env.ATTENDANCE_FACE_SIMILARITY_THRESHOLD = "0.8";
const matched = [1, ...Array(15).fill(0)];
const mismatched = [0, 1, ...Array(14).fill(0)];

const fixture = ({ allowManualReview = false, late = false, crossesBoundary = false, captureOnly = false } = {}) => {
  const now = Date.now();
  const config = { durationMinutes: 15, lateAfterMinutes: 5, allowLate: true, allowManualReview,
    maxAttemptSeconds: 180, faceLivenessRequired: !captureOnly };
  const session = { id: 1, status: "ACTIVE", config,
    startsAt: new Date(now - (late ? 16 : crossesBoundary ? 15 : 10) * 60_000),
    expiresAt: new Date(now + 4 * 60_000) };
  const record = { id: 2, sessionId: 1, studentId: 3, session, status: "PENDING", verificationStatus: "VERIFYING" };
  const attempt = { id: 4, recordId: 2, status: "VERIFYING", initiatedAt: new Date(now - 20_000), createdAt: new Date(now - 20_000) };
  const challenges = [{ id: 1, sessionId: 1, attemptId: 4, type: "FACE_CHALLENGE", faceAction: captureOnly ? "CAPTURE" : "SMILE",
    nonce: "initial-nonce", challengeHash: hashToken("initial-nonce"), consumedAt: null,
    issuedAt: new Date(now), expiresAt: new Date(now + 60_000) }];
  let verification = null;
  const model = { modelName: "MobileFaceNet", modelVersion: "test", dimension: 16 };
  const profile = { ...model, status: "ACTIVE", samples: [{ ...model, sampleType: "PROFILE_AVATAR", embedding: matched }] };
  const tx = {
    $queryRaw: async () => [],
    attendanceAttempt: {
      findUnique: async ({ select }) => select ? { record: { studentId: 3, sessionId: 1 } }
        : { ...attempt, record, faceVerification: verification, bleEvidence: { status: "VERIFIED" } },
      update: async ({ data }) => Object.assign(attempt, data),
    },
    attendanceRecord: { updateMany: async ({ where, data }) => {
      if (record.status !== where.status) return { count: 0 };
      Object.assign(record, data);
      return { count: 1 };
    } },
    faceProfile: { findUnique: async () => profile },
    attendanceFaceVerification: { upsert: async ({ create, update }) => {
      verification = verification ? { ...verification, ...update } : create;
      return verification;
    } },
    attendanceSessionChallenge: {
      count: async () => challenges.filter(c => c.consumedAt).length,
      findFirst: async ({ where }) => [...challenges].reverse().find(c =>
        Object.entries(where).every(([key, value]) => {
          if (key === "expiresAt") return c.expiresAt > value.gt;
          if (key === "consumedAt" && value?.not === null) return c.consumedAt != null;
          return c[key] === value;
        })) ?? null,
      update: async ({ where, data }) => {
        const challenge = challenges.find(c => c.id === where.id);
        assert.ok(challenge, "the verification snapshot must refer to an existing challenge");
        Object.assign(challenge, structuredClone(data));
        return challenge;
      },
      updateMany: async ({ where, data }) => {
        const challenge = challenges.find(c => c.id === where.id && !c.consumedAt && c.expiresAt > where.expiresAt.gt);
        if (!challenge) return { count: 0 };
        Object.assign(challenge, data);
        return { count: 1 };
      },
      create: async ({ data }) => {
        const challenge = { id: challenges.length + 1, consumedAt: null, ...data };
        challenges.push(challenge);
        return challenge;
      },
    },
  };
  let transaction = Promise.resolve();
  const database = { $transaction: work => {
    const current = transaction.then(() => work(tx));
    transaction = current.catch(() => {});
    return current;
  } };
  const submit = createFaceEvidenceService({ database, decodeEmbedding: value => value });
  const request = (probe = mismatched, challenge = challenges.at(-1)) => ({
    ...model, challengeNonce: challenge.nonce, completedChallengeType: challenge.faceAction,
    livenessPassed: !captureOnly, probeEmbedding: probe, qualityScore: 0.9,
  });
  return { record, attempt, challenges, request, submit: body => submit(3, 4, body),
    get verification() { return verification; },
    capture: (probe = mismatched) => submit(3, 4, request(probe)) };
};

test("two rounds of five mismatches then one manual capture produce a final rejection", async () => {
  const f = fixture();
  for (let capture = 1; capture <= 10; capture++) {
    const result = await f.capture();
    const expected = capture === 5 ? "RETRY_FACE_ROUND" : capture === 10 ? "MANUAL_FACE_FINAL" : "RETRY_FACE";
    assert.equal(result.nextStep, expected);
    assert.equal(result.faceCaptureNumber, capture + 1);
    assert.equal(f.record.status, "PENDING");
    assert.equal(f.attempt.status, "VERIFYING");
    assert.ok(result.faceChallenge.nonce);
  }
  const final = await f.capture();
  assert.equal(final.nextStep, "VIEW_RESULT");
  assert.equal(final.attendanceStatus, "REJECTED");
  assert.equal(f.attempt.status, "REJECTED");
  const replay = await f.capture(matched);
  assert.equal(replay.attendanceStatus, "REJECTED");
  assert.equal(f.challenges.filter(c => c.consumedAt).length, 11);
});

test("teacher review is requested only after the manual final photo also fails", async () => {
  const f = fixture({ allowManualReview: true });
  for (let capture = 1; capture <= 10; capture++) {
    assert.equal((await f.capture()).attemptStatus, "VERIFYING");
  }
  assert.equal((await f.capture()).attendanceStatus, "REVIEW");
});

for (const successfulCapture of [1, 4, 6, 11]) {
  test(`a match on capture ${successfulCapture} completes attendance immediately`, async () => {
    const f = fixture();
    for (let capture = 1; capture < successfulCapture; capture++) await f.capture();
    const result = await f.capture(matched);
    assert.equal(result.attemptStatus, "VERIFIED");
    assert.equal(result.attendanceStatus, "PRESENT");
    assert.equal(result.nextStep, "VIEW_RESULT");
    assert.equal(f.challenges.filter(c => c.consumedAt).length, successfulCapture);
  });
}

test("duplicate and concurrent network submissions consume one capture only", async () => {
  const f = fixture();
  const body = f.request();
  const [first, duplicate] = await Promise.all([f.submit(body), f.submit(body)]);
  assert.equal(first.faceChallenge.nonce, duplicate.faceChallenge.nonce);
  assert.equal(duplicate.faceCaptureNumber, 2);
  assert.equal(f.challenges.filter(c => c.consumedAt).length, 1);
  await f.capture();
  const oldReplay = await f.submit(body);
  assert.equal(oldReplay.faceCaptureNumber, 3);
  assert.equal(f.challenges.filter(c => c.consumedAt).length, 2);
});

test("arrival during the normal period remains present after processing crosses its boundary", async () => {
  const f = fixture({ crossesBoundary: true });
  assert.equal((await f.capture(matched)).attendanceStatus, "PRESENT");
});

test("arrival during the extra period is late", async () => {
  const f = fixture({ late: true });
  assert.equal((await f.capture(matched)).attendanceStatus, "LATE");
});

test("an invalid liveness result or nonce does not consume a capture", async () => {
  const f = fixture();
  await assert.rejects(f.submit({ ...f.request(), livenessPassed: false }), /livenessPassed/);
  await assert.rejects(f.submit({ ...f.request(), challengeNonce: "wrong-nonce" }), /challenge/);
  assert.equal(f.challenges.filter(c => c.consumedAt).length, 0);
});

test("capture-only mode uses the same retry budget and may succeed on the final photo", async () => {
  const f = fixture({ captureOnly: true });
  for (let capture = 1; capture <= 10; capture++) {
    assert.equal((await f.capture()).faceChallenge.type, "CAPTURE");
  }
  assert.equal((await f.capture(matched)).attendanceStatus, "PRESENT");
});

test("an expired challenge does not consume a capture", async () => {
  const f = fixture();
  f.challenges[0].expiresAt = new Date(0);
  await assert.rejects(f.capture(), { code: "FACE_CHALLENGE_INVALID" });
  assert.equal(f.challenges.filter(c => c.consumedAt).length, 0);
});

test("the late period still closes at the extended session deadline", async () => {
  const f = fixture();
  f.record.session.expiresAt = new Date(0);
  await assert.rejects(f.capture(matched), { code: "SESSION_NOT_ACTIVE" });
  assert.equal(f.challenges.filter(c => c.consumedAt).length, 0);
});

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]);

test("retry images are discarded and only the matching capture image is saved; replays cannot replace it", async () => {
  const f = fixture();
  const evidenceImageBase64 = jpeg.toString("base64");
  await f.submit({ ...f.request(), evidenceImageBase64 });
  assert.equal(f.verification.evidenceImage, undefined);
  await f.submit({ ...f.request(matched), evidenceImageBase64 });
  assert.deepEqual(f.verification.evidenceImage, jpeg);
  assert.equal(f.verification.evidenceMimeType, "image/jpeg");
  await f.submit({ ...f.request(matched), evidenceImageBase64: undefined });
  assert.deepEqual(f.verification.evidenceImage, jpeg);
});

for (const allowManualReview of [false, true]) {
  test(`final mismatch saves its image with manual review ${allowManualReview}`, async () => {
    const f = fixture({ allowManualReview });
    for (let index = 0; index < 10; index++) await f.capture();
    await f.submit({ ...f.request(), evidenceImageBase64: jpeg.toString("base64") });
    assert.deepEqual(f.verification.evidenceImage, jpeg);
    assert.equal(f.record.status, allowManualReview ? "REVIEW" : "REJECTED");
  });
}

test("invalid and oversized images are rejected before consuming a face challenge", async () => {
  const f = fixture();
  for (const evidenceImageBase64 of ["", "not-base64", Buffer.from("not jpeg").toString("base64"), Buffer.alloc(256 * 1024 + 1).toString("base64")]) {
    await assert.rejects(f.submit({ ...f.request(), evidenceImageBase64 }), { statusCode: 400 });
  }
  assert.equal(f.challenges.filter(challenge => challenge.consumedAt).length, 0);
  assert.equal(f.verification, null);
});


test("each capture retains the actual decision threshold when session configuration changes", async () => {
  const f = fixture();
  const first = await f.capture();
  assert.equal(first.faceMetrics.similarityThreshold, 0.8);
  assert.equal(first.faceMetrics.similarityScore, 0);
  assert.equal(first.faceMetrics.qualityScore, 0.9);
  assert.equal(first.faceMetrics.captureNumber, 1);
  assert.equal(first.faceMetrics.livenessRequired, true);
  assert.equal(first.faceMetrics.livenessPassed, true);
  assert.equal(first.faceMetrics.status, "NOT_MATCHED");
  assert.ok(first.faceMetrics.processedAt);

  f.record.session.config.faceSimilarityThreshold = 0.95;
  const second = await f.capture(matched);
  assert.equal(second.faceMetrics.similarityThreshold, 0.95);
  assert.equal(second.faceMetrics.similarityScore, 1);
  assert.equal(second.faceMetrics.captureNumber, 2);
  assert.equal(second.faceMetrics.status, "VERIFIED");
  assert.equal(f.challenges[0].verificationMetrics.similarityThreshold, 0.8);
  assert.equal(f.challenges[1].verificationMetrics.similarityThreshold, 0.95);
});

test("replayed capture submissions return the recorded metrics without recording another capture", async () => {
  const f = fixture();
  const request = f.request();
  const original = await f.submit(request);
  const replay = await f.submit(request);
  assert.deepEqual(replay.faceMetrics, original.faceMetrics);
  assert.equal(f.challenges.filter(c => c.verificationMetrics).length, 1);

  const verified = await f.capture(matched);
  f.record.session.config.faceSimilarityThreshold = 0.99;
  const finalReplay = await f.submit({ ...f.request(matched), qualityScore: 0.1 });
  assert.deepEqual(finalReplay.faceMetrics, verified.faceMetrics);
  assert.equal(f.challenges.filter(c => c.verificationMetrics).length, 2);
});

test("capture-only metrics distinguish a disabled liveness check from a failed check", async () => {
  const f = fixture({ captureOnly: true });
  const result = await f.capture(matched);
  assert.equal(result.faceMetrics.livenessRequired, false);
  assert.equal(result.faceMetrics.livenessPassed, null);
  assert.equal(result.faceMetrics.status, "VERIFIED");
});
