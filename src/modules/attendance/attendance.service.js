// Backward-compatible attendance service entry point.
export {
  getMyAttendanceSessions,
  getMyFaceProfile,
} from "./checkin/attendance.student.service.js";
export {
  registerTeacherDevice,
  getMyTeacherDevices,
  revokeTeacherDevice,
} from "./teacher/attendance.device.service.js";
export {
  createTeacherSession,
  updateTeacherSession,
  deleteTeacherSession,
  getTeacherClassSessions,
  getTeacherUpcomingLessonOptions,
} from "./teacher/attendance.teacher-session.service.js";
export {
  startTeacherSession,
  rotateTeacherSessionBleToken,
  endTeacherSession,
  finalizeExpiredAttendanceSessions,
  startDueAttendanceSessions,
} from "./sessions/attendance.session-lifecycle.service.js";
export { getReminderSchedule, getClassReminderSchedule, getMySessionConfigs } from "./checkin/attendance.reminder.service.js";
export { notifyAttendanceSessionConfigChanged } from "./notifications/attendance.realtime.js";
export {
  getAdminAttendanceConfig,
  updateAdminAttendanceConfig,
  resetAdminAttendanceConfig,
} from "./shared/attendance.remote-config.js";
