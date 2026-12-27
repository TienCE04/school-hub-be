import prisma from "../../../config/prisma.js";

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

const GLOBAL_CONFIG_ID = 1;
const DEFAULT_CACHE_TTL_MS = 60_000;

export const ATTENDANCE_CONFIG_FIELDS = [
  "faceSimilarityThreshold",
  "bleRssiThreshold",
  "bleMinScanCount",
  "bleScanDurationSeconds",
  "maxAttemptSeconds",
  "faceChallengeTtlSeconds",
  "bleTokenTtlSeconds",
  "bleTokenRotateSeconds",
  "faceCapturesPerRound",
  "faceAutomaticRounds",
  "faceAutoCaptureCount",
  "faceManualMaxAttempts",
  "faceRetentionDays",
  "faceLivenessEnabled",
  "faceChallengeEnabled",
  "faceEvidenceCloudinaryEnabled",
];

const FIELD_RULES = {
  faceSimilarityThreshold: { type: "float", min: 0, max: 1, nullable: true },
  bleRssiThreshold: { type: "int", min: -127, max: 0, nullable: true },
  bleMinScanCount: { type: "int", min: 1, max: 20, nullable: false },
  bleScanDurationSeconds: { type: "int", min: 1, max: 60, nullable: false },
  maxAttemptSeconds: { type: "int", min: 10, max: 180, nullable: false },
  faceChallengeTtlSeconds: { type: "int", min: 15, max: 180, nullable: false },
  bleTokenTtlSeconds: { type: "int", min: 30, max: 300, nullable: false },
  bleTokenRotateSeconds: { type: "int", min: 15, max: 240, nullable: false },
  faceCapturesPerRound: { type: "int", min: 1, max: 10, nullable: false },
  faceAutomaticRounds: { type: "int", min: 1, max: 5, nullable: false },
  faceAutoCaptureCount: { type: "int", min: 0, max: 20, nullable: true },
  faceManualMaxAttempts: { type: "int", min: 1, max: 20, nullable: true },
  faceRetentionDays: { type: "int", min: 1, max: 3650, nullable: false },
  faceLivenessEnabled: { type: "boolean", nullable: false },
  faceChallengeEnabled: { type: "boolean", nullable: false },
  faceEvidenceCloudinaryEnabled: { type: "boolean", nullable: false },
};

const validationError = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  error.code = "VALIDATION_ERROR";
  return error;
};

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

const pickConfigFromRow = (row) => {
  const defaults = getDefaultAttendanceRemoteConfig();
  if (!row) return defaults;
  return {
    faceSimilarityThreshold: parseOptionalFloat(row.faceSimilarityThreshold, 0, 1, defaults.faceSimilarityThreshold),
    bleRssiThreshold: parseOptionalInt(row.bleRssiThreshold, -127, 0, defaults.bleRssiThreshold),
    bleMinScanCount: parseOptionalInt(row.bleMinScanCount, 1, 20, defaults.bleMinScanCount),
    bleScanDurationSeconds: parseOptionalInt(row.bleScanDurationSeconds, 1, 60, defaults.bleScanDurationSeconds),
    maxAttemptSeconds: parseOptionalInt(row.maxAttemptSeconds, 10, 180, defaults.maxAttemptSeconds),
    faceChallengeTtlSeconds: parseOptionalInt(row.faceChallengeTtlSeconds, 15, 180, defaults.faceChallengeTtlSeconds),
    bleTokenTtlSeconds: parseOptionalInt(row.bleTokenTtlSeconds, 30, 300, defaults.bleTokenTtlSeconds),
    bleTokenRotateSeconds: parseOptionalInt(row.bleTokenRotateSeconds, 15, 240, defaults.bleTokenRotateSeconds),
    faceCapturesPerRound: parseOptionalInt(row.faceCapturesPerRound, 1, 10, defaults.faceCapturesPerRound),
    faceAutomaticRounds: parseOptionalInt(row.faceAutomaticRounds, 1, 5, defaults.faceAutomaticRounds),
    faceAutoCaptureCount: parseOptionalInt(row.faceAutoCaptureCount, 0, 20, defaults.faceAutoCaptureCount),
    faceManualMaxAttempts: parseOptionalInt(row.faceManualMaxAttempts, 1, 20, defaults.faceManualMaxAttempts),
    faceRetentionDays: parseOptionalInt(row.faceRetentionDays, 1, 3650, defaults.faceRetentionDays),
    faceLivenessEnabled: parseOptionalBoolean(row.faceLivenessEnabled, defaults.faceLivenessEnabled),
    faceChallengeEnabled: parseOptionalBoolean(row.faceChallengeEnabled, defaults.faceChallengeEnabled),
    faceEvidenceCloudinaryEnabled: parseOptionalBoolean(
      row.faceEvidenceCloudinaryEnabled,
      defaults.faceEvidenceCloudinaryEnabled,
    ),
  };
};

