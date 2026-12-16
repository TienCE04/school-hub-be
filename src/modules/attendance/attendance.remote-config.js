import { getFirebaseAdmin } from "../../config/firebase.js";

export const ATTENDANCE_REMOTE_CONFIG_KEYS = {
  faceSimilarityThreshold: "attendance_face_similarity_threshold",
  bleRssiThreshold: "attendance_ble_rssi_threshold",
  bleMinScanCount: "attendance_ble_min_scan_count",
  bleScanDurationSeconds: "attendance_ble_scan_duration_seconds",
  maxAttemptSeconds: "attendance_max_attempt_seconds",
  faceChallengeTtlSeconds: "attendance_face_challenge_ttl_seconds",
  bleTokenTtlSeconds: "attendance_ble_token_ttl_seconds",
  bleTokenRotateSeconds: "attendance_ble_token_rotate_seconds",
  faceCapturesPerRound: "attendance_face_captures_per_round",
  faceAutomaticRounds: "attendance_face_automatic_rounds",
  faceAutoCaptureCount: "attendance_face_auto_capture_count",
  faceManualMaxAttempts: "attendance_face_manual_max_attempts",
  faceRetentionDays: "attendance_face_retention_days",
  faceLivenessEnabled: "attendance_face_liveness_enabled",
  faceChallengeEnabled: "attendance_face_challenge_enabled",
  faceEvidenceCloudinaryEnabled: "attendance_face_evidence_cloudinary_enabled",
};

const DEFAULT_CACHE_TTL_MS = 60_000;

const parseOptionalFloat = (raw, min, max, fallback) => {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
};

const parseOptionalInt = (raw, min, max, fallback) => {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
};

const parseOptionalBoolean = (raw, fallback) => {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  if (typeof raw === "boolean") return raw;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return fallback;
};

export const getDefaultAttendanceRemoteConfig = () => ({
  faceSimilarityThreshold: parseOptionalFloat(process.env.ATTENDANCE_FACE_SIMILARITY_THRESHOLD, 0, 1, null),
  bleRssiThreshold: null,
  bleMinScanCount: 3,
  bleScanDurationSeconds: 8,
  maxAttemptSeconds: 90,
  faceChallengeTtlSeconds: 60,
  bleTokenTtlSeconds: 90,
  bleTokenRotateSeconds: 60,
  faceCapturesPerRound: 5,
  faceAutomaticRounds: 2,
  faceAutoCaptureCount: null,
  faceManualMaxAttempts: null,
  faceRetentionDays: parseOptionalInt(process.env.ATTENDANCE_FACE_RETENTION_DAYS, 1, 3650, 365),
  faceLivenessEnabled: true,
  faceChallengeEnabled: true,
  faceEvidenceCloudinaryEnabled: parseOptionalBoolean(
    process.env.ATTENDANCE_FACE_EVIDENCE_CLOUDINARY_ENABLED,
    false,
  ),
});

export const parseAttendanceRemoteConfigValues = (rawValues = {}) => {
  const defaults = getDefaultAttendanceRemoteConfig();
  return {
    faceSimilarityThreshold: parseOptionalFloat(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.faceSimilarityThreshold],
      0,
      1,
      defaults.faceSimilarityThreshold,
    ),
    bleRssiThreshold: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.bleRssiThreshold],
      -127,
      0,
      defaults.bleRssiThreshold,
    ),
    bleMinScanCount: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.bleMinScanCount],
      1,
      20,
      defaults.bleMinScanCount,
    ),
    bleScanDurationSeconds: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.bleScanDurationSeconds],
      1,
      60,
      defaults.bleScanDurationSeconds,
    ),
    maxAttemptSeconds: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.maxAttemptSeconds],
      10,
      180,
      defaults.maxAttemptSeconds,
    ),
    faceChallengeTtlSeconds: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.faceChallengeTtlSeconds],
      15,
      180,
      defaults.faceChallengeTtlSeconds,
    ),
    bleTokenTtlSeconds: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.bleTokenTtlSeconds],
      30,
      300,
      defaults.bleTokenTtlSeconds,
    ),
    bleTokenRotateSeconds: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.bleTokenRotateSeconds],
      15,
      240,
      defaults.bleTokenRotateSeconds,
    ),
    faceCapturesPerRound: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.faceCapturesPerRound],
      1,
      10,
      defaults.faceCapturesPerRound,
    ),
    faceAutomaticRounds: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.faceAutomaticRounds],
      1,
      5,
      defaults.faceAutomaticRounds,
    ),
    faceAutoCaptureCount: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.faceAutoCaptureCount],
      0,
      20,
      defaults.faceAutoCaptureCount,
    ),
    faceManualMaxAttempts: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.faceManualMaxAttempts],
      1,
      20,
      defaults.faceManualMaxAttempts,
    ),
    faceRetentionDays: parseOptionalInt(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.faceRetentionDays],
      1,
      3650,
      defaults.faceRetentionDays,
    ),
    faceLivenessEnabled: parseOptionalBoolean(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.faceLivenessEnabled],
      defaults.faceLivenessEnabled,
    ),
    faceChallengeEnabled: parseOptionalBoolean(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.faceChallengeEnabled],
      defaults.faceChallengeEnabled,
    ),
    faceEvidenceCloudinaryEnabled: parseOptionalBoolean(
      rawValues[ATTENDANCE_REMOTE_CONFIG_KEYS.faceEvidenceCloudinaryEnabled],
      defaults.faceEvidenceCloudinaryEnabled,
    ),
  };
};

