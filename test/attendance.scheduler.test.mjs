import { test } from "node:test";
import assert from "node:assert/strict";
import { createAdaptiveAttendanceScheduler } from "../src/modules/attendance/jobs/attendance.scheduler-core.js";

const flush = () => new Promise(setImmediate);
const fixture = (options = {}) => {
  let clock = 1_000;
  let serial = 0;
  const timeouts = new Map();
  const intervals = new Map();
  const timers = {
    setTimeout(fn, ms) { const id = ++serial; timeouts.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timeouts.delete(id); },
    setInterval(fn, ms) { const id = ++serial; intervals.set(id, { fn, ms }); return id; },
    clearInterval(id) { intervals.delete(id); },
  };
  const scheduler = createAdaptiveAttendanceScheduler({
    now: () => clock, timers, runDue: async () => {}, getNextDeadline: async () => null, ...options,
  });
  return {
    scheduler, timeouts, intervals,
    setNow(value) { clock = value; },
    async fire() {
      assert.equal(timeouts.size, 1);
      const [id, value] = timeouts.entries().next().value;
      timeouts.delete(id); value.fn(); await flush();
    },
  };
};

test("many refreshes retain one deadline timer and one 60s watchdog", async () => {
  let deadline = 5_000;
  const f = fixture({ getNextDeadline: async () => deadline });
  f.scheduler.start(); f.scheduler.start();
  for (let i = 0; i < 100; i++) f.scheduler.refresh();
  assert.equal(f.timeouts.size, 1);
  assert.equal(f.intervals.size, 1);
  assert.equal([...f.intervals.values()][0].ms, 60_000);
  await f.fire();
  assert.equal([...f.timeouts.values()][0].ms, 4_000);
  deadline = 2_000;
  f.scheduler.refresh(); await f.fire();
  assert.equal([...f.timeouts.values()][0].ms, 1_000);
  f.scheduler.stop();
  assert.equal(f.timeouts.size + f.intervals.size, 0);
});

test("failure retries after 10s; refresh and watchdog cannot bypass backoff", async () => {
  let runs = 0;
  const errors = [];
  const f = fixture({ runDue: async () => { runs++; throw Error("database unavailable"); }, onError: e => errors.push(e) });
  f.scheduler.start(); await f.fire();
  assert.equal(errors.length, 1);
  assert.equal([...f.timeouts.values()][0].ms, 10_000);
  f.scheduler.refresh();
  [...f.intervals.values()][0].fn(); await flush();
  assert.equal(runs, 1);
  assert.equal([...f.timeouts.values()][0].ms, 10_000);
  f.setNow(11_000); await f.fire();
  assert.equal(runs, 2);
  f.scheduler.stop();
});

test("watchdog discovers external changes while idle", async () => {
  let deadline = null;
  let runs = 0;
  const f = fixture({ runDue: async () => { runs++; }, getNextDeadline: async () => deadline });
  f.scheduler.start(); await f.fire();
  assert.equal(f.timeouts.size, 0);
  deadline = 9_000;
  [...f.intervals.values()][0].fn(); await flush();
  assert.equal(runs, 2);
  assert.equal([...f.timeouts.values()][0].ms, 8_000);
  f.scheduler.stop();
});

test("a change during an in-flight sweep reruns without overlapping sweeps", async () => {
  let resolve;
  let runs = 0;
  const f = fixture({ runDue: async () => {
    runs++;
    if (runs === 1) await new Promise(r => { resolve = r; });
  }, getNextDeadline: async () => 6_000 });
  f.scheduler.start(); await f.fire();
  f.scheduler.refresh(); [...f.intervals.values()][0].fn();
  assert.equal(runs, 1);
  resolve(); await flush();
  assert.equal(runs, 2);
  assert.equal(f.timeouts.size, 1);
  f.scheduler.stop();
});

test("stop while work is pending never re-arms a timer", async () => {
  let resolve;
  const f = fixture({ runDue: () => new Promise(r => { resolve = r; }), getNextDeadline: async () => 9_000 });
  f.scheduler.start(); await f.fire();
  f.scheduler.stop(); resolve(); await flush();
  assert.equal(f.timeouts.size + f.intervals.size, 0);
});
