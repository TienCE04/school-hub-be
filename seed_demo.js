import "dotenv/config";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import bcrypt from "bcrypt";
import pg from "pg";
import { verifyFaceSnapshot } from "./scripts/demo-face-data.mjs";

const SNAPSHOT_URL = new URL("./prisma/seed-data/demo.snapshot.json", import.meta.url);
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const qualified = (table) => `"public".${quote(table)}`;

function validateSnapshot(snapshot) {
  if (snapshot.formatVersion !== 1 || snapshot.source?.schema !== "public") {
    throw new Error("Unsupported demo snapshot format or schema.");
  }
  if (!snapshot.tables?.User?.rows.length || !snapshot.tables?.Semester?.rows.length) {
    throw new Error("Demo snapshot must contain users and semesters.");
  }
  for (const [name, table] of Object.entries(snapshot.tables)) {
    if (!Array.isArray(table.columns) || !Array.isArray(table.rows)
      || !Array.isArray(table.dependsOn) || name.startsWith("_")) {
      throw new Error(`Invalid snapshot table: ${name}`);
    }
    for (const row of table.rows) {
      if (!Number.isSafeInteger(row.id)
        || Object.keys(row).some((column) => !table.columns.includes(column))) {
        throw new Error(`Invalid snapshot row in ${name}.`);
      }
    }
  }
  for (const name of ["RefreshToken", "DeviceToken"]) {
    if (snapshot.tables[name]?.rows.length) {
      throw new Error(`Demo snapshot must not contain live ${name} data.`);
    }
  }
  if (snapshot.tables.User.rows.some((user) => Object.hasOwn(user, "password"))) {
    throw new Error("Demo snapshot must not contain source password hashes.");
  }
}

function insertionOrder(tables) {
  const ordered = [];
  const visiting = new Set();
  const complete = new Set();
  function visit(name) {
    if (complete.has(name)) return;
    if (!tables[name]) throw new Error(`Missing referenced table: ${name}`);
    if (visiting.has(name)) throw new Error(`Cyclic table dependency: ${name}`);
    visiting.add(name);
    for (const parent of tables[name].dependsOn) visit(parent);
    visiting.delete(name);
    complete.add(name);
    ordered.push(name);
  }
  for (const name of Object.keys(tables)) visit(name);
  return ordered;
}

export async function loadDemoSnapshot() {
  const snapshot = JSON.parse(await readFile(SNAPSHOT_URL, "utf8"));
  validateSnapshot(snapshot);
  return snapshot;
}

