import prisma from "../../../config/prisma.js";
import { getRecordFaceHistories, legacyFaceMetrics } from "../face/attendance.face-metrics.js";
import { assertClassManager, getTeacherSessionDisplayStatus } from "../shared/attendance.service.shared.js";
import {
  addAuditLog, badRequest, conflict, createRecordStatusSummary, fail, getSessionForManager,
  getSessionManager, notFound, parseId, RECORD_STATUSES, toIso,
} from "../checkin/attendance.checkin.shared.js";

export const getTeacherSessionRecords = async (user, rawSessionId, query = {}) => {
  const sessionId = parseId(rawSessionId, "sessionId");
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  const status = query.status ? String(query.status).trim().toUpperCase() : undefined;
  const studentId = query.studentId === undefined ? undefined : parseId(query.studentId, "studentId");
  if (!Number.isInteger(page) || page < 1) throw badRequest("page must be a positive integer");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw badRequest("limit must be an integer from 1 to 100");
  if (status && !RECORD_STATUSES.includes(status)) throw badRequest("Invalid attendance status");

  const session = await getSessionManager(prisma, user, sessionId);
  const where = { sessionId, ...(status ? { status } : {}), ...(studentId ? { studentId } : {}) };
  const [total, records, grouped] = await Promise.all([
    prisma.attendanceRecord.count({ where }),
    prisma.attendanceRecord.findMany({
      where,
      orderBy: [{ studentId: "asc" }, { id: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
      include: {
        student: { select: { id: true, name: true, studentCode: true } },
        reviews: {
          orderBy: { createdAt: "desc" },
          take: 1,
          include: { reviewer: { select: { id: true, name: true } } },
        },
        attempts: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            id: true,
            bleEvidence: {
              select: {
                rssiMin: true,
                rssiMax: true,
                rssiAverage: true,
                scanCount: true,
                scanDurationMs: true,
                status: true,
                verifiedAt: true,
                failureReason: true,
              },
            },
            faceVerification: {
              select: {
                challengeType: true,
                similarityScore: true,
                qualityScore: true,
                modelName: true,
                modelVersion: true,
                embeddingDimension: true,
                status: true,
                processedAt: true,
                failureReason: true,
                evidenceUrl: true,
                evidenceMimeType: true,
              },
            },
          },
        },
      },
    }),
    prisma.attendanceRecord.groupBy({
      by: ["status"],
      where: { sessionId },
      _count: { _all: true },
    }),
  ]);
  const participantRows = records.length
    ? await prisma.attendanceSessionParticipant.findMany({
      where: { sessionId, studentId: { in: records.map((record) => record.studentId) } },
      select: { studentId: true, studentCodeSnapshot: true, studentNameSnapshot: true },
    })
    : [];
  const snapshots = new Map(participantRows.map((participant) => [participant.studentId, participant]));
  const summary = createRecordStatusSummary(grouped);
  const faceHistories = await getRecordFaceHistories(prisma, records.map((record) => record.id));

  return {
    session: {
      id: session.id,
      sessionId: session.id,
      classId: session.classId,
      className: session.class?.name || "",
      classCode: session.class?.code || "",
      subjectName: session.subject?.title || session.subject?.subjectCode || "Môn học",
      teacherName: session.teacher?.name || "",
      attendanceDate: toIso(session.attendanceDate),
      startsAt: toIso(session.startsAt),
      expiresAt: toIso(session.expiresAt),
      endedAt: toIso(session.endedAt),
      status: session.status,
      participantCount: session._count.participants,
      canEdit: ["ACTIVE", "ENDED"].includes(session.status),
    },
    summary,
    records: records.map((record) => {
      const snapshot = snapshots.get(record.studentId);
      const review = record.reviews[0] || null;
      const attempt = record.attempts[0] || null;
      const bleEvidence = attempt?.bleEvidence || null;
      const faceVerification = attempt?.faceVerification || null;
      const history = faceHistories.get(record.id) || [];
      const legacy = legacyFaceMetrics(attempt);
      return {
        id: record.id,
        recordId: record.id,
        faceVerificationHistory: history.length ? history : legacy ? [legacy] : [],
        studentId: record.studentId,
        studentName: snapshot?.studentNameSnapshot || record.student.name || "",
        studentCode: snapshot?.studentCodeSnapshot || record.student.studentCode || "",
        status: record.status,
        verificationStatus: record.verificationStatus,
        source: record.source,
        attemptedAt: toIso(record.attemptedAt),
        checkedInAt: toIso(record.checkedInAt),
        reviewedAt: toIso(record.reviewedAt),
        reviewedBy: review?.reviewer?.name || null,
        reviewNote: record.reviewNote || null,
        updatedAt: toIso(record.updatedAt),
        bleEvidence: bleEvidence ? {
          rssiMin: bleEvidence.rssiMin,
          rssiMax: bleEvidence.rssiMax,
          rssiAverage: bleEvidence.rssiAverage,
          scanCount: bleEvidence.scanCount,
          scanDurationMs: bleEvidence.scanDurationMs,
          status: bleEvidence.status,
          verifiedAt: toIso(bleEvidence.verifiedAt),
          failureReason: bleEvidence.failureReason,
        } : null,
        faceVerification: faceVerification ? {
          challengeType: faceVerification.challengeType,
          similarityScore: faceVerification.similarityScore,
          qualityScore: faceVerification.qualityScore,
          modelName: faceVerification.modelName,
          modelVersion: faceVerification.modelVersion,
          embeddingDimension: faceVerification.embeddingDimension,
          status: faceVerification.status,
          processedAt: toIso(faceVerification.processedAt),
          failureReason: faceVerification.failureReason,
          hasEvidenceImage: Boolean(faceVerification.evidenceUrl || faceVerification.evidenceMimeType),
          evidenceImageUrl: faceVerification.evidenceUrl
            || (faceVerification.evidenceMimeType ? `/api/attendance/records/${record.id}/evidence-image` : null),
        } : null,
      };
    }),
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
  };
};

