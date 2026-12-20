import { Pool } from "pg";
const globalForPool = globalThis as unknown as { millsPool?: Pool };
export const pool = globalForPool.millsPool || new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes("localhost") ? undefined : { rejectUnauthorized: true },
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000
});
if (process.env.NODE_ENV !== "production") globalForPool.millsPool = pool;
