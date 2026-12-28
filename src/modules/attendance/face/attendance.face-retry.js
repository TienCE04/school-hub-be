// Cấu hình thử lại mặc định: 5 ảnh/vòng × 2 vòng tự động + 1 ảnh chụp thủ công cuối = 11 lượt tối đa
export const FACE_CAPTURES_PER_ROUND = 5;
export const FACE_AUTOMATIC_ROUNDS = 2;
export const FACE_MAX_CAPTURES = FACE_CAPTURES_PER_ROUND * FACE_AUTOMATIC_ROUNDS + 1;

// Tính giới hạn số lượt chụp tự động, số vòng và tổng lượt tối đa dựa trên remote config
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

// Xác định bước tiếp theo sau mỗi lần không khớp:
// - null: đã hết lượt (chốt REVIEW hoặc REJECTED)
// - MANUAL_FACE_FINAL: lượt cuối cùng yêu cầu sinh viên bấm chụp thủ công
// - RETRY_FACE_ROUND: hết 1 vòng tự động, tạm dừng và cấp động tác mới cho vòng sau
// - RETRY_FACE: tiếp tục chụp tự động trong cùng vòng hiện tại
export const getFaceRetryStep = (completedCaptures, limits = {}) => {
  const { capturesPerRound, maxCaptures } = getFaceRetryLimits(limits);
  if (completedCaptures >= maxCaptures) return null;
  if (completedCaptures === maxCaptures - 1) return "MANUAL_FACE_FINAL";
  if (completedCaptures > 0 && completedCaptures < maxCaptures - 1 && completedCaptures % capturesPerRound === 0) {
    return "RETRY_FACE_ROUND";
  }
  return "RETRY_FACE";
};
