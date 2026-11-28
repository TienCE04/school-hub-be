import { createDecipheriv, createHash } from "node:crypto";

// Keep the source ciphertext intact. Only a fingerprint of the separate
// server key is stored in the snapshot; neither the key nor vectors are saved.
export function faceEncryptionMetadata(samples, encodedKey) {
  if (!samples.length) return null;
  const key = Buffer.from(encodedKey || "", "base64");
  if (key.length !== 32) {
    throw new Error("Face samples require the source ATTENDANCE_FACE_ENCRYPTION_KEY_BASE64 (32 bytes).");
  }
  for (const sample of samples) {
    const envelope = sample.embedding;
    if (envelope?.algorithm !== "A256GCM" || envelope.keyVersion !== "v1") {
      throw new Error(`Face sample ${sample.id} must contain an encrypted A256GCM envelope.`);
    }
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
      decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
      const vector = JSON.parse(Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final(),
      ]).toString("utf8"));
      if (!Array.isArray(vector) || vector.length !== sample.dimension
        || vector.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
        throw new Error("Invalid face vector.");
      }
    } catch {
      throw new Error(`Cannot decrypt face sample ${sample.id}; use the source ATTENDANCE_FACE_ENCRYPTION_KEY_BASE64.`);
    }
  }
  return {
    algorithm: "A256GCM",
    keyVersion: "v1",
    keySha256: createHash("sha256").update(key).digest("hex"),
  };
}

export function verifyFaceSnapshot(snapshot, encodedKey) {
  const samples = snapshot.tables.FaceEmbeddingSample?.rows || [];
  const metadata = faceEncryptionMetadata(samples, encodedKey);
  if (metadata && snapshot.faceEncryption?.keySha256 !== metadata.keySha256) {
    throw new Error("Face encryption key does not match the snapshot key fingerprint.");
  }
}
