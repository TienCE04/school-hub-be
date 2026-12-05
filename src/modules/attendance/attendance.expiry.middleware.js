import { finalizeExpiredAttendanceSessions } from "./attendance.session-lifecycle.service.js";

// Every attendance API observes finalized records for the caller's expired
// sessions, even if the deadline timer was delayed or the process restarted.
export const ensureAttendanceExpiry = async (req, res, next) => {
  try {
    const userId = Number(req.user.id);
    const scope = req.user.role === "ADMIN" ? {} : {
      OR: [{ teacherId: userId }, { participants: { some: { studentId: userId } } }],
    };
    await finalizeExpiredAttendanceSessions(scope);
    next();
  } catch (error) {
    console.error("Attendance expiry check failed:", error);
    res.status(503).json({ error: { code: "ATTENDANCE_UNAVAILABLE", message: "Không thể đồng bộ phiên điểm danh; hãy thử lại" } });
  }
};