export const createAttendanceStatusUpdater = ({ database = prisma } = {}) => async (user, rawRecordId, body = {}) => {
  const recordId = parseId(rawRecordId, "recordId");
  const status = String(body.status || "").trim().toUpperCase();
  const expectedStatus = String(body.expectedStatus || "").trim().toUpperCase();
  const expectedUpdatedAt = new Date(body.expectedUpdatedAt);
  const note = String(body.note || "").trim();
  if (!["PRESENT", "LATE", "ABSENT", "EXCUSED"].includes(status)) throw badRequest("Trạng thái điểm danh không hợp lệ");
  if (!RECORD_STATUSES.includes(expectedStatus) || !body.expectedUpdatedAt || Number.isNaN(expectedUpdatedAt.getTime())) {
    throw badRequest("Cần tải lại bản ghi điểm danh trước khi chỉnh sửa");
  }
  if (!note || note.length > 500) throw badRequest("Lý do chỉnh sửa phải có từ 1 đến 500 ký tự");

  const now = new Date();
  return database.$transaction(async (tx) => {
    const record = await tx.attendanceRecord.findUnique({ where: { id: recordId } });
    if (!record) throw notFound("Không tìm thấy bản ghi điểm danh");
    const session = await getSessionForManager(tx, user, record.sessionId);
    await assertClassManager(tx, user, session.classId);
    if (!["ACTIVE", "ENDED"].includes(session.status)) throw conflict("SESSION_NOT_EDITABLE", "Chỉ chỉnh sửa phiên đã bắt đầu hoặc đã kết thúc");
    if (record.status !== expectedStatus || record.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
      throw conflict("RECORD_ALREADY_UPDATED", "Bản ghi đã thay đổi. Tải lại dữ liệu rồi thử lại.");
    }
    if (record.status === status) throw badRequest("Trạng thái mới phải khác trạng thái hiện tại");
    const attended = ["PRESENT", "LATE"].includes(status);
    const updated = await tx.attendanceRecord.updateMany({
      where: { id: recordId, status: expectedStatus, updatedAt: expectedUpdatedAt },
      data: { status, source: "MANUAL", checkedInAt: attended ? (record.checkedInAt || now) : null,
        reviewedById: user.id, reviewedAt: now, reviewNote: note },
    });
    if (updated.count !== 1) throw conflict("RECORD_ALREADY_UPDATED", "Bản ghi đã thay đổi. Tải lại dữ liệu rồi thử lại.");
    // The decision stores presence/non-presence; newStatus preserves the exact outcome.
    const decision = status === "EXCUSED" ? "MARK_EXCUSED" : attended ? "MARK_PRESENT" : "MARK_ABSENT";
    await tx.attendanceReview.create({ data: {
      recordId, reviewerId: user.id, decision, note, previousStatus: record.status, newStatus: status,
      previousVerificationStatus: record.verificationStatus, newVerificationStatus: record.verificationStatus,
      reasonCode: "MANUAL_STATUS_CORRECTION",
    } });
    await addAuditLog(tx, { actorId: user.id, sessionId: record.sessionId, action: "REVIEW_RECORD",
      entityType: "AttendanceRecord", entityId: recordId,
      metadata: { decision, previousStatus: record.status, newStatus: status, reasonCode: "MANUAL_STATUS_CORRECTION" } });
    const saved = await tx.attendanceRecord.findUnique({ where: { id: recordId } });
    return { recordId, studentId: record.studentId, status, source: "MANUAL", verificationStatus: saved.verificationStatus,
      reviewedById: user.id, reviewedAt: toIso(saved.reviewedAt), reviewNote: note, updatedAt: toIso(saved.updatedAt) };
  });
};

