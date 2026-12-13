import prisma from "../../config/prisma.js";
import { deleteCloudinaryAttachment } from "../../config/cloudinary.js";

export const normalizePostAttachments = (attachments) => {
  if (!Array.isArray(attachments)) {
    throw new Error("Attachments must be an array");
  }

  const seenUrls = new Set();
  const normalized = [];

  for (const att of attachments) {
    const rawUrl = typeof att === "string" ? att : att?.url;
    const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
    if (!url) {
      throw new Error("Attachment URL is required");
    }
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);

    const rawSize = typeof att === "string" ? 0 : Number(att?.size ?? 0);
    const size = Number.isFinite(rawSize) && rawSize >= 0 ? Math.trunc(rawSize) : 0;
    const fallbackName = url.split("/").pop() || "Attachment";

    normalized.push({
      name: typeof att === "string"
        ? fallbackName
        : (String(att?.name || "").trim() || fallbackName),
      url,
      mimeType: typeof att === "string"
        ? "application/octet-stream"
        : (String(att?.mimeType || "").trim() || "application/octet-stream"),
      size,
    });
  }

  return normalized;
};

export const createAttachmentCleanup = ({
  database = prisma,
  deleteAttachment = deleteCloudinaryAttachment,
} = {}) => {
  return async (urls = []) => {
    const uniqueUrls = [...new Set(
      urls
        .filter((url) => typeof url === "string")
        .map((url) => url.trim())
        .filter(Boolean),
    )];

    const summary = {
      deleted: [],
      skippedReferenced: [],
      skippedUnmanaged: [],
      failed: [],
    };

    for (const url of uniqueUrls) {
      let referencedElsewhere = null;
      try {
        referencedElsewhere = await database.attachment?.findFirst?.({
          where: { url },
          select: { id: true },
        });
        if (!referencedElsewhere && database.driveFile?.findFirst) {
          referencedElsewhere = await database.driveFile.findFirst({
            where: { url },
            select: { id: true },
          });
        }
      } catch (error) {
        console.error(`Could not verify shared attachment (${url}); skipping Cloudinary deletion:`, error.message);
        summary.failed.push(url);
        continue;
      }

      if (referencedElsewhere) {
        summary.skippedReferenced.push(url);
        continue;
      }

      let result;
      let lastError;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          result = await deleteAttachment(url);
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          if (attempt === 0) {
            console.warn(`Retrying Cloudinary attachment deletion (${url}) after error:`, error.message);
          } else {
            console.error(`Cloudinary attachment deletion failed after one retry (${url}):`, error.message);
          }
        }
      }

      if (lastError) {
        summary.failed.push(url);
      } else if (result && !result.managed) {
        summary.skippedUnmanaged.push(url);
      } else {
        summary.deleted.push(url);
      }
    }

    return summary;
  };
};

export const cleanupUnreferencedCloudinaryAttachments = createAttachmentCleanup();
