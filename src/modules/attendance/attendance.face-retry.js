export const FACE_CAPTURES_PER_ROUND = 5;
export const FACE_AUTOMATIC_ROUNDS = 2;
export const FACE_MAX_CAPTURES = FACE_CAPTURES_PER_ROUND * FACE_AUTOMATIC_ROUNDS + 1;

export const getFaceRetryStep = (completedCaptures) => {
  if (completedCaptures >= FACE_MAX_CAPTURES) return null;
  if (completedCaptures === FACE_MAX_CAPTURES - 1) return "MANUAL_FACE_FINAL";
  if (completedCaptures === FACE_CAPTURES_PER_ROUND) return "RETRY_FACE_ROUND";
  return "RETRY_FACE";
};
