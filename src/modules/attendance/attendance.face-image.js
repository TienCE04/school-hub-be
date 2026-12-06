import { badRequest } from "./attendance.checkin.shared.js";

const MAX_IMAGE_BYTES = 256 * 1024;

// Optional for older app versions. New clients submit the JPEG used for this capture.
export const decodeFaceEvidenceImage = (value) => {
  if (value == null) return null;
  if (typeof value !== "string" || !value.length
      || value.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4
      || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw badRequest("evidenceImageBase64 must be a JPEG image of at most 256 KB");
  }
  const image = Buffer.from(value, "base64");
  if (image.length > MAX_IMAGE_BYTES || image.length < 4
      || image[0] !== 0xff || image[1] !== 0xd8
      || image.at(-2) !== 0xff || image.at(-1) !== 0xd9
      || image.toString("base64") !== value) {
    throw badRequest("evidenceImageBase64 must contain a valid JPEG image");
  }
  return image;
};
