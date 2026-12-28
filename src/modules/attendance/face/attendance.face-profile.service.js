import prisma from "../../../config/prisma.js";
import { getRecordFaceHistories, legacyFaceMetrics } from "./attendance.face-metrics.js";
import { encryptFaceEmbedding } from "./face-embedding.crypto.js";
import { getAttendanceRemoteConfig } from "../shared/attendance.remote-config.js";
import {
  addAuditLog, badRequest, CAMERA_SINGLE_FRONT_METHOD, conflict, FACE_SAMPLE_TYPES, getRetentionDays,
  getFaceEnrollmentMethod, isFaceProfileUsable, normalizeEmbedding, notFound,
  parseDateTime, parseId, PROFILE_AVATAR_SAMPLE_TYPE, REQUIRED_SAMPLE_TYPES,
  SINGLE_FRONT_SAMPLE_TYPE, toIso,
} from "../checkin/attendance.checkin.shared.js";

export const getStudentSessionDetail = async (studentId, rawSessionId) => {
  const sessionId = parseId(rawSessionId, "sessionId");
  const now = new Date();
  const [session, remoteConfig] = await Promise.all([
    prisma.attendanceSession.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        sessionCode: true,
        classId: true,
        attendanceDate: true,
        startsAt: true,
        expiresAt: true,
        reminderAt: true,
        status: true,
        class: { select: { name: true, code: true } },
        subject: { select: { title: true, subjectCode: true, location: true } },
        teacher: { select: { name: true } },
        config: {
          select: {
            requireFace: true,
            faceLivenessRequired: true,
            bleMinScanCount: true,
            bleScanDurationSeconds: true,
          },
        },
        participants: {
          where: { studentId },
          take: 1,
          select: { status: true },
        },
        records: {
          where: { studentId },
          take: 1,
          select: {
            id: true,
            status: true,
            verificationStatus: true,
            checkedInAt: true,
            source: true,
            reviewedAt: true,
            reviewNote: true,
            _count: { select: { attempts: true } },
            attempts: {
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              take: 5,
              select: { status: true, createdAt: true, errorCode: true, errorMessage: true },
            },
          },
        },
      },
    }),
    getAttendanceRemoteConfig(),
  ]);
  if (!session) throw notFound("Không tìm thấy phiên điểm danh");

  const participant = session.participants[0] || null;
  const isUpcomingWindow = ["DRAFT", "SCHEDULED"].includes(session.status)
    && session.reminderAt > now
    && session.reminderAt <= new Date(now.getTime() + 15 * 60_000);
  const record = session.records[0] || null;
  const attendanceStatus = record?.status || "PENDING";
  const needsClassMemberCheck = participant?.status !== "ACTIVE" && isUpcomingWindow;
  const needsFaceProfileCheck = Boolean(session.config?.requireFace)
    && ["DRAFT", "SCHEDULED", "ACTIVE"].includes(session.status)
    && attendanceStatus === "PENDING";

  const [classMember, faceProfile] = await Promise.all([
    needsClassMemberCheck
      ? prisma.classMember.findUnique({
        where: { userId_classId: { userId: studentId, classId: session.classId } },
        select: { status: true },
      })
      : null,
    needsFaceProfileCheck
      ? prisma.faceProfile.findUnique({
        where: { userId: studentId },
        select: {
          status: true,
          consentRevokedAt: true,
          retentionExpiresAt: true,
          samples: { where: { isActive: true }, select: { sampleType: true } },
        },
      })
      : null,
  ]);

  const canView = participant?.status === "ACTIVE" || (classMember?.status === "ACTIVE" && isUpcomingWindow);
  if (!canView) throw notFound("Không tìm thấy phiên điểm danh");

  const faceReady = needsFaceProfileCheck ? isFaceProfileUsable(faceProfile, now) : true;
  const [histories, evidence, latestFaceAttempt] = await Promise.all([
    getRecordFaceHistories(prisma, record ? [record.id] : []),
    record ? prisma.attendanceAttempt.findFirst({
      where: { recordId: record.id, faceVerification: { is: { OR: [
        { evidenceUrl: { not: null } }, { evidenceMimeType: { not: null } },
      ] } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true },
    }) : null,
    record ? prisma.attendanceAttempt.findFirst({
      where: { recordId: record.id, faceVerification: { is: { processedAt: { not: null } } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, faceVerification: { select: {
        processedAt: true, similarityScore: true, qualityScore: true,
        challengeType: true, status: true, failureReason: true,
      } } },
    }) : null,
  ]);
  const history = histories.get(record?.id) || [];
  const legacy = legacyFaceMetrics(latestFaceAttempt);
  return {
    faceVerificationHistory: history.length ? history : legacy ? [legacy] : [],
    hasEvidenceImage: Boolean(evidence),
    evidenceImageUrl: evidence ? `/api/attendance/records/${record.id}/evidence-image` : null,
    sessionId: session.id,
    // The student must match this session when several teacher phones are advertising nearby.
    // sessionCode is an identifier only; the short-lived BLE token remains the secret.
    sessionCode: session.sessionCode,
    className: session.class?.name || "",
    classCode: session.class?.code || "",
    subjectName: session.subject?.title || session.subject?.subjectCode || "Môn học",
    teacherName: session.teacher?.name || "",
    attendanceDate: toIso(session.attendanceDate),
    startsAt: toIso(session.startsAt),
    expiresAt: toIso(session.expiresAt),
    room: session.subject?.location || "",
    status: session.status,
    attendanceStatus,
    verificationStatus: record?.verificationStatus || "NOT_STARTED",
    checkedInAt: toIso(record?.checkedInAt),
    source: record?.source ?? null,
    reviewedAt: toIso(record?.reviewedAt),
    reviewNote: record?.reviewNote ?? null,
    attemptCount: record?._count.attempts ?? 0,
    recentAttempts: (record?.attempts ?? []).map((attempt) => ({
      status: attempt.status,
      createdAt: toIso(attempt.createdAt),
      reasonCode: attempt.errorCode,
      message: attempt.errorMessage,
    })),
    checkInAvailable: session.status === "ACTIVE"
      && session.startsAt <= now
      && session.expiresAt > now
      && record?.status === "PENDING"
      && (!session.config?.requireFace || faceReady),
    faceProfileRequired: Boolean(session.config?.requireFace),
    faceProfileReady: faceReady,
    faceLivenessRequired: remoteConfig.faceLivenessEnabled !== false
      && remoteConfig.faceChallengeEnabled !== false
      && session.config?.faceLivenessRequired !== false,
    bleMinScanCount: session.config?.bleMinScanCount || remoteConfig.bleMinScanCount || 1,
    bleScanDurationSeconds: session.config?.bleScanDurationSeconds || remoteConfig.bleScanDurationSeconds || 0,
  };
};

// Ghi nhận sự đồng ý xử lý dữ liệu sinh trắc học theo phiên bản (consentVersion) trước khi đăng ký khuôn mặt
export const recordFaceConsent = async (studentId, body = {}) => {
  const consentVersion = String(body.consentVersion || "").trim();
  const purposes = body.purposes;
  if (!consentVersion || consentVersion.length > 40) throw badRequest("consentVersion must be 1-40 characters");
  if (!Array.isArray(purposes) || purposes.length !== 1 || purposes[0] !== "ATTENDANCE_FACE_VERIFICATION") {
    throw badRequest("purposes must include ATTENDANCE_FACE_VERIFICATION only");
  }

  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.faceProfile.findUnique({ where: { userId: studentId } });
    const existingUsable = existing?.status === "ACTIVE"
      && !existing.consentRevokedAt
      && (!existing.retentionExpiresAt || existing.retentionExpiresAt > now);
    if (existingUsable) {
      throw conflict("FACE_PROFILE_ALREADY_ENROLLED", "Hồ sơ khuôn mặt đã được đăng ký");
    }
    if (existing?.status === "PENDING" && existing.consentVersion === consentVersion && existing.consentAt) {
      return { profile: existing, idempotent: true };
    }
    if (existing) await tx.faceEmbeddingSample.deleteMany({ where: { profileId: existing.id } });

    const profile = await tx.faceProfile.upsert({
      where: { userId: studentId },
      create: {
        userId: studentId,
        status: "PENDING",
        consentAt: now,
        consentVersion,
        consentRevokedAt: null,
        revokedReason: null,
      },
      update: {
        status: "PENDING",
        consentAt: now,
        consentVersion,
        consentRevokedAt: null,
        retentionExpiresAt: null,
        revokedReason: null,
        modelName: null,
        modelVersion: null,
        enrolledAt: null,
      },
    });
    await addAuditLog(tx, {
      actorId: studentId,
      action: "ENROLL_FACE",
      entityType: "FaceProfile",
      entityId: profile.id,
      metadata: { stage: "CONSENT_RECORDED", consentVersion, purposes },
    });
    return { profile, idempotent: false };
  });

  return {
    status: result.profile.status,
    consentAt: toIso(result.profile.consentAt),
    consentVersion: result.profile.consentVersion,
    purpose: "ATTENDANCE_FACE_VERIFICATION",
    idempotent: result.idempotent,
  };
};

