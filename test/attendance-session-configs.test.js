import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

test("session config sync selects teacherReminderMinutes after its migration", async (t) => {
  // This test owns an in-memory database and never uses the configured app DB.
  const db = await PGlite.create();
  await db.exec(await readFile(new URL("./fixtures/schema.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../prisma/migrations/20261122090000_teacher_session_reminder/migration.sql", import.meta.url), "utf8"));
  const pg = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0 });
  await pg.start();
  process.env.DATABASE_URL = `postgres://postgres@${pg.getServerConn()}/postgres`;
  process.env.DATABASE_POOL_MAX = "1";
  process.env.DATABASE_POOL_IDLE_TIMEOUT_MS = "0";
  const { default: prisma, pool } = await import("../src/config/prisma.js");
  const { getMySessionConfigs, getReminderSchedule } = await import("../src/modules/attendance/attendance.reminder.service.js");
  t.after(async () => {
    await prisma.$disconnect();
    await pool.end();
    await pg.stop();
    await db.close();
  });
  const account = (name, role) => prisma.user.create({ data: {
    name, role, email: `${name}@example.test`, password: "unused-test-password",
  } });
  const teacher = await account("teacher-config", "TEACHER");
  const student = await account("student-config", "STUDENT");
  const outsider = await account("outsider-config", "STUDENT");
  const now = Date.now();
  const semester = await prisma.semester.create({ data: {
    semesterName: "Config test", startDate: new Date(now - 86400000), endDate: new Date(now + 30 * 86400000),
    totalWeeks: 4, weekRanges: [{ startWeek: 1, endWeek: 4 }],
  } });
  const cls = await prisma.class.create({ data: {
    name: "Config test class", code: "CONFIG-TEST", semesterId: semester.id,
    members: { create: [teacher, student].map(user => ({ userId: user.id })) },
  } });
  const subject = await prisma.subject.create({ data: {
    classId: cls.id, semesterId: semester.id, subjectCode: "CONFIG", classCode: cls.code, title: "Config test", location: "101",
    startDate: new Date(now), startTime: new Date(now + 3600000), endTime: new Date(now + 7200000), session: "MORNING",
  } });
  const createSession = (status, offset, reminder) => prisma.attendanceSession.create({ data: {
    classId: cls.id, subjectId: subject.id, teacherId: teacher.id, sessionCode: randomUUID(),
    attendanceDate: new Date(now), startsAt: new Date(now + offset), expiresAt: new Date(now + offset + 3600000), status,
    config: { create: { teacherReminderMinutes: reminder } },
  } });
  const enabled = await createSession("SCHEDULED", 3600000, 15);
  const disabled = await createSession("SCHEDULED", 7200000, null);
  const active = await createSession("ACTIVE", -60000, 10);
  await createSession("ENDED", 3600000, 10);
  await createSession("ACTIVE", -7200000, 10);

  for (const user of [teacher, student]) {
    const configs = await getMySessionConfigs(user);
    assert.deepEqual(configs.map(row => row.sessionId), [active.id, enabled.id, disabled.id]);
    assert.equal(configs.find(row => row.sessionId === enabled.id).config.teacherReminderMinutes, 15);
    assert.equal(configs.find(row => row.sessionId === disabled.id).config.teacherReminderMinutes, null);
    assert.equal(configs[0].config.faceLivenessChallengeSeconds, 30);
    assert.equal(configs[0].config.bleTokenHash, undefined);
  }
  assert.deepEqual(await getMySessionConfigs(outsider), []);
  const reminders = await getReminderSchedule(teacher);
  assert.deepEqual(reminders.map(row => row.sessionId), [enabled.id]);
  assert.equal(reminders[0].reminderMinutes, 15);
  assert.deepEqual(await getReminderSchedule(student), []);
});
