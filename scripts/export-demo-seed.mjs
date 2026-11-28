import "dotenv/config";
import { createHash } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import pg from "pg";
import { faceEncryptionMetadata } from "./demo-face-data.mjs";

// Prisma stores timestamp-without-time-zone values as UTC. Keep PostgreSQL's
// original text instead of letting pg interpret these values in the host zone.
pg.types.setTypeParser(1114, (value) => value);
pg.types.setTypeParser(1184, (value) => value);
pg.types.setTypeParser(1082, (value) => value);

const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const demoHash = (value) => createHash("sha256").update(`demo:${value}`).digest("hex");
const excludedTables = new Set(["RefreshToken", "DeviceToken"]);
const output = new URL("../prisma/seed-data/demo.snapshot.json", import.meta.url);

function sanitizeMetadata(value) {
  if (Array.isArray(value)) return value.map(sanitizeMetadata);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    /password|secret|token|nonce|embedding|latitude|longitude/i.test(key)
      ? null : sanitizeMetadata(item),
  ]));
}

function demoRow(table, source) {
  const row = { ...source };
  if (table === "User") delete row.password;
  if (table === "AttendanceDevice") row.secretHash = null;
  if (table === "AttendanceSessionConfig") row.bleTokenHash = null;
  if (table === "AttendanceAttempt") {
    row.latitude = null;
    row.longitude = null;
    row.locationAccuracyM = null;
  }
  if (table === "AttendanceBleEvidence" && row.tokenFingerprint) {
    row.tokenFingerprint = demoHash(row.tokenFingerprint);
  }
  if (table === "AttendanceFaceVerification") {
    row.challengeHash = null;
    row.evidenceUrl = null;
  }
  if (table === "AttendanceSessionChallenge") {
    row.challengeHash = demoHash(`challenge:${row.id}`);
    row.tokenFingerprint = row.tokenFingerprint ? demoHash(row.tokenFingerprint) : null;
    row.nonce = row.nonce ? `demo-challenge-${row.id}` : null;
    // Retain history without restoring a challenge that a client could use.
    row.consumedAt ??= row.issuedAt;
  }
  if (table === "AttendanceAuditLog") row.metadata = sanitizeMetadata(row.metadata);
  return row;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 30_000,
  });
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [source] } = await client.query(
      'SELECT current_database() AS database, current_schema() AS schema',
    );
    if (source.schema !== "public") throw new Error("Expected the public schema.");
    const { rows: tableRows } = await client.query(`
      SELECT tablename FROM pg_tables
      WHERE schemaname = current_schema() AND tablename NOT LIKE '\\_%'
      ORDER BY tablename
    `);
    const { rows: references } = await client.query(`
      SELECT child.relname AS child, parent.relname AS parent
      FROM pg_constraint con
      JOIN pg_class child ON child.oid = con.conrelid
      JOIN pg_class parent ON parent.oid = con.confrelid
      JOIN pg_namespace ns ON ns.oid = child.relnamespace
      WHERE con.contype = 'f' AND ns.nspname = current_schema()
    `);
    const tables = {};
    for (const { tablename: table } of tableRows) {
      const { rows: columnRows } = await client.query(`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = $1
        ORDER BY ordinal_position
      `, [table]);
      const columns = columnRows.map(({ column_name }) => column_name);
      const { rows: [{ count }] } = await client.query(`SELECT count(*) FROM ${quote(table)}`);
      // Select credentials neither for output nor for sanitization.
      const exportColumns = columns.filter((column) => table !== "User" || column !== "password");
      const rows = excludedTables.has(table) ? [] : (await client.query(
        `SELECT ${exportColumns.map(quote).join(", ")} FROM ${quote(table)} ORDER BY "id"`,
      )).rows.map((row) => demoRow(table, row));
      tables[table] = {
        sourceCount: Number(count),
        columns,
        dependsOn: [...new Set(references.filter((ref) => ref.child === table)
          .map((ref) => ref.parent))].sort(),
        rows,
      };
    }
    await client.query("COMMIT");
    const snapshot = {
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      source,
      timestampConvention: "UTC for PostgreSQL timestamp without time zone; date-only values unchanged",
      faceEncryption: faceEncryptionMetadata(
        tables.FaceEmbeddingSample?.rows || [],
        process.env.ATTENDANCE_FACE_ENCRYPTION_KEY_BASE64,
      ),
      demoChanges: [
        "User passwords are replaced at seed time with SCHOOL_HUB_DEMO_PASSWORD (default SchoolHub@2026).",
        "RefreshToken and DeviceToken rows are excluded.",
        "FaceProfile and encrypted FaceEmbeddingSample rows are preserved; the source ATTENDANCE_FACE_ENCRYPTION_KEY_BASE64 is required separately.",
        "Device secrets, BLE token hashes, face evidence URLs and precise locations are cleared.",
        "Challenges are replaced with consumed demo challenges; credential fields in audit metadata are cleared.",
      ],
      tables,
    };
    await mkdir(new URL(".", output), { recursive: true });
    const temporary = new URL(`${output.href}.tmp`);
    await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    await rename(temporary, output);
    console.log(JSON.stringify({
      snapshot: "prisma/seed-data/demo.snapshot.json",
      tables: Object.fromEntries(Object.entries(tables).map(([name, data]) => [name, {
        database: data.sourceCount, demo: data.rows.length,
      }])),
    }, null, 2));
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Demo export failed: ${error.message}`);
  process.exitCode = 1;
});
