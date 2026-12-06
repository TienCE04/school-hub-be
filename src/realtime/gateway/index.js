import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { pubClient, subClient } from "../redis.js";
import { SOCKET_EVENTS } from "../events/index.js";
import { verifyToken } from "../../shared/utils/jwt.js";
import prisma from "../../config/prisma.js";

import { registerAttendanceRooms } from "./attendance.rooms.js";

let io;

export const initSocket = (server) => {
  io = new Server(server, {
    pingTimeout: 60000,
    pingInterval: 25000,
    cors: {
      origin: "*", // Adjust this based on your frontend URL in production
      methods: ["GET", "POST"]
    }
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
    const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.split(' ')[1];
    if (!token) {
      return next(new Error("Authentication error: No token provided"));
    }

    try {
      const decoded = verifyToken(token);
      socket.user = decoded;
      next();
    } catch (err) {
      return next(new Error("Authentication error: Invalid token"));
    }
  });

  io.on(SOCKET_EVENTS.CONNECT, async (socket) => {
    console.log(`User connected: ${socket.user?.id} (Socket ID: ${socket.id})`);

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
        const participants = await prisma.participant.findMany({ where: { conversationId }, select: { userId: true } });
        if (!participants.some(p => p.userId === socket.user.id)) return;
        for (const p of participants) if (p.userId !== socket.user.id) io.to(`user:${p.userId}`).emit("typing", {
          type: "chat", event: "typing", data: { conversationId, userId: socket.user.id, isTyping: body.isTyping },
        });
      } catch (error) { console.error("Typing delivery failed:", error.message); }
    });

    // Join a room specific to the user for direct messages/notifications
    if (socket.user?.id) {
      socket.join(`user:${socket.user.id}`);

      try {
        const userWithClasses = await prisma.user.findUnique({
          where: { id: socket.user.id },
          include: { classMembers: { include: { class: true } } }
        });

        if (userWithClasses?.classMembers) {
          userWithClasses.classMembers.forEach(cm => {
            socket.join(`class:${cm.class.id}`);
          });
        }
      } catch (err) {
        console.error("Error joining class rooms:", err);
      }
    }

    socket.on(SOCKET_EVENTS.DISCONNECT, (reason) => {
      console.log(`User disconnected: ${socket.user?.id} (Socket ID: ${socket.id}) due to: ${reason}`);
    });
  });

  return io;
};

export const getIO = () => {
  if (!io) {
    throw new Error("Socket.io is not initialized!");
  }
  return io;
};
