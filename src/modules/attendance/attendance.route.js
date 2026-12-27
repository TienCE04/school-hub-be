import express from "express";
import * as controller from "./attendance.controller.js";
import { authenticate } from "../../shared/middleware/auth.middleware.js";
import { authorize } from "../../shared/middleware/role.middleware.js";
import { createRateLimit } from "../../shared/middleware/rate-limit.middleware.js";
import { ensureAttendanceExpiry } from "./sessions/attendance.expiry.middleware.js";

const router = express.Router();
router.use(authenticate);

// Keyed by authenticated userId so thousands of students behind one campus Wi-Fi NAT IP never block each other.
const checkInRateLimit = createRateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyPrefix: "attendance:checkin",
  keyByUser: true,
});
const faceEnrollRateLimit = createRateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  keyPrefix: "attendance:face-enroll",
  keyByUser: true,
});

// Global attendance config (no session expiry sweep needed)
router.get("/admin/config", authorize(["ADMIN"]), controller.getAdminAttendanceConfig);
router.patch("/admin/config", authorize(["ADMIN"]), controller.updateAdminAttendanceConfig);
router.post("/admin/config/reset", authorize(["ADMIN"]), controller.resetAdminAttendanceConfig);

// Student & teacher read schedules/sessions (ensure overdue ACTIVE sessions are finalized)
router.get("/my/reminder-schedule", ensureAttendanceExpiry, authorize(["TEACHER", "STUDENT"]), controller.getReminderSchedule);
router.get("/my/class-reminder-schedule", ensureAttendanceExpiry, authorize(["TEACHER", "STUDENT"]), controller.getClassReminderSchedule);
router.get("/my/session-configs", ensureAttendanceExpiry, authorize(["TEACHER", "STUDENT"]), controller.getMySessionConfigs);
router.get("/my/sessions", ensureAttendanceExpiry, authorize(["STUDENT"]), controller.getMySessions);
router.get("/my/sessions/:sessionId", ensureAttendanceExpiry, authorize(["STUDENT"]), controller.getMySessionDetail);

// Biometric profile endpoints (no session expiry sweep needed)
router.get("/my/face-profile", authorize(["STUDENT"]), controller.getMyFaceProfile);
router.post("/my/face-profile/consent", faceEnrollRateLimit, authorize(["STUDENT"]), controller.recordFaceConsent);
router.post("/my/face-profile/enrollment", faceEnrollRateLimit, authorize(["STUDENT"]), controller.enrollFaceProfile);
router.post("/my/face-profile/re-enrollment", faceEnrollRateLimit, authorize(["STUDENT"]), controller.reenrollFaceProfile);
router.delete("/my/face-profile/consent", faceEnrollRateLimit, authorize(["STUDENT"]), controller.revokeFaceConsent);

// Hot student check-in write endpoints (validate session.expiresAt directly inside transaction; skip global expiry sweep)
router.post("/sessions/:sessionId/attempts", checkInRateLimit, authorize(["STUDENT"]), controller.createStudentAttendanceAttempt);
router.post("/sessions/:sessionId/my/relay-beacon", checkInRateLimit, authorize(["STUDENT"]), controller.createStudentRelayBeacon);
router.delete("/sessions/:sessionId/my/relay-beacon", checkInRateLimit, authorize(["STUDENT"]), controller.revokeStudentRelayBeacons);
router.delete("/attempts/:attemptId", checkInRateLimit, authorize(["STUDENT"]), controller.cancelStudentAttendanceAttempt);
router.post("/attempts/:attemptId/ble-evidence", checkInRateLimit, authorize(["STUDENT"]), controller.submitBleEvidence);
router.post("/attempts/:attemptId/evidence", checkInRateLimit, authorize(["STUDENT"]), controller.submitFaceEvidence);
router.post("/attempts/:attemptId/evidence-image", checkInRateLimit, authorize(["STUDENT"]), controller.uploadFaceEvidenceImage);

// Teacher BLE device management (no session expiry sweep needed)
router.post("/devices/register", authorize(["TEACHER"]), controller.registerTeacherDevice);
router.get("/my/devices", authorize(["TEACHER"]), controller.getMyTeacherDevices);
router.delete("/devices/:deviceId", authorize(["TEACHER", "ADMIN"]), controller.revokeTeacherDevice);

// Teacher & admin session/record queries and actions
router.get("/classes/:classId/lesson-options", ensureAttendanceExpiry, authorize(["TEACHER", "STUDENT"]), controller.getTeacherUpcomingLessonOptions);
router.get("/classes/:classId/sessions", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.getTeacherClassSessions);
router.get("/classes/:classId/students", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.getTeacherClassStudentStats);
router.get("/classes/:classId/students/:studentId/records", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.getTeacherStudentRecords);
router.post("/classes/:classId/sessions", ensureAttendanceExpiry, authorize(["TEACHER"]), controller.createTeacherSession);
router.get("/sessions/:sessionId", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.getTeacherSessionDetail);
router.patch("/sessions/:sessionId", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.updateTeacherSession);
router.get("/sessions/:sessionId/records", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.getTeacherSessionRecords);
router.get("/records/:recordId/evidence-image", authorize(["TEACHER", "ADMIN", "STUDENT"]), controller.getAttendanceRecordEvidenceImage);
router.patch("/records/:recordId/review", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.reviewAttendanceRecord);
router.patch("/records/:recordId/manual-check-in", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.manualCheckInAttendanceRecord);
router.patch("/records/:recordId/status", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.updateAttendanceRecordStatus);
router.post("/sessions/:sessionId/start", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.startTeacherSession);
router.post("/sessions/:sessionId/ble-token", authorize(["TEACHER", "ADMIN"]), controller.rotateTeacherSessionBleToken);
router.post("/sessions/:sessionId/end", authorize(["TEACHER", "ADMIN"]), controller.endTeacherSession);
router.delete("/sessions/:sessionId", ensureAttendanceExpiry, authorize(["TEACHER", "ADMIN"]), controller.deleteTeacherSession);

export default router;