export const validateAttendanceRemoteConfigUpdate = (input = {}, current = getDefaultAttendanceRemoteConfig()) => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw validationError("config payload must be an object");
  }

  const next = { ...current };
  for (const field of ATTENDANCE_CONFIG_FIELDS) {
    if (!Object.hasOwn(input, field) || input[field] === undefined) continue;
    const rule = FIELD_RULES[field];
    const raw = input[field];

    if (rule.type === "boolean") {
      if (typeof raw !== "boolean") {
        throw validationError(`${field} must be a boolean`);
      }
      next[field] = raw;
      continue;
    }

    if (raw === null || raw === "") {
      if (rule.nullable) {
        next[field] = null;
        continue;
      }
      throw validationError(`${field} cannot be null`);
    }

    if (typeof raw === "boolean") {
      throw validationError(`${field} must be a number`);
    }

    const value = Number(raw);
    if (rule.type === "int") {
      if (!Number.isInteger(value) || value < rule.min || value > rule.max) {
        throw validationError(`${field} must be an integer from ${rule.min} to ${rule.max}`);
      }
    } else if (!Number.isFinite(value) || value < rule.min || value > rule.max) {
      throw validationError(`${field} must be a number from ${rule.min} to ${rule.max}`);
    }
    next[field] = value;
  }

  return next;
};

let cachedConfig = null;
let cachedAt = 0;
let inFlightFetch = null;
let configBroadcaster = null;
const CONFIG_SYNC_CHANNEL = "school-hub:attendance-config:updated";

const getCacheTtlMs = () => parseOptionalInt(
  process.env.ATTENDANCE_CONFIG_CACHE_TTL_MS,
  1_000,
  3_600_000,
  DEFAULT_CACHE_TTL_MS,
);

const setCachedConfig = (config) => {
  cachedConfig = { ...config };
  cachedAt = Date.now();
  return cachedConfig;
};

const fetchConfigFromDb = async (db = prisma) => {
  const row = await db.attendanceGlobalConfig.findUnique({ where: { id: GLOBAL_CONFIG_ID } });
  return row ? pickConfigFromRow(row) : null;
};

export const getCachedAttendanceRemoteConfig = () => cachedConfig ?? getDefaultAttendanceRemoteConfig();

