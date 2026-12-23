-- CreateTable
CREATE TABLE "AttendanceGlobalConfig" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "faceSimilarityThreshold" DOUBLE PRECISION,
    "bleRssiThreshold" INTEGER,
    "bleMinScanCount" INTEGER NOT NULL DEFAULT 3,
    "bleScanDurationSeconds" INTEGER NOT NULL DEFAULT 8,
    "maxAttemptSeconds" INTEGER NOT NULL DEFAULT 90,
    "faceChallengeTtlSeconds" INTEGER NOT NULL DEFAULT 60,
    "bleTokenTtlSeconds" INTEGER NOT NULL DEFAULT 90,
    "bleTokenRotateSeconds" INTEGER NOT NULL DEFAULT 60,
    "faceCapturesPerRound" INTEGER NOT NULL DEFAULT 5,
    "faceAutomaticRounds" INTEGER NOT NULL DEFAULT 2,
    "faceAutoCaptureCount" INTEGER,
    "faceManualMaxAttempts" INTEGER,
    "faceRetentionDays" INTEGER NOT NULL DEFAULT 365,
    "faceLivenessEnabled" BOOLEAN NOT NULL DEFAULT true,
    "faceChallengeEnabled" BOOLEAN NOT NULL DEFAULT true,
    "faceEvidenceCloudinaryEnabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AttendanceGlobalConfig_pkey" PRIMARY KEY ("id")
);
