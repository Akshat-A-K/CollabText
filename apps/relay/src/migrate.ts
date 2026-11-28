import "dotenv/config";
import { createDatabasePool, migrateDatabase } from "./database.js";

const pool = createDatabasePool();

try {
  await migrateDatabase(pool);
  console.log("Database schema is up to date");
} finally {
  await pool.end();
}
