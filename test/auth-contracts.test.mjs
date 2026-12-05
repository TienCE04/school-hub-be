import { test } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { loginDto } from "../src/modules/auth/dto/login.dto.js";
import { registerDto } from "../src/modules/auth/dto/register.dto.js";
import { refreshDto } from "../src/modules/auth/dto/refresh.dto.js";
import { changePasswordDto } from "../src/modules/auth/dto/changePassword.dto.js";
import { authorize } from "../src/shared/middleware/role.middleware.js";
import { generateAccessToken, generateRefreshToken, verifyToken } from "../src/shared/utils/jwt.js";

test("login requires both email and password", () => {
  assert.deepEqual(loginDto({ email: "student@example.test", password: "secret1" }), {
    email: "student@example.test",
    password: "secret1",
  });
  assert.throws(() => loginDto({ email: "student@example.test" }), /required/);
  assert.throws(() => loginDto({ password: "secret1" }), /required/);
});

test("registration normalizes identity and requires a student code only for students", () => {
  assert.deepEqual(registerDto({
    name: "  Nguyễn Văn A ", email: " STUDENT@EXAMPLE.TEST ", password: "secret1",
    role: "STUDENT", studentCode: " SV1001 ",
  }), {
    name: "Nguyễn Văn A", email: "student@example.test", password: "secret1",
    role: "STUDENT", studentCode: "SV1001",
  });
  assert.equal(registerDto({ name: "Teacher", email: "t@example.test", password: "secret1", role: "TEACHER", studentCode: "ignored" }).studentCode, null);
  assert.throws(() => registerDto({ name: "Student", email: "s@example.test", password: "secret1", role: "STUDENT" }), /Student code/);
  assert.throws(() => registerDto({ name: "Root", email: "r@example.test", password: "secret1", role: "ROOT" }), /Invalid role/);
});

test("refresh and password-change DTOs reject incomplete or weak input", () => {
  assert.equal(refreshDto({ refreshToken: "refresh-token" }), "refresh-token");
  assert.throws(() => refreshDto({}), /required/);
  assert.deepEqual(changePasswordDto({ oldPassword: "old123", newPassword: "new123" }), { oldPassword: "old123", newPassword: "new123" });
  assert.throws(() => changePasswordDto({ oldPassword: "old123", newPassword: "12345" }), /at least 6/);
  assert.throws(() => changePasswordDto({ oldPassword: "old123" }), /Missing password/);
});

test("JWT access and refresh tokens keep distinct claims and signing secrets", () => {
  const previousAccessSecret = process.env.JWT_SECRET;
  const previousRefreshSecret = process.env.JWT_REFRESH_SECRET;
  process.env.JWT_SECRET = "test-access-secret";
  process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
  try {
    const user = { id: 42, role: "TEACHER" };
    const access = generateAccessToken(user);
    const refresh = generateRefreshToken(user);
    assert.deepEqual(verifyToken(access).id, 42);
    assert.equal(verifyToken(access).role, "TEACHER");
    assert.equal(jwt.verify(refresh, "test-refresh-secret").id, 42);
    assert.throws(() => jwt.verify(refresh, "test-access-secret"));
  } finally {
    if (previousAccessSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousAccessSecret;
    if (previousRefreshSecret === undefined) delete process.env.JWT_REFRESH_SECRET;
    else process.env.JWT_REFRESH_SECRET = previousRefreshSecret;
  }
});

test("role middleware permits an allowed role and blocks a different role", () => {
  let nextCalls = 0;
  const response = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  authorize(["TEACHER", "ADMIN"])({ user: { role: "TEACHER" } }, response, () => nextCalls++);
  assert.equal(nextCalls, 1);

  const deniedResponse = { ...response, statusCode: 200, body: null };
  authorize("ADMIN")({ user: { role: "STUDENT" } }, deniedResponse, () => nextCalls++);
  assert.equal(deniedResponse.statusCode, 403);
  assert.deepEqual(deniedResponse.body, { message: "Forbidden" });
  assert.equal(nextCalls, 1);
});
