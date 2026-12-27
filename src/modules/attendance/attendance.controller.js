import * as service from "./attendance.service.js";
import * as checkinService from "./attendance.checkin.service.js";
import { notifyAttendanceRecordsChanged, invalidateReminderSchedule } from "./notifications/attendance.realtime.js";
import { notifyAttendanceStatusUpdated } from "./notifications/attendance.status-notifications.js";
import * as relayService from "./checkin/attendance.relay.service.js";

const sendError = (res, error) => {
  const statusCode = error.statusCode || 500;
  const code = error.code || (statusCode === 500 ? "INTERNAL_ERROR" : "ATTENDANCE_ERROR");
  if (statusCode >= 500) console.error("Attendance API error:", error);
  const message = statusCode >= 500
    ? "Attendance request failed"
    : error.message || "Attendance request failed";
  return res.status(statusCode).json({ error: { code, message }, message });
};

const handle = (fn, statusCode = 200) => async (req, res) => {
  try {
    const result = await fn(req, res);
    const code = typeof statusCode === "function" ? statusCode(result) : statusCode;
    return res.status(code).json(result);
  } catch (error) {
    return sendError(res, error);
  }
};

const idempotentStatus = (result) => (result.idempotent ? 200 : 201);

export const getMySessions = handle((req) => service.getMyAttendanceSessions(req.user.id, req.query));
export const getReminderSchedule = handle((req) => service.getReminderSchedule(req.user));
export const getClassReminderSchedule = handle((req) => service.getClassReminderSchedule(req.user));
export const getMySessionConfigs = handle((req) => service.getMySessionConfigs(req.user));
export const getMyFaceProfile = handle((req) => service.getMyFaceProfile(req.user.id));

export const createStudentRelayBeacon = handle(
  (req) => relayService.createStudentRelayBeacon(req.user.id, req.params.sessionId),
  201,
);
export const revokeStudentRelayBeacons = handle(
  (req) => relayService.revokeStudentRelayBeacons(req.user.id, req.params.sessionId),
);

export const registerTeacherDevice = handle(
  (req) => service.registerTeacherDevice(req.user, req.body),
  idempotentStatus,
);
export const getMyTeacherDevices = handle((req) => service.getMyTeacherDevices(req.user.id));
export const revokeTeacherDevice = handle((req) => service.revokeTeacherDevice(req.user, req.params.deviceId));

export const getTeacherClassSessions = handle(
  (req) => service.getTeacherClassSessions(req.user, req.params.classId, req.query),
);

export const createTeacherSession = handle(async (req) => {
  const session = await service.createTeacherSession(req.user, req.params.classId, req.body);
  if (session.status === "SCHEDULED") {
    invalidateReminderSchedule(session.classId, req.user.id);
    await service.notifyAttendanceSessionConfigChanged(session.sessionId);
  }
  return session;
}, 201);

export const updateTeacherSession = handle(
  (req) => service.updateTeacherSession(req.user, req.params.sessionId, req.body),
);

export const getTeacherUpcomingLessonOptions = handle((req) => service.getTeacherUpcomingLessonOptions(
  req.user,
  req.params.classId,
  req.query.subjectId,
  req.query.allWeeks === "true",
));

export const startTeacherSession = handle(async (req) => {
  const result = await service.startTeacherSession(req.user, req.params.sessionId);
  await notifyAttendanceRecordsChanged({ sessionId: req.params.sessionId });
  return result;
});

export const rotateTeacherSessionBleToken = handle(
  (req) => service.rotateTeacherSessionBleToken(req.user, req.params.sessionId),
);

export const endTeacherSession = handle(async (req) => {
  const result = await service.endTeacherSession(req.user, req.params.sessionId);
  await notifyAttendanceRecordsChanged({ sessionId: req.params.sessionId });
  return result;
});

export const deleteTeacherSession = handle((req) => service.deleteTeacherSession(req.user, req.params.sessionId));

