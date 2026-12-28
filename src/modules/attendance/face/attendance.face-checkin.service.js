import prisma from "../../../config/prisma.js";
import { hashToken } from "../../../shared/utils/hash.js";
import { decryptFaceEmbedding } from "./face-embedding.crypto.js";
import { isAttendanceLate } from "../sessions/attendance.checkin-window.js";
import { decodeFaceEvidenceImage, resolveFaceEvidenceStorage } from "./attendance.face-image.js";
import { deleteCloudinaryAttachment } from "../../../config/cloudinary.js";
import { readFaceMetrics } from "./attendance.face-metrics.js";
import { getFaceRetryLimits, getFaceRetryStep } from "./attendance.face-retry.js";
import { getAttendanceRemoteConfig } from "../shared/attendance.remote-config.js";
import {
  badRequest, conflict, cosineSimilarity, FACE_CHALLENGE_ACTIONS, fail,
  getAttemptExpiry, getFaceThreshold, getStudentAttempt, isFaceProfileUsable,
  issueFaceChallenge, normalizeEmbedding, parseId, toIso,
} from "../checkin/attendance.checkin.shared.js";

// Tạo phản hồi cho trường hợp chưa khớp ngưỡng nhưng vẫn còn lượt thử lại (cấp challenge mới cho client)
const pendingFaceResult = (attemptId, completedCaptures, faceChallenge, retryLimits, faceMetrics = null) => ({
  faceMetrics,
  attemptId,
  attemptStatus: "VERIFYING",
  attendanceStatus: "PENDING",
  verificationStatus: "VERIFYING",
  reasonCode: "FACE_NOT_MATCHED",
  nextStep: getFaceRetryStep(completedCaptures, retryLimits),
  faceChallenge,
  faceCaptureNumber: completedCaptures + 1,
  faceCapturesPerRound: retryLimits.capturesPerRound,
  maxFaceCaptures: retryLimits.maxCaptures,
});