const extractTemplateValues = (template) => {
  const values = {};
  const collectParams = (params = {}) => {
    for (const [key, param] of Object.entries(params)) {
      const value = param?.defaultValue?.value;
      if (value !== undefined) values[key] = value;
    }
  };
  if (template?.parameters) collectParams(template.parameters);
  if (template?.parameterGroups) {
    for (const group of Object.values(template.parameterGroups)) {
      if (group?.parameters) collectParams(group.parameters);
    }
  }
  return values;
};

let cachedConfig = null;
let cachedAt = 0;
let inFlightFetch = null;

const getCacheTtlMs = () => parseOptionalInt(
  process.env.FIREBASE_REMOTE_CONFIG_CACHE_TTL_MS,
  1_000,
  3_600_000,
  DEFAULT_CACHE_TTL_MS,
);

const fetchRawValuesFromFirebase = async () => {
  const admin = getFirebaseAdmin();
  if (!admin) return null;
  const remoteConfig = admin.remoteConfig();
  const merged = {};
  let loadedAny = false;

  try {
    const clientTemplate = await remoteConfig.getTemplate();
    Object.assign(merged, extractTemplateValues(clientTemplate));
    loadedAny = true;
  } catch (error) {
    console.warn("Firebase Remote Config client template fetch failed:", error?.message || error);
  }

  try {
    if (typeof remoteConfig.getServerTemplate === "function") {
      const serverTemplate = await remoteConfig.getServerTemplate();
      const evaluated = serverTemplate.evaluate();
      for (const key of Object.values(ATTENDANCE_REMOTE_CONFIG_KEYS)) {
        const raw = evaluated.getString(key);
        if (raw !== "") merged[key] = raw;
      }
      loadedAny = true;
    }
  } catch {
    // Server Remote Config template is optional; ignore when not configured in Firebase Console.
  }

  return loadedAny ? merged : null;
};

export const getCachedAttendanceRemoteConfig = () => cachedConfig ?? getDefaultAttendanceRemoteConfig();

export const getAttendanceRemoteConfig = async ({ forceRefresh = false } = {}) => {
  const now = Date.now();
  if (!forceRefresh && cachedConfig && now - cachedAt < getCacheTtlMs()) {
    return cachedConfig;
  }
  if (!inFlightFetch) {
    inFlightFetch = fetchRawValuesFromFirebase()
      .then((rawValues) => {
        if (rawValues) {
          cachedConfig = parseAttendanceRemoteConfigValues(rawValues);
          cachedAt = Date.now();
        } else if (!cachedConfig) {
          cachedConfig = getDefaultAttendanceRemoteConfig();
          cachedAt = Date.now();
        }
        return cachedConfig;
      })
      .catch((error) => {
        console.warn("Attendance Remote Config fallback to defaults:", error?.message || error);
        return cachedConfig ?? getDefaultAttendanceRemoteConfig();
      })
      .finally(() => {
        inFlightFetch = null;
      });
  }
  return inFlightFetch;
};

export const warmAttendanceRemoteConfig = () =>
  getAttendanceRemoteConfig({ forceRefresh: true }).catch((error) => {
    console.warn("Warm attendance Remote Config failed:", error?.message || error);
    return getDefaultAttendanceRemoteConfig();
  });

export const resetAttendanceRemoteConfigCache = () => {
  cachedConfig = null;
  cachedAt = 0;
  inFlightFetch = null;
};
