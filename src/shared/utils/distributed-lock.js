import { randomUUID } from "node:crypto";
import { pubClient } from "../../realtime/redis.js";

const RELEASE_LOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

/**
 * Runs `work` under a distributed Redis lock (`SET NX PX` + compare-and-delete).
 * Falls back to local execution when Redis is disconnected (single-node / unit tests).
 */
export const withDistributedLock = async (
  lockKey,
  ttlMs,
  work,
  { redis = pubClient } = {},
) => {
  if (!redis || redis.status !== "ready") {
    return { acquired: true, result: await work() };
  }

  const fullKey = `school-hub:lock:${lockKey}`;
  const token = randomUUID();
  let acquired = false;
  try {
    const reply = await redis.set(fullKey, token, "PX", Math.max(100, Number(ttlMs) || 10_000), "NX");
    acquired = reply === "OK";
  } catch {
    // Redis transient error: degrade gracefully so background maintenance still runs.
    return { acquired: true, result: await work() };
  }

  if (!acquired) {
    return { acquired: false, result: null };
  }

  try {
    return { acquired: true, result: await work() };
  } finally {
    try {
      if (redis.status === "ready") {
        await redis.eval(RELEASE_LOCK_SCRIPT, 1, fullKey, token);
      }
    } catch {
      // Lock expires automatically via PX TTL.
    }
  }
};
