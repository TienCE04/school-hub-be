// Backward-compatible attendance service entry point.
export {
  getMyAttendanceSessions,
  getMyFaceProfile,
} from "./attendance.student.service.js";
export {
  registerTeacherDevice,
  getMyTeacherDevices,
  revokeTeacherDevice,
} from "./attendance.device.service.js";
export {
  createTeacherSession,
  updateTeacherSession,
  deleteTeacherSession,
  getTeacherClassSessions,
  getTeacherUpcomingLessonOptions,
} from "./attendance.teacher-session.service.js";
export {
  startTeacherSession,
  rotateTeacherSessionBleToken,
  endTeacherSession,
  finalizeExpiredAttendanceSessions,
  startDueAttendanceSessions,
} from "./attendance.session-lifecycle.service.js";
export { getReminderSchedule, getClassReminderSchedule, getMySessionConfigs } from "./attendance.reminder.service.js";
export { notifyAttendanceSessionConfigChanged } from "./attendance.realtime.js";
export {
  getAdminAttendanceConfig,
  updateAdminAttendanceConfig,
  resetAdminAttendanceConfig,
} from "./attendance.remote-config.js";
