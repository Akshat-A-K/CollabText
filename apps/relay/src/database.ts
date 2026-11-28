import { readFile } from "node:fs/promises";
import { Pool } from "pg";

export function createDatabasePool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL must be set");
  }

  return new Pool({ connectionString });
}

export async function migrateDatabase(pool: Pool): Promise<void> {
  const schema = await readFile(new URL("../schema.sql", import.meta.url), "utf8");
  await pool.query(schema);
}
