import { badRequest } from "../shared/attendance.service.shared.js";

export const normalizeSessionConfig = (input = {}, current = {}, remoteDefaults = {}) => {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("config must be an object");
  const defaults = {
    requireBle: true,
    requireFace: true,
    faceLivenessRequired: (remoteDefaults.faceLivenessEnabled ?? true) && (remoteDefaults.faceChallengeEnabled ?? true),
    allowLate: true,
    allowManualReview: true,
    lateAfterMinutes: 5,
    bleMinScanCount: remoteDefaults.bleMinScanCount ?? 3,
    bleScanDurationSeconds: remoteDefaults.bleScanDurationSeconds ?? 8,
    maxAttemptSeconds: remoteDefaults.maxAttemptSeconds ?? 90,
    durationMinutes: 15,
    teacherReminderMinutes: 10,
    bleRssiThreshold: remoteDefaults.bleRssiThreshold ?? null,
    faceSimilarityThreshold: remoteDefaults.faceSimilarityThreshold ?? null,
    faceLivenessChallengeSeconds: remoteDefaults.faceChallengeTtlSeconds ?? 60,
  };
  const result = {};
  for (const key of ["requireBle", "requireFace", "faceLivenessRequired", "allowLate", "allowManualReview"]) {
    const value = input[key] === undefined ? current[key] ?? defaults[key] : input[key];
    if (typeof value !== "boolean") throw badRequest(`${key} must be a boolean`);
    result[key] = value;
  }
  const ranges = {
    lateAfterMinutes: [0, 240],
    bleMinScanCount: [1, 20],
    bleScanDurationSeconds: [1, 60],
    maxAttemptSeconds: [10, 180],
    faceLivenessChallengeSeconds: [15, 180],
  };
  for (const [key, [min, max]] of Object.entries(ranges)) {
    const raw = input[key] !== undefined ? input[key] : current[key] ?? defaults[key];
    if (raw === null || typeof raw === "boolean" || raw === "") throw badRequest(`Invalid ${key}`);
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) throw badRequest(`${key} must be an integer from ${min} to ${max}`);
    result[key] = value;
  }
  const rawRssi = input.bleRssiThreshold !== undefined
    ? input.bleRssiThreshold
    : current.bleRssiThreshold ?? defaults.bleRssiThreshold;
  if (rawRssi !== null && rawRssi !== undefined && rawRssi !== "") {
    if (typeof rawRssi === "boolean") throw badRequest("Invalid bleRssiThreshold");
    const rssi = Number(rawRssi);
    if (!Number.isInteger(rssi) || rssi < -127 || rssi > 0) {
      throw badRequest("bleRssiThreshold must be an integer from -127 to 0");
    }
    result.bleRssiThreshold = rssi;
  } else {
    result.bleRssiThreshold = null;
  }
  const rawSimilarity = input.faceSimilarityThreshold !== undefined
    ? input.faceSimilarityThreshold
    : current.faceSimilarityThreshold ?? defaults.faceSimilarityThreshold;
  if (rawSimilarity !== null && rawSimilarity !== undefined && rawSimilarity !== "") {
    if (typeof rawSimilarity === "boolean") throw badRequest("Invalid faceSimilarityThreshold");
    const similarity = Number(rawSimilarity);
    if (!Number.isFinite(similarity) || similarity < 0 || similarity > 1) {
      throw badRequest("faceSimilarityThreshold must be a number from 0 to 1");
    }
    result.faceSimilarityThreshold = similarity;
  } else {
    result.faceSimilarityThreshold = null;
  }
  const rawDuration = input.durationMinutes === undefined ? current.durationMinutes ?? defaults.durationMinutes : input.durationMinutes;
  if (rawDuration === null || typeof rawDuration === "boolean" || rawDuration === "") throw badRequest("Invalid durationMinutes");
  result.durationMinutes = Number(rawDuration);
  if (![15, 20].includes(result.durationMinutes)) throw badRequest("durationMinutes must be 15 or 20");
  if (input.notifyTeacherBefore !== undefined && typeof input.notifyTeacherBefore !== "boolean") {
    throw badRequest("notifyTeacherBefore must be a boolean");
  }
  const notify = input.notifyTeacherBefore ?? (Object.hasOwn(current, "teacherReminderMinutes") ? current.teacherReminderMinutes !== null : true);
  const reminder = Number(input.teacherReminderMinutes ?? current.teacherReminderMinutes ?? 10);
  if (notify && ![5, 10, 15, 20].includes(reminder)) throw badRequest("teacherReminderMinutes must be 5, 10, 15, or 20");
  result.teacherReminderMinutes = notify ? reminder : null;
  return result;
};
