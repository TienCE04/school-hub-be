# Attendance runtime

The server owns session transitions and records. Android updates countdown text
every second from `expiresAt`; reaching zero requests a fresh server state and
does not end a session on the phone.

## Scheduling

- Each Node process has at most one adaptive deadline timeout and one 60-second
  watchdog interval for attendance. The unrelated hourly face retention timer
  remains separate.
- Startup finalizes expired ACTIVE sessions, starts due SCHEDULED sessions, then
  schedules the nearest start, expiry, or failed-start retry.
- Committed create/start/end/delete session mutations re-arm the scheduler,
  including service calls whose HTTP client has disconnected.
  A mutation on another process is discovered by the watchdog within 60 seconds.
- A failed sweep retries after 10 seconds. Failed starts get individual retry
  deadlines in memory, without individual timers. Restart reconstructs work from
  the database; retry delay history is intentionally not persisted.
- The watchdog and deadline timeout share a non-overlapping work loop. Session
  transitions use conditional updates in transactions so multiple instances can
  safely encounter the same session. This is not global leader election: running
  N processes still produces N schedulers and duplicate scans.
- Every authenticated attendance API first finalizes expired sessions visible to
  its caller. BLE/face/create-attempt transactions take a shared lock on the session row and check
  time after taking the lock, allowing concurrent students while excluding finalization.
- Apply migration `20261205090000_attendance_scheduler_start_index` for the new
  `(status, startsAt)` index. `(status, expiresAt)` already exists.

## Live records

`attendance_session_join {sessionId}` authorizes the authenticated teacher who
owns the session, or an admin, before joining `attendance:<id>`.
`attendance_session_leave {sessionId}` unsubscribes. Android subscribes while the
screen is visible, counts overlapping subscriptions, and rejoins on reconnect.

After a database commit, `attendance_records_changed` invalidates `{sessionId,
classId}` in the session room and the teacher's user room. Socket.IO unions these
destinations, so a socket receives only one copy. The user room maintains
compatibility with older Android clients; it can be removed once those versions
are retired. This event updates UI; it does not create a push notification for
every student or every evidence step.

Teacher screens fetch immediately on open/reconnect and group invalidations over
400ms. Fallback polling is 30 seconds with a connected socket, 5 seconds while
disconnected. Refreshes are serialized and use the latest API state, including
all record pages. This implementation does not introduce a delta-sync cursor.

## Checks

Run `node --test test/attendance.scheduler.test.mjs test/attendance.rooms.test.mjs`.
Tests cover timer count, idle recovery, backoff, non-overlapping work, shutdown,
room ownership, student rejection and cancellation during authorization.

Android: `./gradlew :app:compileDebugKotlin --offline` with JDK 17+ and the local SDK.
Device BLE, actual Socket.IO reconnect and database concurrency still need an
integration run in the deployment environment.
