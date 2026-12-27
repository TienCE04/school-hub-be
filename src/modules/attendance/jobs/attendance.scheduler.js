import { attendanceScheduleEvents } from "./attendance.scheduler-events.js";
import { createAdaptiveAttendanceScheduler } from "./attendance.scheduler-core.js";
import {
  finalizeExpiredAttendanceSessions, startDueAttendanceSessions, getNextAttendanceDeadline,
} from "../sessions/attendance.session-lifecycle.service.js";
import { withDistributedLock } from "../../../shared/utils/distributed-lock.js";

export const attendanceScheduler = createAdaptiveAttendanceScheduler({
  runDue: async () => {
    await withDistributedLock("attendance:scheduler-due", 15_000, async () => {
      // Release expired sessions before opening sessions for the same teacher/class.
      await finalizeExpiredAttendanceSessions();
      await startDueAttendanceSessions();
    });
  },
  getNextDeadline: getNextAttendanceDeadline,
  onError: (error) => console.error("Attendance scheduler failed; retrying in 10s:", error),
});

attendanceScheduleEvents.on("changed", () => attendanceScheduler.refresh());
