import app from "./app.js";
import "dotenv/config";
import prisma, { pool } from "./config/prisma.js";
import { pubClient, subClient } from "./realtime/redis.js";

import { initSocket, closeSocket } from "./realtime/gateway/index.js";
import { initFirebase } from "./config/firebase.js";
import {
  initAttendanceRemoteConfigSync,
  warmAttendanceRemoteConfig,
} from "./modules/attendance/shared/attendance.remote-config.js";
import { attendanceScheduler } from "./modules/attendance/jobs/attendance.scheduler.js";
import {
  purgeExpiredAttendanceFaceEvidence,
  purgeExpiredAuthTokens,
  purgeExpiredFaceProfiles,
} from "./modules/attendance/attendance.checkin.service.js";
import { withDistributedLock } from "./shared/utils/distributed-lock.js";

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const SHUTDOWN_TIMEOUT_MS = Number(process.env.SHUTDOWN_TIMEOUT_MS || 15_000);

async function startServer() {
  try {
    await prisma.$connect();
    console.log(" Connected to database");

    const server = app.listen(PORT, HOST, () => {
      console.log(` Server listening at http://${HOST}:${PORT}`);
    });

    // Keep-alive slightly longer than typical reverse proxies (Nginx/ALB default 60s) to avoid 502 races.
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;

    // Initialize socket & multi-instance attendance config sync
    initSocket(server);
    const stopConfigSync = initAttendanceRemoteConfigSync({ pubClient });

    // Initialize Firebase Admin & warm remote config cache
    initFirebase();
    warmAttendanceRemoteConfig();

    // One adaptive deadline timer plus one 60-second recovery watchdog.
    attendanceScheduler.start();

    const runHourlyMaintenance = () => {
      withDistributedLock("maintenance:hourly-cleanup", 10 * 60 * 1000, async () => {
        await purgeExpiredFaceProfiles().catch((error) => {
          console.error("Expired face profile cleanup failed:", error);
        });
        await purgeExpiredAttendanceFaceEvidence().catch((error) => {
          console.error("Expired attendance face evidence cleanup failed:", error);
        });
        await purgeExpiredAuthTokens().catch((error) => {
          console.error("Expired auth token cleanup failed:", error);
        });
      }).catch((error) => {
        console.error("Hourly maintenance coordinator failed:", error);
      });
    };

    runHourlyMaintenance();
    const maintenanceTimer = setInterval(runHourlyMaintenance, 60 * 60 * 1000);
    maintenanceTimer.unref();

    let shuttingDown = false;
    const shutdown = async (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`Received ${signal}, shutting down gracefully...`);

      const forceExitTimer = setTimeout(() => {
        console.error("Graceful shutdown timed out, forcing exit");
        process.exit(1);
      }, SHUTDOWN_TIMEOUT_MS);
      forceExitTimer.unref();

      clearInterval(maintenanceTimer);
      attendanceScheduler.stop();

      await Promise.allSettled([
        new Promise((resolve) => server.close(() => resolve())),
        closeSocket(),
        stopConfigSync(),
      ]);

      await Promise.allSettled([
        pubClient.status === "ready" ? pubClient.quit() : Promise.resolve(pubClient.disconnect()),
        subClient.status === "ready" ? subClient.quit() : Promise.resolve(subClient.disconnect()),
        prisma.$disconnect(),
      ]);
      await pool.end().catch(() => {});

      clearTimeout(forceExitTimer);
      process.exit(0);
    };

    process.once("SIGTERM", () => void shutdown("SIGTERM"));
    process.once("SIGINT", () => void shutdown("SIGINT"));
  } catch (err) {
    console.error(" Database connection failed:", err);
    process.exit(1);
  }
}

startServer();
