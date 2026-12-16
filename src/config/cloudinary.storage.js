import { pipeline } from "node:stream";

// Multer's storage interface keeps uploads streaming instead of buffering entire
// files in memory. Use the Cloudinary SDK directly to support its current v2 API.
export function createCloudinaryStorage(cloudinary) {
  return {
    _handleFile(req, file, callback) {
      let completed = false;
      const done = (error, result) => {
        if (completed) return;
        completed = true;
        callback(error, result);
      };

      try {
        const destination = cloudinary.uploader.upload_stream({
          folder: "school-hub-attachments",
          resource_type: "auto",
        }, (error, result) => {
          if (error) return done(error);
          if (!result?.secure_url || !result?.public_id) {
            return done(new Error("Upload returned no file URL or public ID"));
          }
          done(null, {
            path: result.secure_url,
            filename: result.public_id,
            size: result.bytes ?? 0,
            resource_type: result.resource_type || "image",
          });
        });
        pipeline(file.stream, destination, (error) => {
          if (error) done(error);
        });
      } catch (error) {
        file.stream.resume();
        done(error);
      }
    },

    _removeFile(req, file, callback) {
      if (!file.filename) return callback(null);
      try {
        cloudinary.uploader.destroy(file.filename, {
          invalidate: true,
          resource_type: file.resource_type || "image",
        }, callback);
      } catch (error) {
        callback(error);
      }
    },
  };
}

const MANAGED_CLOUDINARY_FOLDERS = [
  "school-hub-attachments/",
  "school-hub-attendance-evidence/",
];

export function createCloudinaryBufferUploader(cloudinary, { folder = "school-hub-attendance-evidence" } = {}) {
  return (buffer, { publicId } = {}) => new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream({
      folder,
      resource_type: "image",
      format: "jpg",
      ...(publicId ? { public_id: publicId } : {}),
    }, (error, result) => {
      if (error) return reject(error);
      if (!result?.secure_url) {
        return reject(new Error("Cloudinary upload returned no secure_url"));
      }
      resolve({
        url: result.secure_url,
        publicId: result.public_id || null,
      });
    });
    uploadStream.end(buffer);
  });
}

export function cloudinaryAttachmentFromUrl(rawUrl, cloudName) {
  if (!cloudName || typeof rawUrl !== "string") return null;

  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.hostname !== "res.cloudinary.com") return null;

    const [urlCloudName, resourceType, deliveryType, ...path] = url.pathname
      .split("/")
      .filter(Boolean)
      .map(decodeURIComponent);
    if (urlCloudName !== cloudName || !["image", "video", "raw"].includes(resourceType)
      || deliveryType !== "upload" || path.length === 0) return null;

    if (/^v\d+$/.test(path[0])) path.shift();
    let publicId = path.join("/");
    if (!MANAGED_CLOUDINARY_FOLDERS.some((prefix) => publicId.startsWith(prefix)) || publicId.includes("..")) {
      return null;
    }

    // Cloudinary includes the delivery extension in image/video URLs, but raw
    // assets include it in the public ID used by the destroy API.
    if (resourceType !== "raw") publicId = publicId.replace(/\.[^/.]+$/, "");
    return publicId ? { publicId, resourceType } : null;
  } catch {
    return null;
  }
}

export function createCloudinaryAttachmentDeleter(cloudinary, cloudName) {
  return async (url) => {
    const asset = cloudinaryAttachmentFromUrl(url, cloudName);
    if (!asset) return { managed: false, deleted: false };

    const result = await cloudinary.uploader.destroy(asset.publicId, {
      resource_type: asset.resourceType,
      type: "upload",
      invalidate: true,
    });
    if (result?.result !== "ok" && result?.result !== "not found") {
      throw new Error(`Cloudinary could not delete attachment (${result?.result || "unknown result"})`);
    }
    return { managed: true, deleted: result.result === "ok" };
  };
}
