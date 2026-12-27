import express from "express";
import cors from "cors";
import prisma from "./config/prisma.js";
import { pubClient } from "./realtime/redis.js";

import authRoute from "./modules/auth/auth.route.js";
import assignmentRoute from "./modules/assignments/assignments.route.js";
import classRoute from "./modules/classes/classes.route.js";
import scheduleRoute from "./modules/schedule/schedule.route.js";
import messageRoute from "./modules/messages/messages.route.js";
import driveRoute from "./modules/drive/drive.route.js";
import profileRoute from "./modules/profile/profile.route.js";
import userRoute from "./modules/users/users.route.js";
import leaveRequestRoute from "./modules/leave_requests/leave-requests.route.js";
import mediaRoute from "./modules/media/media.route.js";
import attendanceRoute from "./modules/attendance/attendance.route.js";

const app = express();

app.disable("x-powered-by");
app.set(
  "trust proxy",
  process.env.TRUST_PROXY !== undefined ? Number(process.env.TRUST_PROXY) || true : 1,
);

app.use(
  cors({
    origin: process.env.CORS_ORIGIN
      ? process.env.CORS_ORIGIN.split(",").map((origin) => origin.trim())
      : true,
    credentials: true,
  }),
);

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

app.use(express.json({ limit: "2mb" }));

// Fast liveness probe (zero DB/Redis I/O)
app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok", uptimeSeconds: Math.floor(process.uptime()) });
});

// Readiness probe for load balancers / orchestrators
app.get("/api/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({
      status: "ready",
      database: "up",
      redis: pubClient.status,
      uptimeSeconds: Math.floor(process.uptime()),
    });
  } catch {
    res.status(503).json({
      status: "degraded",
      database: "down",
      redis: pubClient.status,
    });
  }
});

// Auth
app.use("/api/auth", authRoute);

// Profile
app.use("/api/profile", profileRoute);

// Assignments
app.use("/api/assignments", assignmentRoute);

// Classes
app.use("/api/classes", classRoute);

// Schedule
app.use("/api/schedule", scheduleRoute);

// Messages
app.use("/api/messages", messageRoute);

// Drive Storage
app.use("/api/drive", driveRoute);

// Users
app.use("/api/users", userRoute);

// Leave Requests
app.use("/api/leave-requests", leaveRequestRoute);

// Media
app.use("/api/media", mediaRoute);

// Attendance
app.use("/api/attendance", attendanceRoute);

// Global error handler (malformed JSON bodies & uncaught middleware/controller errors)
app.use((err, _req, res, _next) => {
  if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
    return res.status(400).json({ message: "Invalid JSON payload" });
  }
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ message: "Payload too large" });
  }
  const statusCode = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  if (statusCode >= 500) {
    console.error("Unhandled server error:", err);
  }
  return res.status(statusCode).json({
    message: statusCode >= 500 ? "Internal server error" : (err?.message || "Bad request"),
  });
});

export default app;