export const getAttendanceRemoteConfig = async ({ forceRefresh = false, db = prisma } = {}) => {
  const now = Date.now();
  if (!forceRefresh && cachedConfig && now - cachedAt < getCacheTtlMs()) {
    return cachedConfig;
  }
  if (!inFlightFetch) {
    inFlightFetch = fetchConfigFromDb(db)
      .then((config) => setCachedConfig(config ?? getDefaultAttendanceRemoteConfig()))
      .catch((error) => {
        console.warn("Attendance global config DB fetch failed, fallback to defaults:", error?.message || error);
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
    console.warn("Warm attendance global config failed:", error?.message || error);
    return getDefaultAttendanceRemoteConfig();
  });

export const resetAttendanceRemoteConfigCache = () => {
  cachedConfig = null;
  cachedAt = 0;
  inFlightFetch = null;
};

/**
 * Synchronizes attendance global config updates across multiple backend instances
 * via Redis Pub/Sub so replicas update immediately instead of waiting for TTL expiry.
 */
export const initAttendanceRemoteConfigSync = ({ pubClient, subClient } = {}) => {
  if (!pubClient) return () => {};
  const subscriber = subClient || (typeof pubClient.duplicate === "function" ? pubClient.duplicate() : null);
  const ownsSubscriber = !subClient && Boolean(subscriber);

  const publishConfig = async (config) => {
    try {
      if (pubClient.status === "ready") {
        await pubClient.publish(CONFIG_SYNC_CHANNEL, JSON.stringify({ config }));
      }
    } catch (error) {
      console.warn("Failed to publish attendance config sync event:", error?.message || error);
    }
  };
  configBroadcaster = publishConfig;

  const onMessage = (channel, rawMessage) => {
    if (channel !== CONFIG_SYNC_CHANNEL) return;
    try {
      const parsed = JSON.parse(rawMessage);
      if (parsed?.config && typeof parsed.config === "object") {
        setCachedConfig(pickConfigFromRow(parsed.config));
      } else {
        resetAttendanceRemoteConfigCache();
      }
    } catch {
      resetAttendanceRemoteConfigCache();
    }
  };

  if (subscriber) {
    subscriber.on("error", () => {});
    subscriber.on("message", onMessage);
    subscriber.subscribe(CONFIG_SYNC_CHANNEL).catch(() => {});
  }

  return async () => {
    if (configBroadcaster === publishConfig) configBroadcaster = null;
    if (subscriber) {
      subscriber.off?.("message", onMessage);
      try {
        await subscriber.unsubscribe(CONFIG_SYNC_CHANNEL);
      } catch {
        // Ignore shutdown errors
      }
      if (ownsSubscriber) {
        subscriber.disconnect?.();
      }
    }
  };
};

const formatAdminResponse = (row, config) => ({
  config,
  defaults: getDefaultAttendanceRemoteConfig(),
  updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null,
  updatedById: row?.updatedById ?? null,
});

export const getAdminAttendanceConfig = async (db = prisma) => {
  const row = await db.attendanceGlobalConfig.findUnique({ where: { id: GLOBAL_CONFIG_ID } });
  const config = row ? pickConfigFromRow(row) : getDefaultAttendanceRemoteConfig();
  setCachedConfig(config);
  return formatAdminResponse(row, config);
};

export const updateAdminAttendanceConfig = async (userId, input = {}, db = prisma) => {
  const payload = input?.config && typeof input.config === "object" && !Array.isArray(input.config)
    ? input.config
    : input;
  const existing = await db.attendanceGlobalConfig.findUnique({ where: { id: GLOBAL_CONFIG_ID } });
  const current = existing ? pickConfigFromRow(existing) : getDefaultAttendanceRemoteConfig();
  const nextConfig = validateAttendanceRemoteConfigUpdate(payload, current);

  const row = await db.attendanceGlobalConfig.upsert({
    where: { id: GLOBAL_CONFIG_ID },
    create: { id: GLOBAL_CONFIG_ID, ...nextConfig, updatedById: userId ?? null },
    update: { ...nextConfig, updatedById: userId ?? null },
  });

  // Immediately refresh in-memory cache and broadcast to sibling instances
  setCachedConfig(nextConfig);
  void configBroadcaster?.(nextConfig);
  return formatAdminResponse(row, nextConfig);
};

export const resetAdminAttendanceConfig = async (userId, db = prisma) => {
  const defaults = getDefaultAttendanceRemoteConfig();
  const row = await db.attendanceGlobalConfig.upsert({
    where: { id: GLOBAL_CONFIG_ID },
    create: { id: GLOBAL_CONFIG_ID, ...defaults, updatedById: userId ?? null },
    update: { ...defaults, updatedById: userId ?? null },
  });

  setCachedConfig(defaults);
  void configBroadcaster?.(defaults);
  return formatAdminResponse(row, defaults);
};