// The caller supplies a connected pg-compatible client. This function never
// connects to the source database when restoring into a separate demo database.
export async function restoreDemoSnapshot(client, snapshot, {
  database = snapshot.source.database,
  confirmation = process.env.SCHOOL_HUB_RESET_CONFIRM,
  password = process.env.SCHOOL_HUB_DEMO_PASSWORD || "SchoolHub@2026",
  adminPassword = process.env.SCHOOL_HUB_ADMIN_PASSWORD || password,
  faceEncryptionKey = process.env.ATTENDANCE_FACE_ENCRYPTION_KEY_BASE64,
} = {}) {
  validateSnapshot(snapshot);
  if (!database || confirmation !== database) {
    throw new Error(`Set SCHOOL_HUB_RESET_CONFIRM=${database} to replace demo data.`);
  }
  // Verify every encrypted sample before connecting a transaction or truncating.
  verifyFaceSnapshot(snapshot, faceEncryptionKey);
  const order = insertionOrder(snapshot.tables);
  const passwordHash = await bcrypt.hash(password, 10);
  const adminPasswordHash = adminPassword === password ? passwordHash : await bcrypt.hash(adminPassword, 12);
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    const { rows: [target] } = await client.query(
      'SELECT current_database() AS database, current_schema() AS schema',
    );
    if (target.database !== database || target.schema !== "public") {
      throw new Error(`Expected public schema in ${database}; connected to ${target.database}.`);
    }
    const { rows: tableRows } = await client.query(`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
    `);
    if (!tableRows.some(({ tablename }) => tablename === "_prisma_migrations")) {
      throw new Error("Apply Prisma migrations before seeding the database.");
    }
    const actualTables = tableRows.map(({ tablename }) => tablename)
      .filter((name) => name !== "_prisma_migrations");
    if (actualTables.length !== order.length
      || actualTables.some((name) => !Object.hasOwn(snapshot.tables, name))) {
      throw new Error("Database tables differ from the snapshot; refusing to replace data.");
    }
    for (const name of order) {
      const { rows: columns } = await client.query(`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1
      `, [name]);
      const expected = snapshot.tables[name].columns;
      if (columns.length !== expected.length
        || columns.some(({ column_name }) => !expected.includes(column_name))) {
        throw new Error(`Schema mismatch for ${name}; no data was replaced.`);
      }
    }

    // Explicit tables and no CASCADE: unrelated tables cannot be erased.
    // _prisma_migrations is deliberately kept intact.
    await client.query(`TRUNCATE TABLE ${order.map(qualified).join(", ")} RESTART IDENTITY`);
    const counts = {};
    for (const name of order) {
      const table = snapshot.tables[name];
      const rows = name === "User"
        ? table.rows.map((row) => ({ ...row, password: row.role === "ADMIN" ? adminPasswordHash : passwordHash }))
        : table.rows;
      if (rows.length) {
        const columns = table.columns.map(quote).join(", ");
        // PostgreSQL casts dates/enums/JSON using the target table's own types.
        // JSON objects remain objects and SQL NULL remains SQL NULL.
        await client.query(`
          INSERT INTO ${qualified(name)} (${columns})
          SELECT ${columns}
          FROM json_populate_recordset(NULL::${qualified(name)}, $1::json)
        `, [JSON.stringify(rows)]);
      }
      const { rows: [{ count }] } = await client.query(`SELECT count(*) FROM ${qualified(name)}`);
      counts[name] = Number(count);
      if (counts[name] !== rows.length) throw new Error(`Seed count mismatch for ${name}.`);
    }
    // Explicit snapshot IDs must not collide with IDs generated later by the app.
    for (const name of order) {
      const { rows: [{ sequence }] } = await client.query(
        "SELECT pg_get_serial_sequence($1, 'id') AS sequence", [qualified(name)],
      );
      if (!sequence) continue;
      const { rows: [{ lastId }] } = await client.query(
        `SELECT max("id") AS "lastId" FROM ${qualified(name)}`,
      );
      await client.query("SELECT setval($1::regclass, $2, $3)", [sequence, lastId ?? 1, lastId != null]);
    }
    await client.query("COMMIT");
    return counts;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  const snapshot = await loadDemoSnapshot();
  const database = process.env.SCHOOL_HUB_SEED_DATABASE || snapshot.source.database;
  if (process.argv.includes("--check")) {
    console.log(JSON.stringify({
      exportedAt: snapshot.exportedAt,
      tables: Object.fromEntries(Object.entries(snapshot.tables).map(([name, data]) => [name, data.rows.length])),
      semesters: snapshot.tables.Semester.rows,
      demoChanges: snapshot.demoChanges,
    }, null, 2));
    return;
  }
  // Refuse before connecting if the user has not explicitly selected the target.
  if (process.env.SCHOOL_HUB_RESET_CONFIRM !== database) {
    throw new Error(`Set SCHOOL_HUB_RESET_CONFIRM=${database} to replace demo data.`);
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 60_000,
  });
  try {
    await client.connect();
    const counts = await restoreDemoSnapshot(client, snapshot, { database });
    console.log(JSON.stringify({
      database, exportedAt: snapshot.exportedAt, seeded: counts,
      loginPassword: "SCHOOL_HUB_DEMO_PASSWORD, or SchoolHub@2026 when unset",
      demoChanges: snapshot.demoChanges,
    }, null, 2));
  } finally {
    await client.end();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(`Demo seed failed: ${error.message}`);
    process.exitCode = 1;
  });
}
