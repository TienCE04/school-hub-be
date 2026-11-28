import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import express from "express";
import jwt from "jsonwebtoken";
import { v2 as cloudinary } from "cloudinary";
import mediaRoute from "../src/modules/media/media.route.js";
import { createCloudinaryStorage } from "../src/config/cloudinary.storage.js";

test("media endpoint streams uploads with Cloudinary v2 and preserves its response", async (t) => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomUUID();
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  const token = jwt.sign({ id: 1, role: "TEACHER" }, process.env.JWT_SECRET);
  let uploadMock;
  const deleted = [];
  // No requests to Cloudinary or the real database in these tests.
  t.mock.method(cloudinary.uploader, "upload_stream", (...args) => uploadMock(...args));
  t.mock.method(cloudinary.uploader, "destroy", (id, options, callback) => {
    deleted.push({ id, ...options });
    callback(null, { result: "ok" });
  });
  const server = express().use("/api/media", mediaRoute).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  const url = `http://127.0.0.1:${server.address().port}/api/media/upload`;
  const form = (count = 1) => {
    const body = new FormData();
    for (let i = 0; i < count; i++) {
      body.append("files", new Blob(["file contents"], { type: "application/pdf" }), `file-${i}.pdf`);
    }
    return body;
  };
  const send = (body, authenticated = true) => fetch(url, {
    method: "POST", body,
    headers: authenticated ? { Authorization: `Bearer ${token}` } : {},
  });
  const successfulStream = (options, callback, index = 0) => {
    assert.deepEqual(options, { folder: "school-hub-attachments", resource_type: "auto" });
    const chunks = [];
    return new Writable({
      write(chunk, encoding, next) { chunks.push(chunk); next(); },
      final(next) {
        const bytes = Buffer.concat(chunks);
        assert.equal(bytes.toString(), "file contents");
        next();
        setImmediate(() => callback(null, {
          public_id: `school-hub-attachments/file-${index}`,
          secure_url: `https://example.test/file-${index}.pdf`,
          bytes: bytes.length, resource_type: "raw",
        }));
      },
    });
  };

  await t.test("returns the same attachment fields for PDF uploads", async () => {
    uploadMock = successfulStream;
    const response = await send(form());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [{
      name: "file-0.pdf", url: "https://example.test/file-0.pdf",
      mimeType: "application/pdf", size: Buffer.byteLength("file contents"),
    }]);
  });

  await t.test("requires authentication before starting an upload", async () => {
    uploadMock = () => assert.fail("Unauthenticated upload reached Cloudinary");
    const response = await send(form(), false);
    assert.equal(response.status, 401);
  });

  await t.test("returns remote upload failures as JSON", async () => {
    uploadMock = (options, callback) => new Writable({
      write(chunk, encoding, next) { next(); },
      final(next) { next(); setImmediate(() => callback(new Error("Cloud upload failed"))); },
    });
    const response = await send(form());
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "Cloud upload failed" });
  });

  await t.test("returns synchronous SDK configuration errors as JSON", async () => {
    uploadMock = () => { throw new Error("Missing upload credentials"); };
    const response = await send(form());
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "Missing upload credentials" });
  });

  await t.test("removes uploaded assets with their resource type when the file limit is exceeded", async () => {
    deleted.length = 0;
    let index = 0;
    uploadMock = (options, callback) => successfulStream(options, callback, index++);
    const response = await send(form(6));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "Unexpected field" });
    assert.equal(deleted.length, 5);
    assert.ok(deleted.every((file) => file.resource_type === "raw" && file.invalidate === true));
  });
});

test("storage reports input stream failures exactly once", async () => {
  let count = 0;
  const storage = createCloudinaryStorage({ uploader: {
    upload_stream(options, callback) {
      return new Writable({
        write(chunk, encoding, next) { next(); },
        destroy(error, next) {
          callback(error || new Error("Upload stream destroyed"));
          next(error);
        },
      });
    },
  } });
  const source = new Readable({
    read() { this.destroy(new Error("Incoming file interrupted")); },
  });
  await new Promise((resolve) => storage._handleFile({}, { stream: source }, (error) => {
    count++;
    assert.match(error.message, /Incoming file interrupted/);
    resolve();
  }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(count, 1);
});
