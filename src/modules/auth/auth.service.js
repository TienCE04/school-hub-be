import bcrypt from "bcrypt";
import crypto from "node:crypto";
import * as repo from "./auth.repository.js";
import {
  generateAccessToken,
  generateRefreshToken,
} from "../../shared/utils/jwt.js";
import { hashToken } from "../../shared/utils/hash.js";
import prisma from "../../config/prisma.js";
import { sendPasswordResetEmail } from "../../shared/services/passwordResetMailer.js";

export const login = async ({ email, password }) => {
  const user = await repo.findUserByEmail(email);
  if (!user) throw new Error("User not found");

  const isMatch = await bcrypt.compare(password, user.password);
  if (!isMatch) throw new Error("Wrong password");

  const accessToken = generateAccessToken(user);
  const refreshToken = generateRefreshToken(user);

  const hashed = hashToken(refreshToken);

  await repo.saveRefreshToken(
    user.id,
    hashed,
    new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  );

  const { password: _, ...safeUser } = user;

  return {
    accessToken,
    refreshToken,
    expiresIn: 900,
    user: safeUser,
  };
};

export const refresh = async (oldToken) => {
  const hashed = hashToken(oldToken);

  const tokenDoc = await repo.findRefreshToken(hashed);
  if (!tokenDoc) throw new Error("Invalid refresh token");

  if (tokenDoc.expiresAt < new Date()) {
    throw new Error("Token expired");
  }

  const user = await repo.findUserById(tokenDoc.userId);
  if (!user) throw new Error("User not found");

  const newAccessToken = generateAccessToken(user);
  const newRefreshToken = generateRefreshToken(user);

  // rotate token
  await repo.deleteRefreshToken(hashed);

  await repo.saveRefreshToken(
    user.id,
    hashToken(newRefreshToken),
    new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  );

  return {
    accessToken: newAccessToken,
    refreshToken: newRefreshToken,
    expiresIn: 900,
  };
};
export const createUser = async (data) => {
  const existing = await repo.findUserByEmail(data.email);
  if (existing) throw new Error("Email already exists");

  const hashedPassword = await bcrypt.hash(data.password, 10);

  return repo.createUser({
    ...data,
    password: hashedPassword,
  });
};

export const changePassword = async (userId, { oldPassword, newPassword }) => {
  const user = await repo.findUserById(userId);
  if (!user) throw new Error("User not found");

  const isMatch = await bcrypt.compare(oldPassword, user.password);
  if (!isMatch) throw new Error("Old password incorrect");

  const hashed = await bcrypt.hash(newPassword, 10);

  await prisma.user.update({
    where: { id: userId },
    data: { password: hashed },
  });

  await prisma.refreshToken.deleteMany({
    where: { userId },
  });
};

export const requestPasswordReset = async (email) => {
  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true, email: true, name: true },
  });
  if (!user) return;

  const now = new Date();
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  const expiresAt = new Date(now.getTime() + 30 * 60 * 1000);

  await prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    await tx.passwordResetToken.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) } },
    });
    await tx.passwordResetToken.create({
      data: { userId: user.id, tokenHash, expiresAt },
    });
  });

  try {
    await sendPasswordResetEmail({ email: user.email, name: user.name, token });
  } catch (error) {
    console.error("Password reset email delivery failed:", error.message);
    try {
      await prisma.passwordResetToken.deleteMany({ where: { tokenHash } });
    } catch (cleanupError) {
      console.error("Password reset token cleanup failed:", cleanupError.message);
    }
  }
};

export const resetPasswordWithToken = async ({ token, newPassword }) => {
  const tokenHash = hashToken(token);
  const hashedPassword = await bcrypt.hash(newPassword, 10);
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const tokenRecord = await tx.passwordResetToken.findUnique({
      where: { tokenHash },
      select: { userId: true, expiresAt: true, usedAt: true, revokedAt: true },
    });
    if (!tokenRecord || tokenRecord.usedAt || tokenRecord.revokedAt || tokenRecord.expiresAt <= now) {
      const error = new Error("Invalid password reset token");
      error.code = "INVALID_PASSWORD_RESET_TOKEN";
      throw error;
    }

    const consumed = await tx.passwordResetToken.updateMany({
      where: { tokenHash, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (consumed.count !== 1) {
      const error = new Error("Invalid password reset token");
      error.code = "INVALID_PASSWORD_RESET_TOKEN";
      throw error;
    }

    await tx.user.update({
      where: { id: tokenRecord.userId },
      data: { password: hashedPassword },
    });
    await tx.refreshToken.deleteMany({ where: { userId: tokenRecord.userId } });
    await tx.passwordResetToken.updateMany({
      where: {
        userId: tokenRecord.userId,
        tokenHash: { not: tokenHash },
        usedAt: null,
        revokedAt: null,
      },
      data: { revokedAt: now },
    });
  });
};
