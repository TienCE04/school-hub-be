import { pubClient } from "../../realtime/redis.js";

const MAX_LOCAL_BUCKETS = 20_000;
const buckets = new Map();
let lastCleanupAt = 0;
const incrementWindowScript = "local count = redis.call('INCR', KEYS[1]); if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); end; return { count, redis.call('PTTL', KEYS[1]) };";

const incrementLocalBucket = (key, windowMs, now) => {
  if (now - lastCleanupAt > windowMs || buckets.size >= MAX_LOCAL_BUCKETS) {
    for (const [bucketKey, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(bucketKey);
    }
    while (buckets.size >= MAX_LOCAL_BUCKETS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
    lastCleanupAt = now;
  }
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count = Math.min(bucket.count + 1, Number.MAX_SAFE_INTEGER);
  return { count: bucket.count, resetAt: bucket.resetAt };
};

export const createRateLimit = ({
  windowMs,
  max,
  keyPrefix,
  keyByUser = false,
  redis = pubClient,
} = {}) => async (req, res, next) => {
  const now = Date.now();
  const routeScope = keyPrefix || `${req.baseUrl}${req.path}`;
  const subjectKey = keyByUser && req.user?.id
    ? `u:${req.user.id}`
    : `ip:${req.ip || req.socket?.remoteAddress || "unknown"}`;
  const key = `${routeScope}:${subjectKey}`;
  let count;
  let resetAt;
  if (redis && redis.status === "ready") {
    try {
      const [redisCount, ttl] = await redis.eval(
        incrementWindowScript,
        1,
        `school-hub:rate-limit:${key}`,
        windowMs,
      );
      count = Number(redisCount);
      resetAt = now + Math.max(0, Number(ttl));
    } catch {
      ({ count, resetAt } = incrementLocalBucket(key, windowMs, now));
    }
  } else {
    ({ count, resetAt } = incrementLocalBucket(key, windowMs, now));
  }

  res.set("RateLimit-Limit", String(max));
  res.set("RateLimit-Remaining", String(Math.max(0, max - count)));
  res.set("RateLimit-Reset", String(Math.ceil(resetAt / 1000)));
  if (count > max) {
    res.set("Retry-After", String(Math.max(1, Math.ceil((resetAt - now) / 1000))));
    return res.status(429).json({ message: "Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau." });
  }
  return next();
};
