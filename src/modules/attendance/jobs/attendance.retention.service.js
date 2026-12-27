import prisma from "../../../config/prisma.js";
import { deleteCloudinaryAttachment } from "../../../config/cloudinary.js";
import { addAuditLog } from "../checkin/attendance.checkin.shared.js";

const RETENTION_BATCH_SIZE = 200;
const CLOUDINARY_DELETE_CONCURRENCY = 5;

const runWithConcurrency = async (items, concurrency, worker) => {
  for (let index = 0; index < items.length; index += concurrency) {
    const slice = items.slice(index, index + concurrency);
    await Promise.allSettled(slice.map(worker));
  }
};

export const purgeExpiredFaceProfiles = async ({ database = prisma, batchSize = RETENTION_BATCH_SIZE } = {}) => {
  const now = new Date();
  let purgedCount = 0;
  let cursorId = 0;

  while (true) {
    const profiles = await database.faceProfile.findMany({
      where: {
        id: { gt: cursorId },
        status: "ACTIVE",
        retentionExpiresAt: { lte: now },
      },
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true },
    });
    if (profiles.length === 0) break;
    cursorId = profiles.at(-1).id;

    for (const candidate of profiles) {
      const purged = await database.$transaction(async (tx) => {
        const current = await tx.faceProfile.findUnique({ where: { id: candidate.id } });
        if (!current || current.status !== "ACTIVE" || !current.retentionExpiresAt || current.retentionExpiresAt > now) {
          return false;
        }
        const deleted = await tx.faceEmbeddingSample.deleteMany({ where: { profileId: current.id } });
        await tx.faceProfile.update({
          where: { id: current.id },
          data: { status: "SUSPENDED", revokedReason: "RETENTION_EXPIRED" },
        });
        await addAuditLog(tx, {
          actorId: null,
          action: "SUSPEND_FACE_PROFILE",
          entityType: "FaceProfile",
          entityId: current.id,
          metadata: { reason: "RETENTION_EXPIRED", deletedSampleCount: deleted.count },
        });
        return true;
      });
      if (purged) purgedCount += 1;
    }

    if (profiles.length < batchSize) break;
  }

  return purgedCount;
};

export const purgeExpiredAttendanceFaceEvidence = async ({
  database = prisma,
  deleteAttachment = deleteCloudinaryAttachment,
  batchSize = RETENTION_BATCH_SIZE,
} = {}) => {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  let clearedCount = 0;
  let cursorSessionId = 0;

  while (true) {
    const sessions = await database.attendanceSession.findMany({
      where: {
        id: { gt: cursorSessionId },
        endedAt: { lte: cutoff },
      },
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true },
    });
    if (sessions.length === 0) break;
    cursorSessionId = sessions.at(-1).id;

    const sessionIds = sessions.map((session) => session.id);
    const attempts = await database.attendanceAttempt.findMany({
      where: { record: { sessionId: { in: sessionIds } } },
      select: { id: true },
    });
    const attemptIds = attempts.map((attempt) => attempt.id);

    if (attemptIds.length > 0) {
      const cloudinaryRows = await database.attendanceFaceVerification.findMany({
        where: { attemptId: { in: attemptIds }, evidenceUrl: { not: null } },
        select: { evidenceUrl: true },
      });
      if (cloudinaryRows.length > 0) {
        await runWithConcurrency(cloudinaryRows, CLOUDINARY_DELETE_CONCURRENCY, async (row) => {
          try {
            await deleteAttachment(row.evidenceUrl);
          } catch (error) {
            console.warn("Failed to delete expired attendance evidence on Cloudinary:", error?.message || error);
          }
        });
      }

      const cleared = await database.attendanceFaceVerification.updateMany({
        where: {
          attemptId: { in: attemptIds },
          OR: [
            { challengeType: { not: null } },
            { challengeHash: { not: null } },
            { challengeExpiresAt: { not: null } },
            { similarityScore: { not: null } },
            { livenessScore: { not: null } },
            { qualityScore: { not: null } },
            { evidenceUrl: { not: null } },
            { evidenceImage: { not: null } },
            { evidenceMimeType: { not: null } },
          ],
        },
        data: {
          challengeType: null,
          challengeHash: null,
          challengeExpiresAt: null,
          similarityScore: null,
          livenessScore: null,
          qualityScore: null,
          evidenceUrl: null,
          evidenceImage: null,
          evidenceMimeType: null,
        },
      });
      clearedCount += cleared.count;
    }

    await database.attendanceSessionChallenge.deleteMany({
      where: { sessionId: { in: sessionIds } },
    });

    if (sessions.length < batchSize) break;
  }

  return clearedCount;
};

export const purgeExpiredAuthTokens = async ({ database = prisma } = {}) => {
  const now = new Date();
  const consumedCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [refreshDeleted, resetDeleted] = await Promise.all([
    database.refreshToken.deleteMany({
      where: { expiresAt: { lte: now } },
    }),
    database.passwordResetToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lte: now } },
          { usedAt: { lte: consumedCutoff } },
          { revokedAt: { lte: consumedCutoff } },
        ],
      },
    }),
  ]);
  return {
    refreshTokensDeleted: refreshDeleted.count,
    passwordResetTokensDeleted: resetDeleted.count,
  };
};