export const updateAttendanceRecordStatus = createAttendanceStatusUpdater();

export const getTeacherSessionDetail = async (user, rawSessionId) => {
  const sessionId = parseId(rawSessionId, "sessionId");
  const session = await getSessionManager(prisma, user, sessionId);
  const grouped = await prisma.attendanceRecord.groupBy({
    by: ["status"],
    where: { sessionId },
    _count: { _all: true },
  });
  const summary = createRecordStatusSummary(grouped);

  return {
    id: session.id,
    sessionId: session.id,
    classId: session.classId,
    className: session.class?.name || "",
    classCode: session.class?.code || "",
    subjectId: session.subjectId,
    subjectName: session.subject?.title || session.subject?.subjectCode || "Môn học",
    teacherName: session.teacher?.name || "",
    attendanceDate: toIso(session.attendanceDate),
    startsAt: toIso(session.startsAt),
    expiresAt: toIso(session.expiresAt),
    endedAt: toIso(session.endedAt),
    updatedAt: toIso(session.updatedAt),
    status: getTeacherSessionDisplayStatus(session),
    device: session.device ? {
      id: session.device.id,
      name: session.device.name,
      type: session.device.type,
      status: session.device.status,
      lastSeenAt: toIso(session.device.lastSeenAt),
    } : null,
    config: session.config ? {
      requireBle: session.config.requireBle,
      requireFace: session.config.requireFace,
      faceLivenessRequired: session.config.faceLivenessRequired,
      allowLate: session.config.allowLate,
      lateAfterMinutes: session.config.lateAfterMinutes,
      allowManualReview: session.config.allowManualReview,
      bleMinScanCount: session.config.bleMinScanCount,
      bleScanDurationSeconds: session.config.bleScanDurationSeconds,
      durationMinutes: session.config.durationMinutes,
      teacherReminderMinutes: session.config.teacherReminderMinutes,
      maxAttemptSeconds: session.config.maxAttemptSeconds,
    } : null,
    participantCount: session._count.participants,
    summary,
  };
};

export const reviewAttendanceRecord = async (user, rawRecordId, body = {}) => {
  const recordId = parseId(rawRecordId, "recordId");
  const decision = String(body.decision || "").trim().toUpperCase();
  const note = String(body.note || "").trim();
  if (!["MARK_PRESENT", "MARK_ABSENT"].includes(decision)) {
    throw badRequest("decision must be MARK_PRESENT or MARK_ABSENT");
  }
  if (!note || note.length > 500) throw badRequest("note must be 1-500 characters");

  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const record = await tx.attendanceRecord.findUnique({ where: { id: recordId } });
    if (!record) throw notFound("Không tìm thấy record điểm danh");
    const session = await getSessionForManager(tx, user, record.sessionId, { config: true });
    if (!session.config?.allowManualReview) throw conflict("MANUAL_REVIEW_DISABLED", "Phiên không cho phép giảng viên xử lý thủ công");
    if (record.status !== "REVIEW") throw conflict("RECORD_NOT_REVIEWABLE", "Chỉ record đang chờ review mới được xử lý");

    const nextStatus = decision === "MARK_PRESENT" ? "PRESENT" : "ABSENT";
    const updatedCount = await tx.attendanceRecord.updateMany({
      where: { id: recordId, status: "REVIEW" },
      data: {
        status: nextStatus,
        source: "MANUAL",
        checkedInAt: decision === "MARK_PRESENT" ? (record.checkedInAt || now) : null,
        reviewedById: user.id,
        reviewedAt: now,
        reviewNote: note,
      },
    });
    if (updatedCount.count !== 1) throw conflict("RECORD_ALREADY_REVIEWED", "Record đã được xử lý ở nơi khác");

    await tx.attendanceReview.create({
      data: {
        recordId,
        reviewerId: user.id,
        decision,
        note,
        previousStatus: record.status,
        newStatus: nextStatus,
        previousVerificationStatus: record.verificationStatus,
        newVerificationStatus: record.verificationStatus,
        reasonCode: "FACE_MATCH_REVIEW_REQUIRED",
      },
    });
    await addAuditLog(tx, {
      actorId: user.id,
      sessionId: record.sessionId,
      action: "REVIEW_RECORD",
      entityType: "AttendanceRecord",
      entityId: recordId,
      metadata: { decision, previousStatus: record.status, newStatus: nextStatus },
    });

    return {
      recordId,
      studentId: record.studentId,
      status: nextStatus,
      verificationStatus: record.verificationStatus,
      reviewedById: user.id,
      reviewedAt: toIso(now),
      reviewNote: note,
    };
  });
};

