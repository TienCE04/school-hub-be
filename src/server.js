import app from "./app.js";
import "dotenv/config";
import express from 'express';
import prisma from './config/prisma.js';

import { initSocket } from './realtime/gateway/index.js';
import { initFirebase } from './config/firebase.js';
import { warmAttendanceRemoteConfig } from './modules/attendance/attendance.remote-config.js';
import { attendanceScheduler } from './modules/attendance/attendance.scheduler.js';
import {
  purgeExpiredAttendanceFaceEvidence,
  purgeExpiredFaceProfiles,
} from './modules/attendance/attendance.checkin.service.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";

async function startServer() {
  try {
    await prisma.$connect();
    console.log(" Connected to database");

    const server = app.listen(PORT, HOST, () => {
      console.log(` Server listening at http://${HOST}:${PORT}`);
    });

    // Initialize socket
    initSocket(server);

    // Initialize Firebase Admin
    initFirebase();
    warmAttendanceRemoteConfig();

    // One adaptive deadline timer plus one 60-second recovery watchdog.
    attendanceScheduler.start();
    server.once("close", () => attendanceScheduler.stop());

    const purgeExpiredFaceSamples = () => {
      purgeExpiredFaceProfiles().catch((error) => {
        console.error("Expired face profile cleanup failed:", error);
      });
      purgeExpiredAttendanceFaceEvidence().catch((error) => {
        console.error("Expired attendance face evidence cleanup failed:", error);
      });
    };
    purgeExpiredFaceSamples();
    const faceRetentionTimer = setInterval(purgeExpiredFaceSamples, 60 * 60 * 1000);
    faceRetentionTimer.unref();

  } catch (err) {
    console.error(" Database connection failed:", err);
    process.exit(1);
  }
}

startServer();
// triggered restart
