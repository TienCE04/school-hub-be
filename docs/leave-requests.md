# Leave request workflow

Students create a request for one class and one Vietnam calendar day, optionally with an HTTPS evidence URL. Reasons are limited to 1,000 characters. Requests from inactive class members and duplicate pending/approved requests for the same day are rejected. Past dates remain allowed so a teacher can excuse an already finalized absence.

Students can edit or delete their own pending requests with `PATCH /api/leave-requests/:id` and `DELETE /api/leave-requests/:id`. Updates accept `classId`, `date`, `reason` and `evidence`; they recheck active class membership and duplicate requests. Reviewed requests cannot be changed or deleted.

The upcoming lesson options endpoint also permits active students in the class to read the subject's remaining scheduled lesson weeks. The Android leave form uses these options to constrain the requested day to future class dates.

Teachers managing the class and admins can approve or reject a pending request. `PATCH /api/leave-requests/:id/status` accepts `status` (`APPROVED` or `REJECTED`) and an optional `note` of up to 500 characters. The app requires a reason for rejection. Decisions store the reviewer, timestamp and note; repeat decisions return 409.

Approval changes only existing `ABSENT` records for that student, class and day to `EXCUSED`. `PRESENT`, `LATE`, `REJECTED`, `REVIEW` and `PENDING` records retain their current outcomes. Each changed attendance record links to the leave request and receives a review and audit entry; face/BLE verification remains unchanged. The response reports `excusedCount` and affected session IDs.

When a session ends (manually or by expiry), pending records become absent and approved leave requests are applied in the same transaction. Approval and finalization share a class/day advisory lock, so approving just before, during or after finalization leads to the same result. The absence count returned by session finalization excludes excused records.

Class teachers receive an Attendance notification when a request is submitted. Students receive an Attendance notification after review, including the review note. Socket and FCM use the same ID for deduplication. Delivery happens after the transaction commits and errors do not roll back the decision. The Android notification opens the teacher request list or the student's leave requests.

Android entry points: student home → Xin nghỉ; teacher class → Đơn xin nghỉ. Both lists support status filters, refresh, evidence viewing and review details. Students can edit or delete pending requests; the editor waits for evidence upload to complete and remains open if a save fails.

Apply migration `20261206120000_leave_request_review` and regenerate Prisma Client before starting the updated backend:

```sh
npx prisma migrate deploy
npx prisma generate
```