// Lưu hồ sơ khuôn mặt mới (replaceExisting=false) hoặc thay thế hồ sơ đang hoạt động (replaceExisting=true).
// Hỗ trợ 3 kiểu đăng ký: PROFILE_AVATAR (1 ảnh đại diện), CAMERA_1_FRONT (1 ảnh thẳng), CAMERA_3_POSE (FRONT/LEFT/RIGHT + tùy chọn EXTRA).
const saveFaceEnrollment = async (studentId, body = {}, replaceExisting = false) => {
  const consentVersion = replaceExisting ? String(body.consentVersion || "").trim() : null;
  if (replaceExisting && (!consentVersion || consentVersion.length > 40
      || !Array.isArray(body.purposes) || body.purposes.length !== 1
      || body.purposes[0] !== "ATTENDANCE_FACE_VERIFICATION")) {
    throw badRequest("Re-enrollment requires consentVersion and ATTENDANCE_FACE_VERIFICATION consent");
  }
  const samples = body.samples;
  if (!Array.isArray(samples) || samples.length < 1 || samples.length > 4) {
    throw badRequest("samples must contain one profile avatar or three required poses and at most one EXTRA sample");
  }

  const normalized = samples.map((sample, index) => {
    if (!sample || typeof sample !== "object" || Array.isArray(sample)) throw badRequest(`samples[${index}] is invalid`);
    const sampleType = String(sample.sampleType || "").trim().toUpperCase();
    if (!FACE_SAMPLE_TYPES.includes(sampleType)) throw badRequest(`samples[${index}].sampleType is invalid`);
    const modelName = String(sample.modelName || "").trim();
    const modelVersion = String(sample.modelVersion || "").trim();
    if (!modelName || modelName.length > 80 || !modelVersion || modelVersion.length > 80) {
      throw badRequest(`samples[${index}] must specify modelName and modelVersion`);
    }
    const { vector, dimension } = normalizeEmbedding(sample.embedding, `samples[${index}].embedding`);
    const qualityScore = sample.qualityScore == null
      ? null
      : Number(sample.qualityScore);
    if (qualityScore !== null && (!Number.isFinite(qualityScore) || qualityScore < 0 || qualityScore > 1)) {
      throw badRequest(`samples[${index}].qualityScore must be between 0 and 1`);
    }
    return {
      sampleType,
      modelName,
      modelVersion,
      dimension,
      vector,
      qualityScore,
      yaw: sample.yaw == null ? null : Number(sample.yaw),
      pitch: sample.pitch == null ? null : Number(sample.pitch),
      roll: sample.roll == null ? null : Number(sample.roll),
      capturedAt: parseDateTime(sample.capturedAt, `samples[${index}].capturedAt`, { optional: true }),
    };
  });

  // Kiểm tra tính hợp lệ của tổ hợp góc chụp và đồng nhất modelName/modelVersion/dimension giữa các mẫu
  const sampleTypes = normalized.map((sample) => sample.sampleType);
  const isAvatarEnrollment = sampleTypes.length === 1 && sampleTypes[0] === PROFILE_AVATAR_SAMPLE_TYPE;
  const isSingleFrontEnrollment = sampleTypes.length === 1 && sampleTypes[0] === SINGLE_FRONT_SAMPLE_TYPE;
  const isCameraEnrollment = sampleTypes.length >= REQUIRED_SAMPLE_TYPES.length
    && sampleTypes.length <= REQUIRED_SAMPLE_TYPES.length + 1
    && REQUIRED_SAMPLE_TYPES.every((required) => sampleTypes.includes(required))
    && !sampleTypes.includes(PROFILE_AVATAR_SAMPLE_TYPE);
  if (new Set(sampleTypes).size !== sampleTypes.length
      || (!isAvatarEnrollment && !isSingleFrontEnrollment && !isCameraEnrollment)) {
    throw badRequest("Enrollment must contain only PROFILE_AVATAR, FRONT, or FRONT, LEFT, RIGHT and optionally EXTRA");
  }
  const enrollmentMethod = isAvatarEnrollment
    ? PROFILE_AVATAR_SAMPLE_TYPE
    : isSingleFrontEnrollment
      ? CAMERA_SINGLE_FRONT_METHOD
      : "CAMERA_3_POSE";
  const modelName = normalized[0].modelName;
  const modelVersion = normalized[0].modelVersion;
  const dimension = normalized[0].dimension;
  if (normalized.some((sample) => sample.modelName !== modelName
      || sample.modelVersion !== modelVersion
      || sample.dimension !== dimension)) {
    throw badRequest("All enrollment samples must use the same model, version and embedding dimension");
  }

  const remoteConfig = await getAttendanceRemoteConfig();
  const now = new Date();
  const retentionExpiresAt = new Date(
    now.getTime() + getRetentionDays(remoteConfig.faceRetentionDays) * 24 * 60 * 60 * 1000,
  );

  // Thực thi trong transaction: mã hóa AES-256-GCM từng vector, thay thế toàn bộ mẫu cũ và ghi audit log
  const enrollment = await prisma.$transaction(async (tx) => {
    const current = await tx.faceProfile.findUnique({
      where: { userId: studentId },
      include: { samples: { where: { isActive: true }, select: { id: true, sampleType: true } } },
    });
    if (replaceExisting && (!current || current.status !== "ACTIVE" || current.consentRevokedAt)) {
      throw conflict("FACE_PROFILE_CHANGED", "Hồ sơ khuôn mặt đã thay đổi; vui lòng tải lại hồ sơ trước khi đăng ký");
    }
    if (!replaceExisting && current?.status === "ACTIVE"
        && current.modelName === modelName
        && current.modelVersion === modelVersion
        && current.samples.length === normalized.length
        && current.samples.every((sample) => sampleTypes.includes(sample.sampleType))) {
      return {
        profile: current,
        sampleCount: current.samples.length,
        enrollmentMethod: getFaceEnrollmentMethod(current.samples),
        idempotent: true,
      };
    }
    if (!replaceExisting && (!current || current.status !== "PENDING" || !current.consentAt || current.consentRevokedAt)) {
      throw conflict("FACE_CONSENT_REQUIRED", "Cần ghi nhận đồng ý trước khi đăng ký khuôn mặt");
    }
    const encryptedSamples = normalized.map((sample) => ({
      ...sample,
      encryptedEmbedding: encryptFaceEmbedding(sample.vector),
    }));
    const profileData = {
      status: "ACTIVE",
      modelName,
      modelVersion,
      enrolledAt: now,
      retentionExpiresAt,
      revokedReason: null,
      ...(replaceExisting ? { consentAt: now, consentVersion, consentRevokedAt: null } : {}),
    };
    let updated;
    if (replaceExisting) {
      // Preserve the old profile until the new samples are valid. A concurrent revoke,
      // expiry or replacement must not be overwritten by this request.
      const changed = await tx.faceProfile.updateMany({
        where: { id: current.id, status: "ACTIVE", consentRevokedAt: null, updatedAt: current.updatedAt },
        data: { ...profileData, updatedAt: new Date(Math.max(now.getTime(), current.updatedAt.getTime() + 1)) },
      });
      if (changed.count !== 1) {
        throw conflict("FACE_PROFILE_CHANGED", "Hồ sơ khuôn mặt đã thay đổi; vui lòng tải lại và thử lại");
      }
      updated = await tx.faceProfile.findUnique({ where: { id: current.id } });
    } else {
      updated = await tx.faceProfile.update({ where: { id: current.id }, data: profileData });
    }
    await tx.faceEmbeddingSample.deleteMany({ where: { profileId: current.id } });
    await tx.faceEmbeddingSample.createMany({
      data: encryptedSamples.map((sample) => ({
        profileId: current.id,
        embedding: sample.encryptedEmbedding,
        dimension: sample.dimension,
        modelName: sample.modelName,
        modelVersion: sample.modelVersion,
        sampleType: sample.sampleType,
        qualityScore: sample.qualityScore,
        yaw: Number.isFinite(sample.yaw) ? sample.yaw : null,
        pitch: Number.isFinite(sample.pitch) ? sample.pitch : null,
        roll: Number.isFinite(sample.roll) ? sample.roll : null,
        capturedAt: sample.capturedAt,
        sourceUrl: null,
        isActive: true,
      })),
    });
    await addAuditLog(tx, {
      actorId: studentId,
      action: "ENROLL_FACE",
      entityType: "FaceProfile",
      entityId: current.id,
      metadata: {
        stage: replaceExisting ? "REENROLLED" : "ENROLLED",
        ...(replaceExisting ? {
          consentVersion,
          purposes: body.purposes,
          previousSampleCount: current.samples.length,
        } : {}),
        sampleCount: encryptedSamples.length,
        enrollmentMethod,
        modelName,
        modelVersion,
        dimension,
      },
    });
    return {
      profile: updated,
      sampleCount: encryptedSamples.length,
      enrollmentMethod,
      idempotent: false,
    };
  });

  const profile = enrollment.profile;
  return {
    status: profile.status,
    sampleCount: enrollment.sampleCount,
    modelName: profile.modelName,
    modelVersion: profile.modelVersion,
    enrollmentMethod: enrollment.enrollmentMethod,
    dimension,
    enrolledAt: toIso(profile.enrolledAt),
    retentionExpiresAt: toIso(profile.retentionExpiresAt),
    idempotent: enrollment.idempotent,
  };
};

