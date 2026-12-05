import { test } from "node:test";
import assert from "node:assert/strict";
import { registerAttendanceRooms } from "../src/realtime/gateway/attendance.rooms.js";

const fixture = (role = "TEACHER", findFirst = async () => ({ id: 7 })) => {
  const handlers = {};
  const rooms = new Set();
  const queries = [];
  const socket = {
    user: { id: 42, role }, connected: true,
    on(name, fn) { handlers[name] = fn; },
    join(room) { rooms.add(room); }, leave(room) { rooms.delete(room); },
  };
  registerAttendanceRooms(socket, { attendanceSession: { findFirst: query => { queries.push(query); return findFirst(query); } } });
  return { handlers, rooms, queries };
};

test("teacher room lookup is scoped to its owner, not a client-provided teacherId", async () => {
  const f = fixture(); let reply;
  await f.handlers.attendance_session_join({ sessionId: 7, teacherId: 99 }, value => { reply = value; });
  assert.deepEqual(f.queries[0].where, { id: 7, teacherId: 42 });
  assert.equal(reply.ok, true);
  assert.equal(f.rooms.has("attendance:7"), true);
});

test("students and unrelated teachers cannot subscribe", async () => {
  const student = fixture("STUDENT");
  await student.handlers.attendance_session_join({ sessionId: 7 });
  assert.equal(student.queries.length, 0);
  const teacher = fixture("TEACHER", async () => null);
  await teacher.handlers.attendance_session_join({ sessionId: 7 });
  assert.equal(teacher.rooms.size, 0);
});

test("leaving while permission lookup is pending cancels the subscription", async () => {
  let resolve;
  const f = fixture("TEACHER", () => new Promise(r => { resolve = r; }));
  const pending = f.handlers.attendance_session_join({ sessionId: 7 });
  f.handlers.attendance_session_leave({ sessionId: 7 });
  resolve({ id: 7 }); await pending;
  assert.equal(f.rooms.size, 0);
});

test("leaving one session does not cancel another session subscription", async () => {
  let resolve;
  const f = fixture("TEACHER", () => new Promise(r => { resolve = r; }));
  const pending = f.handlers.attendance_session_join({ sessionId: 7 });
  f.handlers.attendance_session_leave({ sessionId: 8 });
  resolve({ id: 7 }); await pending;
  assert.equal(f.rooms.has("attendance:7"), true);
});

test("admins can subscribe without a teacher ownership filter", async () => {
  const f = fixture("ADMIN");
  await f.handlers.attendance_session_join({ sessionId: 7 });
  assert.deepEqual(f.queries[0].where, { id: 7 });
  assert.equal(f.rooms.has("attendance:7"), true);
});
