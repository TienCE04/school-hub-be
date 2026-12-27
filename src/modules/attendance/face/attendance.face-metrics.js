/** Public decision inputs only. Never expose probe embeddings, stored samples or challenge secrets. */
export const readFaceMetrics = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return {
    attemptId: value.attemptId,
    captureNumber: value.captureNumber,
    processedAt: value.processedAt,
    similarityScore: value.similarityScore ?? null,
    similarityThreshold: value.similarityThreshold ?? null,
    qualityScore: value.qualityScore ?? null,
    livenessRequired: value.livenessRequired ?? null,
    livenessPassed: value.livenessPassed ?? null,
    challengeType: value.challengeType ?? null,
    status: value.status,
    reasonCode: value.reasonCode ?? null,
  };
};

export const getRecordFaceHistories = async (database, recordIds) => {
  const histories = new Map(recordIds.map((id) => [id, []]));
  if (!recordIds.length) return histories;
  const rows = await database.attendanceSessionChallenge.findMany({
    where: {
      type: "FACE_CHALLENGE",
      consumedAt: { not: null },
      attempt: { recordId: { in: recordIds } },
    },
    orderBy: [{ consumedAt: "desc" }, { id: "desc" }],
    select: { verificationMetrics: true, attempt: { select: { recordId: true } } },
  });
  for (const row of rows) {
    const metrics = readFaceMetrics(row.verificationMetrics);
    if (metrics) histories.get(row.attempt.recordId)?.push(metrics);
  }
  return histories;
};

// Older records retain a final score but did not record the threshold used then.
export const legacyFaceMetrics = (attempt) => {
  const face = attempt?.faceVerification;
  if (!face || (face.similarityScore == null && face.qualityScore == null)) return null;
  return {
    attemptId: attempt.id, captureNumber: 0,
    processedAt: face.processedAt?.toISOString?.() || face.processedAt || null,
    similarityScore: face.similarityScore ?? null, similarityThreshold: null,
    qualityScore: face.qualityScore ?? null,
    livenessRequired: null, livenessPassed: null,
    challengeType: face.challengeType ?? null, status: face.status,
    reasonCode: face.failureReason ?? null,
  };
};
