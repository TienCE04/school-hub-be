import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createAttachmentCleanup,
  normalizePostAttachments,
} from "../src/modules/classes/post-attachment-cleanup.js";

test("normalizePostAttachments validates, trims, deduplicates, and normalizes items", () => {
  const result = normalizePostAttachments([
    "https://res.cloudinary.com/demo/raw/upload/v1/school-hub-attachments/doc.pdf",
    {
      name: "  Ảnh bài giảng  ",
      url: " https://res.cloudinary.com/demo/image/upload/v1/school-hub-attachments/pic.png ",
      mimeType: "image/png",
      size: 2048.9,
    },
    {
      name: "Duplicate URL",
      url: "https://res.cloudinary.com/demo/image/upload/v1/school-hub-attachments/pic.png",
      mimeType: "image/png",
      size: 100,
    },
  ]);

  assert.deepEqual(result, [
    {
      name: "doc.pdf",
      url: "https://res.cloudinary.com/demo/raw/upload/v1/school-hub-attachments/doc.pdf",
      mimeType: "application/octet-stream",
      size: 0,
    },
    {
      name: "Ảnh bài giảng",
      url: "https://res.cloudinary.com/demo/image/upload/v1/school-hub-attachments/pic.png",
      mimeType: "image/png",
      size: 2048,
    },
  ]);

  assert.throws(() => normalizePostAttachments("not-an-array"), /Attachments must be an array/);
  assert.throws(() => normalizePostAttachments([{ name: "Missing URL" }]), /Attachment URL is required/);
});

test("createAttachmentCleanup deletes unreferenced Cloudinary files, skips referenced/unmanaged, and retries once", async () => {
  const referencedUrl = "https://res.cloudinary.com/demo/raw/upload/v1/school-hub-attachments/shared.pdf";
  const driveUrl = "https://res.cloudinary.com/demo/raw/upload/v1/school-hub-attachments/drive.pdf";
  const retryUrl = "https://res.cloudinary.com/demo/image/upload/v1/school-hub-attachments/retry.png";
  const externalUrl = "https://example.com/file.pdf";

  const deleteCalls = new Map();
  const cleanup = createAttachmentCleanup({
    database: {
      attachment: {
        findFirst: async ({ where }) => (where.url === referencedUrl ? { id: 99 } : null),
      },
      driveFile: {
        findFirst: async ({ where }) => (where.url === driveUrl ? { id: 55 } : null),
      },
    },
    deleteAttachment: async (url) => {
      const count = (deleteCalls.get(url) || 0) + 1;
      deleteCalls.set(url, count);
      if (url === retryUrl && count === 1) {
        throw new Error("Transient network error");
      }
      if (url === externalUrl) {
        return { managed: false, deleted: false };
      }
      return { managed: true, deleted: true };
    },
  });

  const summary = await cleanup([
    referencedUrl,
    driveUrl,
    retryUrl,
    retryUrl,
    externalUrl,
  ]);

  assert.deepEqual(summary, {
    deleted: [retryUrl],
    skippedReferenced: [referencedUrl, driveUrl],
    skippedUnmanaged: [externalUrl],
    failed: [],
  });
  assert.equal(deleteCalls.get(referencedUrl), undefined);
  assert.equal(deleteCalls.get(driveUrl), undefined);
  assert.equal(deleteCalls.get(retryUrl), 2);
  assert.equal(deleteCalls.get(externalUrl), 1);
});