export const manualCheckInAttendanceRecord = async (user, rawRecordId, body = {}) => {
  const recordId = parseId(rawRecordId, "recordId");
  const note = String(body.note || "").trim() || "Điểm danh thủ công";
  if (note.length > 500) throw badRequest("note must be at most 500 characters");
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const record = await tx.attendanceRecord.findUnique({ where: { id: recordId } });
    if (!record) throw notFound("Không tìm thấy record điểm danh");
    const session = await getSessionForManager(tx, user, record.sessionId);
    if (!["ACTIVE", "ENDED"].includes(session.status)) {
      throw conflict("SESSION_NOT_CHECKINABLE", "Phiên chưa bắt đầu hoặc đã hủy");
    }
    if (!["PENDING", "ABSENT"].includes(record.status)) {
      throw conflict("RECORD_NOT_CHECKINABLE", "Chỉ có thể điểm danh thủ công sinh viên chưa điểm danh");
    }
    const updated = await tx.attendanceRecord.updateMany({
      where: { id: recordId, status: record.status },
      data: { status: "PRESENT", source: "MANUAL", checkedInAt: now, reviewedById: user.id, reviewedAt: now, reviewNote: note },
    });
    if (updated.count !== 1) throw conflict("RECORD_ALREADY_UPDATED", "Record đã được xử lý ở nơi khác");
    await tx.attendanceReview.create({ data: {
      recordId, reviewerId: user.id, decision: "MARK_PRESENT", note,
      previousStatus: record.status, newStatus: "PRESENT",
      previousVerificationStatus: record.verificationStatus, newVerificationStatus: record.verificationStatus,
      reasonCode: "MANUAL_CHECK_IN",
    } });
    await addAuditLog(tx, {
      actorId: user.id, sessionId: record.sessionId, action: "REVIEW_RECORD",
      entityType: "AttendanceRecord", entityId: recordId,
      metadata: { decision: "MARK_PRESENT", previousStatus: record.status, newStatus: "PRESENT", reasonCode: "MANUAL_CHECK_IN" },
    });
    return { recordId, studentId: record.studentId, status: "PRESENT", verificationStatus: record.verificationStatus,
      reviewedById: user.id, reviewedAt: toIso(now), reviewNote: note };
  });
};

export const createRecordEvidenceImageReader = ({ database = prisma } = {}) => async (user, rawRecordId) => {
  const recordId = parseId(rawRecordId, "recordId");
  const record = await database.attendanceRecord.findUnique({
    where: { id: recordId },
    select: { id: true, sessionId: true, studentId: true },
  });
  if (!record) throw notFound("Không tìm thấy bản ghi điểm danh");

  if (user.role === "STUDENT") {
    if (record.studentId !== user.id) {
      throw fail(403, "FORBIDDEN", "Bạn không có quyền xem ảnh minh chứng này");
    }
  } else {
    await getSessionForManager(database, user, record.sessionId);
  }

  const attempt = await database.attendanceAttempt.findFirst({
    where: {
      recordId: record.id,
      faceVerification: {
        is: {
          OR: [
            { evidenceUrl: { not: null } },
            { evidenceImage: { not: null } },
          ],
        },
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      faceVerification: {
        select: {
          evidenceUrl: true,
          evidenceImage: true,
          evidenceMimeType: true,
        },
      },
    },
  });

  const faceVerification = attempt?.faceVerification;
  if (!faceVerification || (!faceVerification.evidenceUrl && !faceVerification.evidenceImage)) {
    throw notFound("Không có ảnh minh chứng cho bản ghi điểm danh này");
  }

  const mimeType = faceVerification.evidenceMimeType || "image/jpeg";
  if (faceVerification.evidenceUrl) {
    return { type: "url", url: faceVerification.evidenceUrl, mimeType };
  }
  return {
    type: "buffer",
    image: Buffer.isBuffer(faceVerification.evidenceImage)
      ? faceVerification.evidenceImage
      : Buffer.from(faceVerification.evidenceImage),
    mimeType,
  };
};

export const getAttendanceRecordEvidenceImage = createRecordEvidenceImageReader();