// Reuse the same sample validation, encryption and retention rules for both flows.
export const enrollFaceProfile = (studentId, body = {}) => saveFaceEnrollment(studentId, body);
export const reenrollFaceProfile = (studentId, body = {}) => saveFaceEnrollment(studentId, body, true);

// Thu hồi đồng ý sinh trắc học: xóa ngay toàn bộ vector mẫu đã lưu và chuyển trạng thái hồ sơ sang SUSPENDED
export const revokeFaceConsent = async (studentId) => {
  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const profile = await tx.faceProfile.findUnique({ where: { userId: studentId } });
    if (!profile) return { status: "NOT_ENROLLED", deletedSampleCount: 0, revokedAt: null };
    if (profile.status === "SUSPENDED" && profile.consentRevokedAt) {
      const sampleCount = await tx.faceEmbeddingSample.count({ where: { profileId: profile.id, isActive: true } });
      if (sampleCount === 0) return { status: profile.status, deletedSampleCount: 0, revokedAt: toIso(profile.consentRevokedAt) };
    }

    const deleted = await tx.faceEmbeddingSample.deleteMany({ where: { profileId: profile.id } });
    await tx.faceProfile.update({
      where: { id: profile.id },
      data: { status: "SUSPENDED", consentRevokedAt: now, revokedReason: "CONSENT_REVOKED" },
    });
    await addAuditLog(tx, {
      actorId: studentId,
      action: "SUSPEND_FACE_PROFILE",
      entityType: "FaceProfile",
      entityId: profile.id,
      metadata: { reason: "CONSENT_REVOKED", deletedSampleCount: deleted.count },
    });
    return { status: "SUSPENDED", deletedSampleCount: deleted.count, revokedAt: toIso(now) };
  });
  return result;
};
