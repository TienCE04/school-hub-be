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
