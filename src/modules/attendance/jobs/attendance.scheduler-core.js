// One deadline timer and one recovery watchdog per process. Dependencies are
// injected so scheduling and failure recovery can be checked without a database.
export const createAdaptiveAttendanceScheduler = ({
  runDue, getNextDeadline, onError = console.error,
  now = Date.now, timers = globalThis, watchdogMs = 60_000, retryMs = 10_000,
}) => {
  let stopped = true;
  let running = false;
  let dirty = false;
  let timer = null;
  let watchdog = null;
  let retryAt = 0;

  const clearDeadline = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  const arm = (deadline) => {
    clearDeadline();
    if (stopped || deadline == null) return;
    // Node timeouts overflow after roughly 24 days. Recompute long deadlines.
    const delay = Math.min(2_147_483_647, Math.max(0, Number(deadline) - now()));
    timer = timers.setTimeout(() => { timer = null; void tick(); }, delay);
    timer?.unref?.();
  };
  const tick = async () => {
    if (stopped) return;
    if (running) { dirty = true; return; }
    if (retryAt > now()) { arm(retryAt); return; }
    running = true;
    clearDeadline();
    let deadline = null;
    try {
      do {
        dirty = false;
        await runDue();
        deadline = await getNextDeadline();
      } while (dirty && !stopped);
      retryAt = 0;
    } catch (error) {
      retryAt = now() + retryMs;
      deadline = retryAt;
      onError(error);
    } finally {
      running = false;
      arm(deadline);
    }
  };
  const refresh = () => {
    if (stopped) return;
    if (running) dirty = true;
    else arm(Math.max(now(), retryAt));
  };
  return {
    start() {
      if (!stopped) return;
      stopped = false;
      watchdog = timers.setInterval(() => { void tick(); }, watchdogMs);
      watchdog?.unref?.();
      refresh();
    },
    refresh,
    stop() {
      stopped = true;
      dirty = false;
      clearDeadline();
      if (watchdog !== null) timers.clearInterval(watchdog);
      watchdog = null;
    },
  };
};
