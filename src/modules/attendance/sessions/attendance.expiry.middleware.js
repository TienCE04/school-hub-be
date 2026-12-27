import { finalizeExpiredAttendanceSessions } from "./attendance.session-lifecycle.service.js";

/**
 * Ensures any overdue ACTIVE sessions are finalized before serving attendance
 * read/management endpoints, even if a timer tick was delayed.
 *
 * Performance optimizations:
 * 1. Queries `{ status: "ACTIVE", expiresAt: { lte: now } }` directly via the
 *    `(status, expiresAt)` B-tree index instead of an `OR + EXISTS` join over
 *    `AttendanceSessionParticipant`.
 * 2. Coalesces concurrent bursts onto a single in-flight database probe so
 *    thousands of simultaneous requests do not multiply identical queries.
 */
export const createEnsureAttendanceExpiry = ({
  finalize = finalizeExpiredAttendanceSessions,
} = {}) => {
  let inFlightSweep = null;

  const sweepExpired = () => {
    if (!inFlightSweep) {
      inFlightSweep = Promise.resolve()
        .then(() => finalize())
        .finally(() => {
          inFlightSweep = null;
        });
    }
    return inFlightSweep;
  };

  return async (_req, res, next) => {
    try {
      await sweepExpired();
      next();
    } catch (error) {
      console.error("Attendance expiry check failed:", error);
      res.status(503).json({
        error: {
          code: "ATTENDANCE_UNAVAILABLE",
          message: "Không thể đồng bộ phiên điểm danh; hãy thử lại",
        },
      });
    }
  };
};

export const ensureAttendanceExpiry = createEnsureAttendanceExpiry();
