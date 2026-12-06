# Final attendance evidence and schedule classes

## Database rollout

Apply the additive migration before starting the updated backend:

```sh
npx prisma migrate deploy
npx prisma generate
```

`20261206100000_attendance_final_face_image` adds nullable `evidenceImage` (PostgreSQL `BYTEA`) and `evidenceMimeType` to `AttendanceFaceVerification`.

## Face evidence

`POST /api/attendance/attempts/:attemptId/evidence` accepts `evidenceImageBase64`, a base64 JPEG without a data URI prefix, at most 256 KiB decoded. The Android check-in flow sends an oriented image from the same photo used to extract the embedding, resized with its aspect ratio preserved to at most 640 pixels, at JPEG quality 80.

The image is stored with the verification only when face matching returns a final verified, rejected or review-required result. Retry responses do not store their images. Replaying a completed attempt returns the existing result without replacing its evidence. The field remains optional for older app versions; those versions cannot supply image evidence.

The existing retention job clears both new fields together with the other face evidence 30 days after the attendance session ends. Images are not included in list responses.

## Manual attendance changes

After a successful status correction, manual check-in or review commits, the affected student receives an `Attendance` notification with `notificationKind=ATTENDANCE_STATUS_UPDATED`. It contains the class/session, new status, reason and attendance date. Socket and FCM share a stable notification ID, allowing the Android notification store to deduplicate delivery. Tapping it opens that attendance session. Delivery errors do not undo the saved attendance change.

## Schedule creation

Both manual creation and CSV import create and link a class in the same database transaction as the subject schedule. Assigned teachers and students become active class members; repeated imports add missing members without duplicates and reuse the linked class. Omitted codes are generated inside the transaction and shared by the class and schedule.

An existing class may be linked only in the same semester and if it is not already linked to a different subject. The current schema permits one subject per class. A conflicting class code returns an error and rolls back the import or creation instead of leaving a partial class or schedule.
