-- Keep the exact decision inputs for each consumed face capture challenge.
ALTER TABLE "AttendanceSessionChallenge" ADD COLUMN "verificationMetrics" JSONB;