export const getMySessionDetail = handle(
  (req) => checkinService.getStudentSessionDetail(req.user.id, req.params.sessionId),
);
export const recordFaceConsent = handle(
  (req) => checkinService.recordFaceConsent(req.user.id, req.body),
  idempotentStatus,
);
export const enrollFaceProfile = handle(
  (req) => checkinService.enrollFaceProfile(req.user.id, req.body),
  idempotentStatus,
);
export const reenrollFaceProfile = handle(
  (req) => checkinService.reenrollFaceProfile(req.user.id, req.body),
  idempotentStatus,
);
export const revokeFaceConsent = handle((req) => checkinService.revokeFaceConsent(req.user.id));

export const createStudentAttendanceAttempt = handle(async (req) => {
  const result = await checkinService.createStudentAttendanceAttempt(req.user.id, req.params.sessionId, req.body);
  await notifyAttendanceRecordsChanged({ sessionId: req.params.sessionId });
  return result;
}, idempotentStatus);

export const cancelStudentAttendanceAttempt = handle(async (req) => {
  const result = await checkinService.cancelStudentAttendanceAttempt(req.user.id, req.params.attemptId);
  await notifyAttendanceRecordsChanged({ attemptId: req.params.attemptId });
  return result;
});

export const submitBleEvidence = handle(async (req) => {
  const result = await checkinService.submitBleEvidence(req.user.id, req.params.attemptId, req.body);
  await notifyAttendanceRecordsChanged({ attemptId: req.params.attemptId });
  return result;
});

export const submitFaceEvidence = handle(async (req) => {
  const result = await checkinService.submitFaceEvidence(req.user.id, req.params.attemptId, req.body);
  await notifyAttendanceRecordsChanged({ attemptId: req.params.attemptId });
  return result;
});

export const uploadFaceEvidenceImage = handle(async (req) => {
  const result = await checkinService.uploadFaceEvidenceImage(req.user.id, req.params.attemptId, req.body);
  await notifyAttendanceRecordsChanged({ attemptId: req.params.attemptId });
  return result;
});

export const getTeacherSessionRecords = handle(
  (req) => checkinService.getTeacherSessionRecords(req.user, req.params.sessionId, req.query),
);
export const getTeacherSessionDetail = handle(
  (req) => checkinService.getTeacherSessionDetail(req.user, req.params.sessionId),
);
export const getTeacherClassStudentStats = handle(
  (req) => checkinService.getTeacherClassStudentStats(req.user, req.params.classId),
);
export const getTeacherStudentRecords = handle(
  (req) => checkinService.getTeacherStudentRecords(req.user, req.params.classId, req.params.studentId),
);

export const getAttendanceRecordEvidenceImage = async (req, res) => {
  try {
    const result = await checkinService.getAttendanceRecordEvidenceImage(req.user, req.params.recordId);
    if (result.type === "url") {
      return res.redirect(302, result.url);
    }
    res.set("Content-Type", result.mimeType);
    res.set("Cache-Control", "private, max-age=300");
    return res.status(200).send(result.image);
  } catch (error) {
    return sendError(res, error);
  }
};

const handleRecordStatusChange = (action) => handle(async (req) => {
  const result = await action(req.user, req.params.recordId, req.body);
  await notifyAttendanceStatusUpdated(result, req.user);
  await notifyAttendanceRecordsChanged({ recordId: req.params.recordId });
  return result;
});

export const reviewAttendanceRecord = handleRecordStatusChange(checkinService.reviewAttendanceRecord);
export const manualCheckInAttendanceRecord = handleRecordStatusChange(checkinService.manualCheckInAttendanceRecord);
export const updateAttendanceRecordStatus = handleRecordStatusChange(checkinService.updateAttendanceRecordStatus);

export const getAdminAttendanceConfig = handle(() => service.getAdminAttendanceConfig());
export const updateAdminAttendanceConfig = handle((req) => service.updateAdminAttendanceConfig(req.user.id, req.body));
export const resetAdminAttendanceConfig = handle((req) => service.resetAdminAttendanceConfig(req.user.id));
