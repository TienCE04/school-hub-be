import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import jwt from "jsonwebtoken";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

test("self profile returns current identity and persists profile/avatar without changing account fields", async (t) => {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TYPE "Role" AS ENUM ('ADMIN', 'TEACHER', 'STUDENT');
    CREATE TABLE "User" (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      "studentCode" TEXT UNIQUE, password TEXT NOT NULL, avatar TEXT, role "Role" NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE "Profile" (
      id SERIAL PRIMARY KEY, phone TEXT, "birthDate" TEXT, story TEXT, "emailPersonal" TEXT,
      "nameSchool" TEXT, "nameClass" TEXT, major TEXT, department TEXT, title TEXT,
      "userId" INTEGER NOT NULL UNIQUE REFERENCES "User"(id) ON DELETE CASCADE
    );
  `);
  const pg = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0 });
  await pg.start();
  process.env.DATABASE_URL = `postgres://postgres@${pg.getServerConn()}/postgres`;
  process.env.DATABASE_POOL_MAX = "1";
  process.env.DATABASE_POOL_IDLE_TIMEOUT_MS = "0";
  process.env.JWT_SECRET = randomUUID();
  const { default: prisma, pool } = await import("../src/config/prisma.js");
  const { default: route } = await import("../src/modules/profile/profile.route.js");
  const server = express().use(express.json()).use("/api/profile", route).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await prisma.$disconnect();
    await pool.end();
    await pg.stop();
    await db.close();
  });
  const student = await prisma.user.create({ data: {
    name: "Sinh viên", email: "student@school.test", password: "private-password", role: "STUDENT", studentCode: "20260001",
  } });
  const teacher = await prisma.user.create({ data: {
    name: "Giảng viên", email: "teacher@school.test", password: "private-password", role: "TEACHER",
  } });
  const token = user => jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET);
  async function request(method, user, body, expected = 200) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/profile/me`, {
      method, headers: { "Content-Type": "application/json", ...(user && { Authorization: `Bearer ${token(user)}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  await t.test("GET includes safe user identity and empty profile for a new account", async () => {
    const profile = await request("GET", student);
    assert.equal(profile.user.id, student.id);
    assert.equal(profile.user.studentCode, "20260001");
    assert.equal(profile.phone, null);
    assert.equal(profile.nameSchool, null);
    assert.equal(profile.user.password, undefined);
    assert.equal(profile.user.tokens, undefined);
    await request("GET", null, undefined, 401);
  });
  await t.test("all student fields and uploaded avatar round-trip; login email remains unchanged", async () => {
    const saved = await request("PATCH", student, {
      phone: "0901234567", birthDate: "2003-02-28", story: "Xin chào", emailPersonal: "me@example.test",
      nameSchool: "HUST", nameClass: "CNTT-K68", major: "CNTT", department: "CNTT", avatar: "https://example.test/avatar.jpg",
      email: "do-not-change@example.test", role: "ADMIN", userId: teacher.id,
    });
    assert.equal(saved.user.email, student.email);
    assert.equal(saved.user.role, "STUDENT");
    assert.equal(saved.user.avatar, "https://example.test/avatar.jpg");
    assert.equal(saved.emailPersonal, "me@example.test");
    assert.equal(saved.nameClass, "CNTT-K68");
    assert.equal(saved.department, "CNTT");
    assert.equal(saved.user.password, undefined);
    assert.deepEqual(await request("GET", student), saved);
    const untouched = await request("GET", teacher);
    assert.equal(untouched.phone, null);
    assert.equal(untouched.user.avatar, null);
  });
  await t.test("partial updates preserve hidden role fields and can clear personal fields", async () => {
    await request("PATCH", teacher, { title: "Giảng viên", major: "Kỹ thuật máy tính", nameSchool: "HUST" });
    const updated = await request("PATCH", teacher, { phone: " 0123456789 ", story: "" });
    assert.equal(updated.title, "Giảng viên");
    assert.equal(updated.major, "Kỹ thuật máy tính");
    assert.equal(updated.phone, "0123456789");
    assert.equal(updated.story, null);
    const cleared = await request("PATCH", student, { emailPersonal: "", birthDate: "" });
    assert.equal(cleared.emailPersonal, null);
    assert.equal(cleared.birthDate, null);
    assert.equal(cleared.nameClass, "CNTT-K68");
  });
  await t.test("invalid input is rejected before either avatar or profile changes", async () => {
    const before = await request("GET", student);
    for (const body of [
      { avatar: "content://device/photo" }, { birthDate: "2003-02-30" }, { birthDate: "2999-01-01" },
      { emailPersonal: "invalid" }, { story: "x".repeat(1001) },
      { avatar: "https://example.test/new.jpg", phone: { invalid: true } }, { role: "ADMIN" },
    ]) await request("PATCH", student, body, 400);
    assert.deepEqual(await request("GET", student), before);
    await request("GET", { id: 9999, role: "STUDENT" }, undefined, 404);
  });
  await t.test("refresh includes identity changes made after login", async () => {
    await prisma.user.update({ where: { id: student.id }, data: { name: "Tên mới", email: "new@school.test" } });
    const current = await request("GET", student);
    assert.equal(current.user.name, "Tên mới");
    assert.equal(current.user.email, "new@school.test");
    assert.equal(current.nameClass, "CNTT-K68");
  });
});
