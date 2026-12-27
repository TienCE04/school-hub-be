import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FACE_CAPTURES_PER_ROUND,
  FACE_MAX_CAPTURES,
  getFaceRetryStep,
} from "../src/modules/attendance/face/attendance.face-retry.js";

test("face verification has two rounds of five and one final manual capture", () => {
  assert.equal(FACE_CAPTURES_PER_ROUND, 5);
  assert.equal(FACE_MAX_CAPTURES, 11);
  assert.equal(getFaceRetryStep(5), "RETRY_FACE_ROUND");
  assert.equal(getFaceRetryStep(9), "RETRY_FACE");
  assert.equal(getFaceRetryStep(10), "MANUAL_FACE_FINAL");
  assert.equal(getFaceRetryStep(11), null);
});
