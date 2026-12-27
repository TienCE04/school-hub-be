import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { pubClient, subClient } from "../redis.js";
import { SOCKET_EVENTS } from "../events/index.js";
import { verifyToken } from "../../shared/utils/jwt.js";
import prisma from "../../config/prisma.js";

import { registerAttendanceRooms } from "./attendance.rooms.js";

let io;

const PARTICIPANT_CACHE_TTL_MS = 30_000;
const PARTICIPANT_CACHE_MAX_ENTRIES = 2_000;
const conversationParticipantsCache = new Map();

const getCachedConversationParticipantIds = async (conversationId) => {
  const now = Date.now();
  const cached = conversationParticipantsCache.get(conversationId);
  if (cached && cached.expiresAt > now) {
    return cached.userIds;
  }

  const participants = await prisma.participant.findMany({
    where: { conversationId },
    select: { userId: true },
  });
  const userIds = participants.map((p) => p.userId);

  if (conversationParticipantsCache.size >= PARTICIPANT_CACHE_MAX_ENTRIES) {
    const oldestKey = conversationParticipantsCache.keys().next().value;
    if (oldestKey !== undefined) conversationParticipantsCache.delete(oldestKey);
  }
  conversationParticipantsCache.set(conversationId, {
    userIds,
    expiresAt: now + PARTICIPANT_CACHE_TTL_MS,
  });
  return userIds;
};

export const initSocket = (server) => {
  io = new Server(server, {
    pingTimeout: 60000,
    pingInterval: 25000,
    cors: {
      origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",").map((s) => s.trim()) : "*",
      methods: ["GET", "POST"],
    },
  });

  // Setup Redis Adapter
  try {
    io.adapter(createAdapter(pubClient, subClient));
    console.log("Redis adapter for Socket.io configured");
  } catch (err) {
    console.error("Error setting up Redis adapter:", err);
  }

  // Authentication Middleware
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.split(" ")[1];
    if (!token) {
      return next(new Error("Authentication error: No token provided"));
    }

    try {
      const decoded = verifyToken(token);
      socket.user = decoded;
      next();
    } catch {
      return next(new Error("Authentication error: Invalid token"));
    }
  });

  io.on(SOCKET_EVENTS.CONNECT, async (socket) => {
    registerAttendanceRooms(socket, prisma);
    let lastTypingAt = 0;
    socket.on("typing", async (body = {}) => {
      if (!body || typeof body !== "object") return;
      const conversationId = Number(body.conversationId);
      if (!Number.isSafeInteger(conversationId) || conversationId <= 0 || typeof body.isTyping !== "boolean") return;
      const now = Date.now();
      if (now - lastTypingAt < (body.isTyping ? 1500 : 250)) return;
      lastTypingAt = now;
      try {
        const participantIds = await getCachedConversationParticipantIds(conversationId);
        if (!participantIds.includes(socket.user.id)) return;
        const recipientRooms = participantIds
          .filter((userId) => userId !== socket.user.id)
          .map((userId) => `user:${userId}`);
        if (recipientRooms.length > 0) {
          io.to(recipientRooms).emit("typing", {
            type: "chat",
            event: "typing",
            data: { conversationId, userId: socket.user.id, isTyping: body.isTyping },
          });
        }
      } catch (error) {
        console.error("Typing delivery failed:", error.message);
      }
    });

    // Join user's personal room and ONLY active class rooms using an index-only query
    if (socket.user?.id) {
      socket.join(`user:${socket.user.id}`);

      try {
        const activeMemberships = await prisma.classMember.findMany({
          where: { userId: socket.user.id, status: "ACTIVE" },
          select: { classId: true },
        });

        if (activeMemberships.length > 0) {
          socket.join(activeMemberships.map((cm) => `class:${cm.classId}`));
        }
      } catch (err) {
        console.error("Error joining class rooms:", err);
      }
    }

    socket.on(SOCKET_EVENTS.DISCONNECT, () => {});
  });

  return io;
};

export const getIO = () => {
  if (!io) {
    throw new Error("Socket.io is not initialized!");
  }
  return io;
};

export const closeSocket = () =>
  new Promise((resolve) => {
    conversationParticipantsCache.clear();
    if (!io) {
      resolve();
      return;
    }
    io.close(() => {
      io = undefined;
      resolve();
    });
  });
