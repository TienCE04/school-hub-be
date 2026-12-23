import express from "express";
import * as controller from "./attendance.controller.js";
import { authenticate } from "../../shared/middleware/auth.middleware.js";
import { authorize } from "../../shared/middleware/role.middleware.js";

import { ensureAttendanceExpiry } from "./attendance.expiry.middleware.js";

const router = express.Router();
router.use(authenticate, ensureAttendanceExpiry);

router.get("/admin/config", authorize(["ADMIN"]), controller.getAdminAttendanceConfig);
router.patch("/admin/config", authorize(["ADMIN"]), controller.updateAdminAttendanceConfig);
router.post("/admin/config/reset", authorize(["ADMIN"]), controller.resetAdminAttendanceConfig);

router.get("/my/reminder-schedule", authorize(["TEACHER", "STUDENT"]), controller.getReminderSchedule);
router.get("/my/class-reminder-schedule", authorize(["TEACHER", "STUDENT"]), controller.getClassReminderSchedule);
router.get("/my/session-configs", authorize(["TEACHER", "STUDENT"]), controller.getMySessionConfigs);
router.get("/my/sessions", authorize(["STUDENT"]), controller.getMySessions);
router.get("/my/sessions/:sessionId", authorize(["STUDENT"]), controller.getMySessionDetail);
router.get("/my/face-profile", authorize(["STUDENT"]), controller.getMyFaceProfile);
router.post("/my/face-profile/consent", authorize(["STUDENT"]), controller.recordFaceConsent);
router.post("/my/face-profile/enrollment", authorize(["STUDENT"]), controller.enrollFaceProfile);
router.post("/my/face-profile/re-enrollment", authorize(["STUDENT"]), controller.reenrollFaceProfile);
router.delete("/my/face-profile/consent", authorize(["STUDENT"]), controller.revokeFaceConsent);
router.post("/sessions/:sessionId/attempts", authorize(["STUDENT"]), controller.createStudentAttendanceAttempt);
router.post("/sessions/:sessionId/my/relay-beacon", authorize(["STUDENT"]), controller.createStudentRelayBeacon);
router.delete("/sessions/:sessionId/my/relay-beacon", authorize(["STUDENT"]), controller.revokeStudentRelayBeacons);
router.delete("/attempts/:attemptId", authorize(["STUDENT"]), controller.cancelStudentAttendanceAttempt);
router.post("/attempts/:attemptId/ble-evidence", authorize(["STUDENT"]), controller.submitBleEvidence);
router.post("/attempts/:attemptId/evidence", authorize(["STUDENT"]), controller.submitFaceEvidence);
router.post("/attempts/:attemptId/evidence-image", authorize(["STUDENT"]), controller.uploadFaceEvidenceImage);

router.post("/devices/register", authorize(["TEACHER"]), controller.registerTeacherDevice);
router.get("/my/devices", authorize(["TEACHER"]), controller.getMyTeacherDevices);
router.delete("/devices/:deviceId", authorize(["TEACHER", "ADMIN"]), controller.revokeTeacherDevice);

router.get("/classes/:classId/lesson-options", authorize(["TEACHER", "STUDENT"]), controller.getTeacherUpcomingLessonOptions);
router.get("/classes/:classId/sessions", authorize(["TEACHER", "ADMIN"]), controller.getTeacherClassSessions);
router.get("/classes/:classId/students", authorize(["TEACHER", "ADMIN"]), controller.getTeacherClassStudentStats);
router.get("/classes/:classId/students/:studentId/records", authorize(["TEACHER", "ADMIN"]), controller.getTeacherStudentRecords);
router.post("/classes/:classId/sessions", authorize(["TEACHER"]), controller.createTeacherSession);
router.get("/sessions/:sessionId", authorize(["TEACHER", "ADMIN"]), controller.getTeacherSessionDetail);
router.patch("/sessions/:sessionId", authorize(["TEACHER", "ADMIN"]), controller.updateTeacherSession);
router.get("/sessions/:sessionId/records", authorize(["TEACHER", "ADMIN"]), controller.getTeacherSessionRecords);
router.get("/records/:recordId/evidence-image", authorize(["TEACHER", "ADMIN", "STUDENT"]), controller.getAttendanceRecordEvidenceImage);
router.patch("/records/:recordId/review", authorize(["TEACHER", "ADMIN"]), controller.reviewAttendanceRecord);
router.patch("/records/:recordId/manual-check-in", authorize(["TEACHER", "ADMIN"]), controller.manualCheckInAttendanceRecord);
router.patch("/records/:recordId/status", authorize(["TEACHER", "ADMIN"]), controller.updateAttendanceRecordStatus);
router.post("/sessions/:sessionId/start", authorize(["TEACHER", "ADMIN"]), controller.startTeacherSession);
router.post("/sessions/:sessionId/ble-token", authorize(["TEACHER", "ADMIN"]), controller.rotateTeacherSessionBleToken);
router.post("/sessions/:sessionId/end", authorize(["TEACHER", "ADMIN"]), controller.endTeacherSession);
router.delete("/sessions/:sessionId", authorize(["TEACHER", "ADMIN"]), controller.deleteTeacherSession);

export default router;
