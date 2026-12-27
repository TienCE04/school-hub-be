import express from "express";
import * as controller from "./auth.controller.js";
import { authenticate } from "../../shared/middleware/auth.middleware.js";
import { authorize } from "../../shared/middleware/role.middleware.js";
import { createRateLimit } from "../../shared/middleware/rate-limit.middleware.js";

const router = express.Router();

router.post(
  "/login",
  createRateLimit({ windowMs: 15 * 60 * 1000, max: 30, keyPrefix: "auth:login" }),
  controller.login,
);
router.post(
  "/refresh",
  createRateLimit({ windowMs: 60 * 1000, max: 120, keyPrefix: "auth:refresh" }),
  controller.refresh,
);
router.post(
  "/forgot-password",
  createRateLimit({ windowMs: 15 * 60 * 1000, max: 5, keyPrefix: "auth:forgot-password" }),
  controller.forgotPassword,
);
router.post(
  "/reset-password",
  createRateLimit({ windowMs: 15 * 60 * 1000, max: 10, keyPrefix: "auth:reset-password" }),
  controller.resetPassword,
);
router.post(
  "/register",
  authenticate,
  authorize(["ADMIN"]),
  controller.createUser,
);
router.post(
  "/change-password",
  authenticate,
  createRateLimit({ windowMs: 15 * 60 * 1000, max: 10, keyPrefix: "auth:change-password", keyByUser: true }),
  controller.changePassword,
);
router.post("/logout", authenticate, controller.logout);

export default router;
