import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import pkg from '@prisma/client';
const { PrismaClient } = pkg;
import 'dotenv/config';

const { Pool } = pg;
const connectionString = process.env.DATABASE_URL;
const pool = new Pool({
  connectionString,
  max: Number(process.env.DATABASE_POOL_MAX || 25),
  min: Number(process.env.DATABASE_POOL_MIN || 2),
  idleTimeoutMillis: Number(process.env.DATABASE_POOL_IDLE_TIMEOUT_MS || 30_000),
  connectionTimeoutMillis: Number(process.env.DATABASE_POOL_CONNECT_TIMEOUT_MS || 5_000),
  maxUses: Number(process.env.DATABASE_POOL_MAX_USES || 7_500),
});
const adapter = new PrismaPg(pool);

const prisma = new PrismaClient({ adapter });

export default prisma;
export { pool };
