import express from "express";
import * as controller from "./auth.controller.js";
import { authenticate } from "../../shared/middleware/auth.middleware.js";
import { authorize } from "../../shared/middleware/role.middleware.js";
import { createRateLimit } from "../../shared/middleware/rate-limit.middleware.js";

const router = express.Router();

router.post("/login", controller.login);
router.post("/refresh", controller.refresh);
router.post("/forgot-password", createRateLimit({ windowMs: 15 * 60 * 1000, max: 5 }), controller.forgotPassword);
router.post("/reset-password", createRateLimit({ windowMs: 15 * 60 * 1000, max: 10 }), controller.resetPassword);
router.post(
  "/register",
  authenticate,
  authorize(["ADMIN"]),
  controller.createUser,
);
router.post("/change-password", authenticate, controller.changePassword);
router.post("/logout", authenticate, controller.logout);

export default router;
