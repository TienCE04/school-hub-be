// The normal attendance period is followed by an optional late check-in period.
export const getAttendanceWindow = (startsAt, config = {}) => {
  const onTimeEndsAt = new Date(startsAt.getTime() + (config.durationMinutes ?? 15) * 60_000);
  const lateMinutes = config.allowLate === false ? 0 : (config.lateAfterMinutes ?? 5);
  return {
    onTimeEndsAt,
    expiresAt: new Date(onTimeEndsAt.getTime() + lateMinutes * 60_000),
  };
};

export const isAttendanceLate = (session, attempt) => {
  const { onTimeEndsAt } = getAttendanceWindow(session.startsAt, session.config ?? {});
  // Use the server's attempt creation time so BLE/face processing cannot turn
  // an on-time arrival into a late arrival.
  return (attempt.initiatedAt ?? attempt.createdAt) >= onTimeEndsAt;
};