// Service xác minh khuôn mặt cho một attempt:
// 1. Khóa attempt (FOR UPDATE) trong transaction để chống gửi trùng đồng thời.
// 2. Xác thực BLE đã qua, hồ sơ khuôn mặt còn hiệu lực, model khớp và tiêu thụ face challenge dùng 1 lần.
// 3. Giải mã các mẫu đã lưu, tính cosine similarity lớn nhất so với ngưỡng và quyết định chốt/thử lại/chờ duyệt.
// 4. Upload ảnh minh chứng lên Cloudinary (nếu bật) tách ra ngoài transaction để không giữ kết nối DB.
export const createFaceEvidenceService = ({
  database = prisma,
  decodeEmbedding = decryptFaceEmbedding,
  getRemoteConfig = getAttendanceRemoteConfig,
  uploadToCloudinary,
} = {}) =>
async (studentId, rawAttemptId, body = {}) => {
  const attemptId = parseId(rawAttemptId, "attemptId");
  const modelName = String(body.modelName || "").trim();
  const modelVersion = String(body.modelVersion || "").trim();
  const challengeNonce = String(body.challengeNonce || "").trim();
  const completedChallengeType = String(body.completedChallengeType || "").trim().toUpperCase();
  const livenessPassed = body.livenessPassed;
  const evidenceImage = decodeFaceEvidenceImage(body.evidenceImageBase64);
  if (!modelName || modelName.length > 80 || !modelVersion || modelVersion.length > 80) {
    throw badRequest("modelName and modelVersion are required");
  }
  if (!challengeNonce || challengeNonce.length > 200) throw badRequest("challengeNonce is invalid");
  if (!FACE_CHALLENGE_ACTIONS.includes(completedChallengeType)) throw badRequest("completedChallengeType is invalid");
  if (typeof livenessPassed !== "boolean") throw badRequest("livenessPassed must be a boolean");
  const { vector: probeEmbedding, dimension } = normalizeEmbedding(body.probeEmbedding, "probeEmbedding");
  if (body.dimension != null && Number(body.dimension) !== dimension) throw badRequest("dimension does not match probeEmbedding");
  const qualityScore = body.qualityScore == null ? null : Number(body.qualityScore);
  if (qualityScore !== null && (!Number.isFinite(qualityScore) || qualityScore < 0 || qualityScore > 1)) {
    throw badRequest("qualityScore must be between 0 and 1");
  }

  // Chọn giới hạn số lượt thử lại: chế độ CAPTURE ưu tiên faceManualMaxAttempts nếu có cấu hình
  const remoteConfig = await getRemoteConfig();
  const isCaptureModeRequest = completedChallengeType === "CAPTURE";
  const manualMaxAttempts = isCaptureModeRequest && Number.isInteger(remoteConfig?.faceManualMaxAttempts)
    && remoteConfig.faceManualMaxAttempts >= 1
    ? remoteConfig.faceManualMaxAttempts
    : null;
  const retryLimits = manualMaxAttempts !== null
    ? getFaceRetryLimits({
      autoCaptureCount: manualMaxAttempts - 1,
      capturesPerRound: manualMaxAttempts,
      automaticRounds: 1,
    })
    : getFaceRetryLimits({
      autoCaptureCount: remoteConfig?.faceAutoCaptureCount,
      capturesPerRound: remoteConfig?.faceCapturesPerRound,
      automaticRounds: remoteConfig?.faceAutomaticRounds,
    });

  return database.$transaction(async (tx) => {
    const attempt = await getStudentAttempt(tx, studentId, attemptId);
    const now = new Date();
    const { record, faceVerification, bleEvidence } = attempt;
    const session = record.session;
    if (faceVerification && faceVerification.status !== "PENDING") {
      return {
        attemptId,
        attemptStatus: attempt.status,
        attendanceStatus: record.status,
        verificationStatus: record.verificationStatus,
        checkedInAt: toIso(record.checkedInAt),
        reasonCode: faceVerification.failureReason || null,
        nextStep: "VIEW_RESULT",
        faceMetrics: readFaceMetrics((await tx.attendanceSessionChallenge.findFirst({
          where: { attemptId, type: "FACE_CHALLENGE", consumedAt: { not: null } },
          orderBy: [{ consumedAt: "desc" }, { id: "desc" }],
          select: { verificationMetrics: true },
        }))?.verificationMetrics),
      };
    }
    if (attempt.status === "VERIFIED" || attempt.status === "PENDING_REVIEW") {
      return {
        attemptId,
        attemptStatus: attempt.status,
        attendanceStatus: record.status,
        verificationStatus: record.verificationStatus,
        checkedInAt: toIso(record.checkedInAt),
        nextStep: "VIEW_RESULT",
      };
    }
    if (attempt.status !== "VERIFYING" || bleEvidence?.status !== "VERIFIED") {
      throw conflict("BLE_VERIFICATION_REQUIRED", "Cần được backend xác nhận BLE trước khi gửi khuôn mặt");
    }
    const maxAttemptSeconds = session.config?.maxAttemptSeconds || remoteConfig?.maxAttemptSeconds || 30;
    const faceChallengeTtlSeconds = session.config?.faceLivenessChallengeSeconds || remoteConfig?.faceChallengeTtlSeconds;
    if (getAttemptExpiry(attempt, maxAttemptSeconds) <= now) {
      await tx.attendanceAttempt.update({
        where: { id: attemptId },
        data: { status: "EXPIRED", errorCode: "ATTEMPT_EXPIRED", submittedAt: now },
      });
      await tx.attendanceRecord.updateMany({
        where: { id: record.id, status: "PENDING" },
        data: { verificationStatus: "REJECTED" },
      });
      return {
        attemptId,
        attemptStatus: "EXPIRED",
        attendanceStatus: "PENDING",
        verificationStatus: "REJECTED",
        checkedInAt: null,
        reasonCode: "ATTEMPT_EXPIRED",
        nextStep: "RETRY_CHECKIN",
      };
    }
    if (session.status !== "ACTIVE" || session.expiresAt <= now || session.startsAt > now) {
      throw conflict("SESSION_NOT_ACTIVE", "Phiên điểm danh hiện không nhận check-in");
    }

    const faceProfile = await tx.faceProfile.findUnique({
      where: { userId: studentId },
      include: { samples: { where: { isActive: true }, orderBy: { id: "asc" } } },
    });
    if (!isFaceProfileUsable(faceProfile, now)) {
      throw conflict("FACE_PROFILE_REQUIRED", "Hồ sơ khuôn mặt không còn hiệu lực");
    }
    if (faceProfile.modelName !== modelName || faceProfile.modelVersion !== modelVersion
        || faceProfile.samples.some((sample) => sample.dimension !== dimension
          || sample.modelName !== modelName || sample.modelVersion !== modelVersion)) {
      throw fail(422, "FACE_MODEL_MISMATCH", "Model hoặc chiều embedding không khớp hồ sơ đã đăng ký");
    }

    const challengeHash = hashToken(challengeNonce);
    const challenge = await tx.attendanceSessionChallenge.findFirst({
      where: {
        sessionId: session.id,
        attemptId,
        type: "FACE_CHALLENGE",
        faceAction: completedChallengeType,
        challengeHash,
      },
      orderBy: { issuedAt: "desc" },
    });
    if (!challenge) throw fail(422, "FACE_CHALLENGE_INVALID", "Face challenge không hợp lệ hoặc đã hết hạn");

    const completedCaptures = await tx.attendanceSessionChallenge.count({
      where: { attemptId, type: "FACE_CHALLENGE", consumedAt: { not: null } },
    });
    if (challenge.consumedAt) {
      const outstanding = await tx.attendanceSessionChallenge.findFirst({
        where: { attemptId, type: "FACE_CHALLENGE", consumedAt: null, expiresAt: { gt: now } },
        orderBy: { issuedAt: "desc" },
      });
      if (!outstanding) throw fail(422, "FACE_CHALLENGE_INVALID", "Face challenge đã hết hạn");
      return pendingFaceResult(attemptId, completedCaptures, {
        type: outstanding.faceAction, nonce: outstanding.nonce, expiresAt: toIso(outstanding.expiresAt),
      }, retryLimits, readFaceMetrics(challenge.verificationMetrics));
    }
    if (challenge.expiresAt <= now) throw fail(422, "FACE_CHALLENGE_INVALID", "Face challenge đã hết hạn");
    if (completedCaptures >= retryLimits.maxCaptures) throw conflict("FACE_RETRIES_EXHAUSTED", "Đã hết lượt xác minh khuôn mặt");

    const isCaptureMode = completedChallengeType === "CAPTURE";
    const livenessRequired = remoteConfig?.faceLivenessEnabled !== false
      && remoteConfig?.faceChallengeEnabled !== false
      && session.config?.faceLivenessRequired !== false;
    if (isCaptureMode && livenessRequired) {
      throw conflict("FACE_CAPTURE_MODE_DISABLED", "Phiên này yêu cầu xác minh liveness");
    }
    if (isCaptureMode === livenessPassed) {
      throw badRequest("livenessPassed does not match the selected face verification mode");
    }
    const threshold = getFaceThreshold(
      session.config?.faceSimilarityThreshold ?? remoteConfig?.faceSimilarityThreshold,
    );

    // Tiêu thụ challenge nguyên tử (chỉ 1 request thành công nếu client gửi trùng đồng thời)
    const consumed = await tx.attendanceSessionChallenge.updateMany({
      where: { id: challenge.id, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    if (consumed.count !== 1) throw conflict("FACE_CHALLENGE_USED", "Face challenge đã được sử dụng");

    const saveMetrics = async (similarityScore, status, reasonCode) => {
      const metrics = {
        attemptId, captureNumber: completedCaptures + 1, processedAt: toIso(now),
        similarityScore, similarityThreshold: threshold, qualityScore,
        livenessRequired, livenessPassed: isCaptureMode ? null : livenessPassed,
        challengeType: completedChallengeType, status, reasonCode,
      };
      await tx.attendanceSessionChallenge.update({
        where: { id: challenge.id }, data: { verificationMetrics: metrics },
      });
      return metrics;
    };

    let similarityScore = null;
    let resultStatus;
    let attemptStatus;
    let recordStatus;
    let verificationStatus;
    let reasonCode = null;
    let checkedInAt = null;
    let errorMessage = null;

    if (!livenessPassed && !isCaptureMode) {
      resultStatus = "FAILED";
      attemptStatus = "REJECTED";
      recordStatus = "PENDING";
      verificationStatus = "REJECTED";
      reasonCode = "LIVENESS_FAILED";
      errorMessage = "Liveness challenge chưa đạt";
    } else {
      // Giải mã từng vector mẫu trong hồ sơ và lấy điểm tương đồng cosine lớn nhất
      let maxScore = -Infinity;
      for (const sample of faceProfile.samples) {
        const score = cosineSimilarity(probeEmbedding, decodeEmbedding(sample.embedding));
        if (score === null || !Number.isFinite(score)) {
          throw fail(500, "FACE_SAMPLE_INTEGRITY_ERROR", "Không thể so khớp một mẫu khuôn mặt đã lưu");
        }
        if (score > maxScore) maxScore = score;
      }
      similarityScore = maxScore;
      const isMatch = similarityScore >= threshold;
      const isLate = isAttendanceLate(session, attempt);
      const nextRetryStep = isMatch ? null : getFaceRetryStep(completedCaptures + 1, retryLimits);

      if (isMatch && isLate && !session.config?.allowLate) {
        resultStatus = "FAILED";
        attemptStatus = "REJECTED";
        recordStatus = "PENDING";
        verificationStatus = "REJECTED";
        reasonCode = "LATE_CHECKIN_CLOSED";
        errorMessage = "Đã qua thời gian cho phép điểm danh muộn";
      } else if (isMatch) {
        resultStatus = "VERIFIED";
        attemptStatus = "VERIFIED";
        recordStatus = isLate ? "LATE" : "PRESENT";
        verificationStatus = "VERIFIED";
        checkedInAt = now;
      } else if (nextRetryStep) {
        const verificationData = {
          challengeType: completedChallengeType,
          challengeHash,
          challengeExpiresAt: challenge.expiresAt,
          modelName, modelVersion, embeddingDimension: dimension,
          similarityScore, qualityScore,
          status: "PENDING", processedAt: now, failureReason: "FACE_NOT_MATCHED",
        };
        await tx.attendanceFaceVerification.upsert({
          where: { attemptId },
          create: { attemptId, ...verificationData },
          update: verificationData,
        });
        const nextChallenge = await issueFaceChallenge(
          tx, session.id, attemptId, now, isCaptureMode ? "CAPTURE" : "LIVENESS",
          nextRetryStep === "RETRY_FACE_ROUND" ? null : completedChallengeType,
          faceChallengeTtlSeconds,
        );
        const faceMetrics = await saveMetrics(similarityScore, "NOT_MATCHED", "FACE_NOT_MATCHED");
        return pendingFaceResult(attemptId, completedCaptures + 1, nextChallenge, retryLimits, faceMetrics);
      } else if (session.config?.allowManualReview) {
        resultStatus = "REVIEW_REQUIRED";
        attemptStatus = "PENDING_REVIEW";
        recordStatus = "REVIEW";
        verificationStatus = "REVIEW_REQUIRED";
        reasonCode = "FACE_MATCH_REVIEW_REQUIRED";
      } else {
        resultStatus = "FAILED";
        attemptStatus = "REJECTED";
        recordStatus = "REJECTED";
        verificationStatus = "REJECTED";
        reasonCode = "FACE_NOT_MATCHED";
        errorMessage = "Không xác minh được khuôn mặt sau hai vòng tự động và ảnh chụp cuối";
      }
    }

    const faceMetrics = await saveMetrics(similarityScore, resultStatus, reasonCode);
    const useCloudinaryStorage = Boolean(evidenceImage && remoteConfig?.faceEvidenceCloudinaryEnabled);
    const inlineEvidenceStorage = useCloudinaryStorage
      ? { evidenceUrl: null, evidenceImage: null, evidenceMimeType: null }
      : await resolveFaceEvidenceStorage({
        evidenceImage,
        attemptId,
        useCloudinary: false,
      });

    const verificationData = {
      challengeType: completedChallengeType,
      challengeHash,
      challengeExpiresAt: challenge.expiresAt,
      modelName,
      modelVersion,
      embeddingDimension: dimension,
      similarityScore,
      livenessScore: null,
      qualityScore,
      status: resultStatus,
      evidenceUrl: inlineEvidenceStorage.evidenceUrl,
      evidenceImage: inlineEvidenceStorage.evidenceImage,
      evidenceMimeType: inlineEvidenceStorage.evidenceMimeType,
      processedAt: now,
      failureReason: reasonCode,
    };
    await tx.attendanceFaceVerification.upsert({
      where: { attemptId },
      create: { attemptId, ...verificationData },
      update: verificationData,
    });

    const recordUpdated = await tx.attendanceRecord.updateMany({
      where: { id: record.id, status: "PENDING" },
      data: {
        status: recordStatus,
        verificationStatus,
        checkedInAt,
        source: "ONLINE",
      },
    });
    if (recordUpdated.count !== 1) {
      throw conflict("ATTENDANCE_ALREADY_FINAL", "Kết quả điểm danh đã được chốt");
    }
    await tx.attendanceAttempt.update({
      where: { id: attemptId },
      data: {
        status: attemptStatus,
        submittedAt: now,
        serverReceivedAt: now,
        errorCode: reasonCode,
        errorMessage,
      },
    });

    return {
      response: {
        attemptId,
        attemptStatus,
        attendanceStatus: recordStatus,
        verificationStatus,
        checkedInAt: toIso(checkedInAt),
        reasonCode,
        nextStep: "VIEW_RESULT",
        faceMetrics,
      },
      deferCloudinaryUpload: useCloudinaryStorage,
    };
  }).then(async (txOutcome) => {
    if (!txOutcome?.response) return txOutcome;
    if (txOutcome.deferCloudinaryUpload) {
      try {
        const uploadedStorage = await resolveFaceEvidenceStorage({
          evidenceImage,
          attemptId,
          useCloudinary: true,
          ...(uploadToCloudinary ? { uploadToCloudinary } : {}),
        });
        const persistUpload = (client) => client.attendanceFaceVerification.update({
          where: { attemptId },
          data: uploadedStorage,
        });
        if (typeof database.attendanceFaceVerification?.update === "function") {
          await persistUpload(database);
        } else {
          await database.$transaction((tx) => persistUpload(tx));
        }
      } catch (uploadError) {
        console.error(`Deferred Cloudinary evidence upload failed for attempt ${attemptId}:`, uploadError?.message || uploadError);
      }
    }
    return txOutcome.response;
  });
};

export const submitFaceEvidence = createFaceEvidenceService();

// Upload ảnh minh chứng riêng sau khi lượt xác minh đã chốt (3 pha: kiểm tra nhanh → upload Cloudinary ngoài DB → lưu URL chống ghi đè)
export const createFaceEvidenceImageService = ({
  database = prisma,
  getRemoteConfig = getAttendanceRemoteConfig,
  uploadToCloudinary,
  deleteFromCloudinary = deleteCloudinaryAttachment,
} = {}) =>
async (studentId, rawAttemptId, body = {}) => {
  const attemptId = parseId(rawAttemptId, "attemptId");
  const evidenceImage = decodeFaceEvidenceImage(body.evidenceImageBase64);
  if (!evidenceImage) {
    throw badRequest("evidenceImageBase64 is required");
  }
  const remoteConfig = await getRemoteConfig();
  const useCloudinary = Boolean(remoteConfig?.faceEvidenceCloudinaryEnabled);

  // Phase 1: fast verification check without holding a DB connection during network upload.
  const precheck = await database.$transaction(async (tx) => {
    const attempt = await getStudentAttempt(tx, studentId, attemptId);
    const { faceVerification } = attempt;
    if (!faceVerification || !["VERIFIED", "REVIEW_REQUIRED", "FAILED"].includes(faceVerification.status)) {
      throw conflict("FACE_VERIFICATION_NOT_FINAL", "Chỉ có thể gửi ảnh minh chứng sau khi xác minh khuôn mặt hoàn tất");
    }
    if (faceVerification.evidenceImage || faceVerification.evidenceUrl) {
      return { alreadySaved: true };
    }
    if (!useCloudinary) {
      const localStorage = await resolveFaceEvidenceStorage({
        evidenceImage,
        attemptId,
        useCloudinary: false,
      });
      await tx.attendanceFaceVerification.update({
        where: { attemptId },
        data: localStorage,
      });
      return { alreadySaved: false, savedInline: true };
    }
    return { alreadySaved: false, savedInline: false };
  });

  if (precheck.alreadySaved) {
    return { attemptId, saved: true, idempotent: true };
  }
  if (precheck.savedInline) {
    return { attemptId, saved: true, idempotent: false };
  }

  // Phase 2: upload to Cloudinary outside any database transaction.
  const uploadedStorage = await resolveFaceEvidenceStorage({
    evidenceImage,
    attemptId,
    useCloudinary: true,
    ...(uploadToCloudinary ? { uploadToCloudinary } : {}),
  });

  // Phase 3: persist URL atomically if still empty; clean up duplicate upload on race.
  const savedOutcome = await database.$transaction(async (tx) => {
    const attempt = await getStudentAttempt(tx, studentId, attemptId);
    const { faceVerification } = attempt;
    if (faceVerification?.evidenceImage || faceVerification?.evidenceUrl) {
      return { idempotent: true };
    }
    await tx.attendanceFaceVerification.update({
      where: { attemptId },
      data: uploadedStorage,
    });
    return { idempotent: false };
  });

  if (savedOutcome.idempotent && uploadedStorage.evidenceUrl) {
    try {
      await deleteFromCloudinary(uploadedStorage.evidenceUrl);
    } catch (cleanupError) {
      console.warn("Failed to clean up duplicate Cloudinary face evidence:", cleanupError?.message || cleanupError);
    }
  }

  return { attemptId, saved: true, idempotent: savedOutcome.idempotent };
};

export const uploadFaceEvidenceImage = createFaceEvidenceImageService();
