export const FACE_CAPTURES_PER_ROUND = 5;
export const FACE_AUTOMATIC_ROUNDS = 2;
export const FACE_MAX_CAPTURES = FACE_CAPTURES_PER_ROUND * FACE_AUTOMATIC_ROUNDS + 1;

export const getFaceRetryLimits = ({
  autoCaptureCount = null,
  capturesPerRound = FACE_CAPTURES_PER_ROUND,
  automaticRounds = FACE_AUTOMATIC_ROUNDS,
} = {}) => {
  const safeCapturesPerRound = Number.isInteger(capturesPerRound) && capturesPerRound >= 1
    ? capturesPerRound
    : FACE_CAPTURES_PER_ROUND;
  const safeAutomaticRounds = Number.isInteger(automaticRounds) && automaticRounds >= 1
    ? automaticRounds
    : FACE_AUTOMATIC_ROUNDS;

  if (Number.isInteger(autoCaptureCount) && autoCaptureCount >= 0) {
    const effectiveCapturesPerRound = autoCaptureCount === 0
      ? 1
      : Math.min(safeCapturesPerRound, autoCaptureCount);
    return {
      autoCaptureCount,
      capturesPerRound: effectiveCapturesPerRound,
      automaticRounds: autoCaptureCount === 0 ? 0 : Math.ceil(autoCaptureCount / effectiveCapturesPerRound),
      maxCaptures: autoCaptureCount + 1,
    };
  }

  const maxCaptures = safeCapturesPerRound * safeAutomaticRounds + 1;
  return {
    autoCaptureCount: safeCapturesPerRound * safeAutomaticRounds,
    capturesPerRound: safeCapturesPerRound,
    automaticRounds: safeAutomaticRounds,
    maxCaptures,
  };
};

export const getFaceRetryStep = (completedCaptures, limits = {}) => {
  const { capturesPerRound, maxCaptures } = getFaceRetryLimits(limits);
  if (completedCaptures >= maxCaptures) return null;
  if (completedCaptures === maxCaptures - 1) return "MANUAL_FACE_FINAL";
  if (completedCaptures > 0 && completedCaptures < maxCaptures - 1 && completedCaptures % capturesPerRound === 0) {
    return "RETRY_FACE_ROUND";
  }
  return "RETRY_FACE";
};
