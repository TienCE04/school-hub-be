import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createCipheriv, randomBytes } from "node:crypto";
import bcrypt from "bcrypt";
import { PGlite } from "@electric-sql/pglite";
import { loadDemoSnapshot, restoreDemoSnapshot } from "../seed_demo.js";
import { faceEncryptionMetadata } from "../scripts/demo-face-data.mjs";

const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const databaseName = "postgres";
const faceEncryptionKey = randomBytes(32).toString("base64");
const options = {
  database: databaseName, confirmation: databaseName,
  password: "SeedTestPassword@2026", faceEncryptionKey,
};

test("demo snapshot restores current data with IDs, UTC dates and relationships", async (t) => {
  // Embedded PostgreSQL only: this test never connects to DATABASE_URL.
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(await readFile(new URL("./fixtures/schema.sql", import.meta.url), "utf8"));
  for (const migration of [
    "20261118130000_attendance_session_delete",
    "20261122090000_teacher_session_reminder",
  ]) {
    await db.exec(await readFile(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8"));
  }
  await db.exec(`
    CREATE TABLE "_prisma_migrations" (id text PRIMARY KEY);
    INSERT INTO "_prisma_migrations" VALUES ('preserve-history');
  `);
  const snapshot = await loadDemoSnapshot();
  const samples = snapshot.tables.FaceEmbeddingSample.rows;
  assert.equal(samples.length, snapshot.tables.FaceEmbeddingSample.sourceCount);
  assert.ok(samples.length > 0, "Encrypted face samples are included in the snapshot");
  // Exercise restoration with independent test ciphertext, so CI does not need
  // the source key or decrypt the real biometric vectors.
  for (const sample of samples) {
    assert.equal(sample.embedding.algorithm, "A256GCM");
    assert.ok(snapshot.tables.FaceProfile.rows.some((profile) => profile.id === sample.profileId));
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(faceEncryptionKey, "base64"), iv);
    const vector = Array.from({ length: sample.dimension }, (_, i) => i === 0 ? 1 : 0);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(vector), "utf8"), cipher.final()]);
    sample.embedding = {
      algorithm: "A256GCM", keyVersion: "v1", iv: iv.toString("base64"),
      authTag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64"),
    };
  }
  snapshot.faceEncryption = faceEncryptionMetadata(samples, faceEncryptionKey);

  await assert.rejects(
    restoreDemoSnapshot(db, snapshot, { ...options, faceEncryptionKey: "" }),
    /source ATTENDANCE_FACE_ENCRYPTION_KEY_BASE64/,
  );
  await assert.rejects(
    restoreDemoSnapshot(db, snapshot, { ...options, faceEncryptionKey: randomBytes(32).toString("base64") }),
    /Cannot decrypt face sample/,
  );

  await assert.rejects(
    restoreDemoSnapshot(db, snapshot, { ...options, confirmation: "" }),
    /SCHOOL_HUB_RESET_CONFIRM/,
  );
  await assert.rejects(
    restoreDemoSnapshot(db, snapshot, { ...options, database: "another_db", confirmation: "another_db" }),
    /connected to postgres/,
  );

  const counts = await restoreDemoSnapshot(db, snapshot, options);
  assert.deepEqual(counts, Object.fromEntries(
    Object.entries(snapshot.tables).map(([name, table]) => [name, table.rows.length]),
  ));

  const { rows: columns } = await db.query(`
    SELECT table_name, column_name, data_type FROM information_schema.columns
    WHERE table_schema = 'public'
  `);
  const types = new Map(columns.map((column) => [
    `${column.table_name}.${column.column_name}`, column.data_type,
  ]));
  function normalize(table, row) {
    return Object.fromEntries(Object.entries(row).map(([column, value]) => {
      const type = types.get(`${table}.${column}`);
      if (value != null && type?.startsWith("timestamp")) {
        value = value instanceof Date ? value.toISOString()
          : new Date(`${value.replace(" ", "T")}Z`).toISOString();
      } else if (value != null && type === "date") {
        value = value instanceof Date ? value.toISOString().slice(0, 10) : value;
      }
      return [column, value];
    }));
  }
  for (const [name, table] of Object.entries(snapshot.tables)) {
    // JSON preserves PostgreSQL's UTC timestamp text without the JS client's
    // default conversion through the host's local timezone.
    const result = await db.query(`SELECT to_jsonb(t) AS data FROM ${quote(name)} t ORDER BY id`);
    const rows = result.rows.map(({ data }) => data);
    for (const row of rows) {
      if (name === "User") {
        assert.ok(await bcrypt.compare(options.password, row.password));
        delete row.password;
      }
    }
    assert.deepEqual(rows.map((row) => normalize(name, row)),
      table.rows.map((row) => normalize(name, row)), `Exact data for ${name}`);
  }
  assert.deepEqual((await db.query('SELECT * FROM "_prisma_migrations"')).rows, [
    { id: "preserve-history" },
  ]);
  const { rows: [next] } = await db.query(`
    SELECT nextval(pg_get_serial_sequence('"User"', 'id')) AS id
  `);
  assert.equal(Number(next.id), Math.max(...snapshot.tables.User.rows.map((row) => row.id)) + 1);

  // A broken foreign key after TRUNCATE must roll the whole restore back.
  const broken = structuredClone(snapshot);
  broken.tables.Class.rows[0].semesterId = 99999999;
  await assert.rejects(restoreDemoSnapshot(db, broken, options), /foreign key/i);
  assert.equal(Number((await db.query('SELECT count(*) FROM "User"')).rows[0].count), counts.User);
  assert.equal(Number((await db.query('SELECT count(*) FROM "AttendanceRecord"')).rows[0].count), counts.AttendanceRecord);

  await db.exec('ALTER TABLE "User" ADD COLUMN "unexpectedColumn" text');
  await assert.rejects(restoreDemoSnapshot(db, snapshot, options), /Schema mismatch for User/);
  assert.equal(Number((await db.query('SELECT count(*) FROM "User"')).rows[0].count), counts.User);
});
