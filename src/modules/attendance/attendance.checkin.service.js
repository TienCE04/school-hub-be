// Backward-compatible attendance service entry point.
export {
  getStudentSessionDetail, recordFaceConsent, enrollFaceProfile, reenrollFaceProfile, revokeFaceConsent,
} from "./face/attendance.face-profile.service.js";
export {
  createStudentAttendanceAttempt, cancelStudentAttendanceAttempt,
} from "./checkin/attendance.attempt.service.js";
export { submitBleEvidence } from "./checkin/attendance.ble-checkin.service.js";
export { submitFaceEvidence, uploadFaceEvidenceImage } from "./face/attendance.face-checkin.service.js";
export {
  getTeacherSessionRecords, getTeacherSessionDetail, reviewAttendanceRecord,
  manualCheckInAttendanceRecord,
  updateAttendanceRecordStatus,
  getAttendanceRecordEvidenceImage,
} from "./teacher/attendance.teacher-records.service.js";
export { getTeacherClassStudentStats, getTeacherStudentRecords } from "./teacher/attendance.teacher-stats.service.js";
export {
  purgeExpiredFaceProfiles, purgeExpiredAttendanceFaceEvidence, purgeExpiredAuthTokens,
} from "./jobs/attendance.retention.service.js";
