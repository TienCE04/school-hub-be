import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ATTENDANCE_REMOTE_CONFIG_KEYS,
  parseAttendanceRemoteConfigValues,
} from "../src/modules/attendance/attendance.remote-config.js";
import {
  CAMERA_SINGLE_FRONT_METHOD,
  getFaceEnrollmentMethod,
  hasUsableFaceSampleSet,
} from "../src/modules/attendance/attendance.checkin.shared.js";
import { normalizeSessionConfig } from "../src/modules/attendance/attendance.session-config.js";
import { getFaceRetryLimits, getFaceRetryStep } from "../src/modules/attendance/attendance.face-retry.js";
import { createFaceEvidenceImageService } from "../src/modules/attendance/attendance.face-checkin.service.js";

test("parseAttendanceRemoteConfigValues parses valid Firebase string values and falls back on invalid ones", () => {
  const parsed = parseAttendanceRemoteConfigValues({
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceSimilarityThreshold]: "0.78",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.bleRssiThreshold]: "-75",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.bleMinScanCount]: "4",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.bleScanDurationSeconds]: "6",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.maxAttemptSeconds]: "120",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceChallengeTtlSeconds]: "45",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.bleTokenTtlSeconds]: "120",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.bleTokenRotateSeconds]: "45",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceCapturesPerRound]: "3",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceAutomaticRounds]: "1",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceRetentionDays]: "180",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceLivenessEnabled]: "false",
  });

  assert.equal(parsed.faceSimilarityThreshold, 0.78);
  assert.equal(parsed.bleRssiThreshold, -75);
  assert.equal(parsed.bleMinScanCount, 4);
  assert.equal(parsed.bleScanDurationSeconds, 6);
  assert.equal(parsed.maxAttemptSeconds, 120);
  assert.equal(parsed.faceChallengeTtlSeconds, 45);
  assert.equal(parsed.bleTokenTtlSeconds, 120);
  assert.equal(parsed.bleTokenRotateSeconds, 45);
  assert.equal(parsed.faceCapturesPerRound, 3);
  assert.equal(parsed.faceAutomaticRounds, 1);
  assert.equal(parsed.faceRetentionDays, 180);
  assert.equal(parsed.faceLivenessEnabled, false);

  const invalid = parseAttendanceRemoteConfigValues({
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceSimilarityThreshold]: "5.0",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.bleRssiThreshold]: "99",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.bleMinScanCount]: "0",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceLivenessEnabled]: "not-a-bool",
  });
  assert.equal(invalid.bleRssiThreshold, null);
  assert.equal(invalid.bleMinScanCount, 3);
  assert.equal(invalid.faceLivenessEnabled, true);
});

test("single frontal photo sample set is accepted and identified as CAMERA_1_FRONT", () => {
  assert.equal(hasUsableFaceSampleSet([{ sampleType: "FRONT" }]), true);
  assert.equal(getFaceEnrollmentMethod([{ sampleType: "FRONT" }]), CAMERA_SINGLE_FRONT_METHOD);
  assert.equal(hasUsableFaceSampleSet([{ sampleType: "LEFT" }]), false);
  assert.equal(getFaceEnrollmentMethod([{ sampleType: "PROFILE_AVATAR" }]), "PROFILE_AVATAR");
  assert.equal(
    getFaceEnrollmentMethod([
      { sampleType: "FRONT" },
      { sampleType: "LEFT" },
      { sampleType: "RIGHT" },
    ]),
    "CAMERA_3_POSE",
  );
});

test("normalizeSessionConfig applies remote defaults when input omits threshold fields", () => {
  const normalized = normalizeSessionConfig({}, {}, {
    faceLivenessEnabled: false,
    bleMinScanCount: 5,
    bleScanDurationSeconds: 6,
    maxAttemptSeconds: 120,
    bleRssiThreshold: -72,
    faceSimilarityThreshold: 0.76,
    faceChallengeTtlSeconds: 45,
  });

  assert.equal(normalized.faceLivenessRequired, false);
  assert.equal(normalized.bleMinScanCount, 5);
  assert.equal(normalized.bleScanDurationSeconds, 6);
  assert.equal(normalized.maxAttemptSeconds, 120);
  assert.equal(normalized.bleRssiThreshold, -72);
  assert.equal(normalized.faceSimilarityThreshold, 0.76);
  assert.equal(normalized.faceLivenessChallengeSeconds, 45);
});

test("attendance_face_auto_capture_count overrides the default 10 automatic captures", () => {
  const parsed = parseAttendanceRemoteConfigValues({
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceAutoCaptureCount]: "4",
  });
  assert.equal(parsed.faceAutoCaptureCount, 4);

  const limits = getFaceRetryLimits({ autoCaptureCount: parsed.faceAutoCaptureCount });
  assert.equal(limits.autoCaptureCount, 4);
  assert.equal(limits.maxCaptures, 5);
  assert.equal(getFaceRetryStep(1, limits), "RETRY_FACE");
  assert.equal(getFaceRetryStep(3, limits), "RETRY_FACE");
  assert.equal(getFaceRetryStep(4, limits), "MANUAL_FACE_FINAL");
  assert.equal(getFaceRetryStep(5, limits), null);
});

test("deferred uploadFaceEvidenceImage saves evidence once for finalized attempt and is idempotent", async () => {
  const validJpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]).toString("base64");
  const verification = { status: "VERIFIED", evidenceImage: null, evidenceMimeType: null };
  const tx = {
    $queryRaw: async () => [],
    attendanceAttempt: {
      findUnique: async ({ select }) => (select
        ? { record: { studentId: 3, sessionId: 1 } }
        : { id: 4, record: { studentId: 3, sessionId: 1, session: { config: {}, device: null } }, faceVerification: verification }),
    },
    attendanceFaceVerification: {
      update: async ({ data }) => {
        Object.assign(verification, data);
        return verification;
      },
    },
  };
  const upload = createFaceEvidenceImageService({ database: { $transaction: (fn) => fn(tx) } });

  const first = await upload(3, 4, { evidenceImageBase64: validJpegBase64 });
  assert.deepEqual(first, { attemptId: 4, saved: true, idempotent: false });
  assert.ok(Buffer.isBuffer(verification.evidenceImage));
  assert.equal(verification.evidenceMimeType, "image/jpeg");

  const second = await upload(3, 4, { evidenceImageBase64: validJpegBase64 });
  assert.deepEqual(second, { attemptId: 4, saved: true, idempotent: true });
});

test("attendance_face_manual_max_attempts and attendance_face_challenge_enabled parse and apply cleanly", () => {
  const parsed = parseAttendanceRemoteConfigValues({
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceManualMaxAttempts]: "3",
    [ATTENDANCE_REMOTE_CONFIG_KEYS.faceChallengeEnabled]: "false",
  });
  assert.equal(parsed.faceManualMaxAttempts, 3);
  assert.equal(parsed.faceChallengeEnabled, false);

  const normalized = normalizeSessionConfig({}, {}, parsed);
  assert.equal(normalized.faceLivenessRequired, false);

  const manualLimits = getFaceRetryLimits({
    autoCaptureCount: parsed.faceManualMaxAttempts - 1,
    capturesPerRound: parsed.faceManualMaxAttempts,
    automaticRounds: 1,
  });
  assert.equal(manualLimits.maxCaptures, 3);
  assert.equal(getFaceRetryStep(1, manualLimits), "RETRY_FACE");
  assert.equal(getFaceRetryStep(2, manualLimits), "MANUAL_FACE_FINAL");
  assert.equal(getFaceRetryStep(3, manualLimits), null);
});
