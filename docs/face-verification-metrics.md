School Hub records face verification statistics for each capture accepted by the verification API. The existing matching, liveness, retry and attendance decision rules continue to determine the result.

Each consumed face challenge stores a nullable `verificationMetrics` JSON snapshot containing the attempt and capture number, server processing time, cosine similarity, the exact similarity threshold used, reported image quality, liveness requirement and outcome, verification status and reason code. Embeddings and challenge secrets are excluded from this snapshot and from API responses.

The face-evidence response includes `faceMetrics` for the capture just processed. Retry responses include the failed capture statistics alongside the next challenge. Duplicate requests return the recorded statistics without adding a capture.

Student session detail and authorized teacher attendance records include `faceVerificationHistory`, ordered newest first. Historical results created before this change can expose their saved final score with `similarityThreshold` set to null. The application identifies the missing historical threshold and never substitutes the current configuration.

Student session detail also includes `hasEvidenceImage` and `evidenceImageUrl`. The image is read through the existing record evidence API, which checks that a student owns the record or that a lecturer or administrator manages the session. Evidence storage and retention behavior remain in the existing evidence pipeline. Metrics expire when the existing retention job deletes consumed session challenges.

Before deploying the backend, apply the additive migration in `prisma/migrations/20261219120000_face_verification_metrics/migration.sql` and generate Prisma Client. The new column is nullable and no data backfill is required.

Android displays recorded statistics in the live verification screen, student session detail and the teacher student-attendance detail screen. Cosine similarity is displayed as a decimal score. Image quality is a reported reference value and liveness is displayed as an outcome, since the current verification service does not apply numeric quality or liveness-score thresholds.
