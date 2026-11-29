import "dotenv/config";
import { randomBytes } from "node:crypto";
import { writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import bcrypt from "bcrypt";
import pg from "pg";

// Only inserts a new administrator. Existing users and passwords are preserved.
export async function createAdmin(client, { email, name, password }) {
  email = email?.trim().toLowerCase();
  name = name?.trim();
  if (!email || !name || !password || password.length < 12) {
    throw new Error("Admin name, email and a password of at least 12 characters are required.");
  }
  const hash = await bcrypt.hash(password, 12);
  const { rows } = await client.query(`
    INSERT INTO "User" (name, email, password, role, "updatedAt")
    VALUES ($1, $2, $3, 'ADMIN', CURRENT_TIMESTAMP)
    ON CONFLICT (email) DO NOTHING
    RETURNING id, name, email, role
  `, [name, email, hash]);
  if (rows.length) return { created: true, user: rows[0] };
  const { rows: existing } = await client.query(
    'SELECT id, name, email, role FROM "User" WHERE email = $1', [email],
  );
  if (existing[0]?.role !== "ADMIN") {
    throw new Error("This email belongs to a non-admin account. No account was changed.");
  }
  return { created: false, user: existing[0] };
}

async function main() {
  const envFile = process.argv.find((arg) => arg.startsWith("--env-file="))?.slice(11);
  const fileEnv = envFile ? dotenv.parse(await readFile(resolve(envFile))) : {};
  const connectionString = envFile ? fileEnv.DATABASE_URL : process.env.DATABASE_URL;
  if (!connectionString || !/^postgres(ql)?:\/\//.test(connectionString)) {
    throw new Error("A complete PostgreSQL DATABASE_URL is required.");
  }
  const password = process.env.SCHOOL_HUB_ADMIN_PASSWORD || `Sh!${randomBytes(24).toString("base64url")}`;
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 15000, statement_timeout: 15000 });
  try {
    await client.connect();
    const result = await createAdmin(client, {
      email: process.env.SCHOOL_HUB_ADMIN_EMAIL || "admin@schoolhub.local",
      name: process.env.SCHOOL_HUB_ADMIN_NAME || "School Hub Admin",
      password,
    });
    if (result.created) {
      await writeFile(new URL("../.admin-credentials.local.json", import.meta.url),
        JSON.stringify({ email: result.user.email, password, createdAt: new Date().toISOString(),
          database: new URL(connectionString).pathname.slice(1) }, null, 2) + "\n", { mode: 0o600 });
    }
    console.log(JSON.stringify({ ...result, credentialsFile: result.created ? ".admin-credentials.local.json (Git ignored)" : null }));
  } finally { await client.end(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => { console.error(`Create admin failed: ${error.code || "ERROR"}: ${error.message}`); process.exitCode = 1; });
}
