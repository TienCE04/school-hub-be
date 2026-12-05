export const registerAttendanceRooms = (socket, db) => {
  const subscriptions = new Map();
  socket.on("attendance_session_join", async (payload, reply = () => {}) => {
    const acknowledge = typeof reply === "function" ? reply : () => {};
    const sessionId = Number(payload?.sessionId);
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0
        || !["TEACHER", "ADMIN"].includes(socket.user?.role)) {
      acknowledge({ ok: false });
      return;
    }
    const room = `attendance:${sessionId}`;
    const request = {};
    subscriptions.set(sessionId, request);
    const isCurrent = () => subscriptions.get(sessionId) === request;
    try {
      const session = await db.attendanceSession.findFirst({
        where: { id: sessionId, ...(socket.user.role === "ADMIN" ? {} : { teacherId: Number(socket.user.id) }) },
        select: { id: true },
      });
      if (!session || !isCurrent() || !socket.connected) {
        if (isCurrent()) {
          subscriptions.delete(sessionId);
          await socket.leave(room);
        }
        acknowledge({ ok: false });
        return;
      }
      await socket.join(room);
      // A leave can race the asynchronous adapter join. A newer join for the
      // same room retains it; otherwise undo the now-cancelled subscription.
      if (!isCurrent() && !subscriptions.has(sessionId)) await socket.leave(room);
      acknowledge({ ok: isCurrent(), sessionId });
    } catch (error) {
      if (isCurrent()) {
        subscriptions.delete(sessionId);
        await socket.leave(room);
      }
      console.error("Attendance room subscription failed:", error.message);
      acknowledge({ ok: false });
    }
  });
  socket.on("attendance_session_leave", (payload) => {
    const sessionId = Number(payload?.sessionId);
    subscriptions.delete(sessionId);
    void socket.leave(`attendance:${sessionId}`);
  });
};
