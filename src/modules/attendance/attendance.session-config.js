import { badRequest } from "./attendance.service.shared.js";

export const normalizeSessionConfig = (input = {}, current = {}) => {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("config must be an object");
  const defaults = {
    requireBle: true, requireFace: true, faceLivenessRequired: true,
    allowLate: true, allowManualReview: true, lateAfterMinutes: 5,
    bleMinScanCount: 3, bleScanDurationSeconds: 8, maxAttemptSeconds: 90, durationMinutes: 15,
    teacherReminderMinutes: 10,
  };
  const result = {};
  for (const key of ["requireBle", "requireFace", "faceLivenessRequired", "allowLate", "allowManualReview"]) {
    const value = input[key] === undefined ? current[key] ?? defaults[key] : input[key];
    if (typeof value !== "boolean") throw badRequest(`${key} must be a boolean`);
    result[key] = value;
  }
  const ranges = { lateAfterMinutes: [0, 240], bleMinScanCount: [1, 20], bleScanDurationSeconds: [1, 60], maxAttemptSeconds: [10, 180] };
  for (const [key, [min, max]] of Object.entries(ranges)) {
    const raw = input[key] !== undefined ? input[key] : current[key] ?? defaults[key];
    if (raw === null || typeof raw === "boolean" || raw === "") throw badRequest(`Invalid ${key}`);
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) throw badRequest(`${key} must be an integer from ${min} to ${max}`);
    result[key] = value;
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
