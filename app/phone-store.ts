let schemaReady: Promise<void> | null = null;

/** Keeps local/older D1 databases working even before drizzle migrations are applied. */
export async function ensurePhoneTables(db: D1Database) {
  if (!schemaReady) {
    schemaReady = (async () => {
      await db.prepare(
        "CREATE TABLE IF NOT EXISTS phone_verifications (user_id TEXT PRIMARY KEY, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified')), code_salt TEXT, code_hash TEXT, expires_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, last_sent_at INTEGER NOT NULL DEFAULT 0, verified_at INTEGER, updated_at INTEGER NOT NULL)",
      ).run();
      await db.prepare(
        "CREATE TABLE IF NOT EXISTS netgsm_tokens (id TEXT PRIMARY KEY, access_token TEXT, refresh_token TEXT, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
      ).run();
      await db.prepare(
        "CREATE TABLE IF NOT EXISTS phone_login_codes (phone TEXT PRIMARY KEY, user_id TEXT NOT NULL, email TEXT NOT NULL, code_salt TEXT, code_hash TEXT, expires_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, last_sent_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)",
      ).run();
      await db.prepare(
        "CREATE TABLE IF NOT EXISTS phone_signup_codes (phone TEXT PRIMARY KEY, code_salt TEXT, code_hash TEXT, expires_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, last_sent_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)",
      ).run();
    })().catch(error => {
      schemaReady = null;
      throw error;
    });
  }
  await schemaReady;
}
