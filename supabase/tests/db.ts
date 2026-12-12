import { PGlite, type Results } from "@electric-sql/pglite";
import fs from "node:fs";
import path from "node:path";

/**
 * A fresh Postgres database (PGlite) with the Supabase stand-ins (supabase-stub.sql) and every
 * migration applied in order, and helpers to run SQL as a signed-in user, as an anonymous
 * visitor or as the server (service role), the way Supabase's API does.
 */

const MIGRATIONS = path.resolve(__dirname, "../migrations");
const STUB = path.resolve(__dirname, "supabase-stub.sql");

export interface TestDb {
  db: PGlite;
  /** Creates an account (as Supabase Auth would) and returns its id. */
  createUser(email: string): Promise<string>;
  /** Runs SQL as the signed-in user `uid` (role authenticated). */
  asUser<T = Record<string, unknown>>(uid: string, sql: string, params?: unknown[]): Promise<Results<T>>;
  /** Runs SQL as a visitor who is not signed in (role anon). */
  asAnon<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Results<T>>;
  /** Runs SQL as the server (role service_role, bypasses RLS). */
  asService<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Results<T>>;
}

export async function createTestDb(): Promise<TestDb> {
  const db = new PGlite();
  await db.exec(fs.readFileSync(STUB, "utf8"));
  // Migrations run as a non-superuser, like Supabase's `postgres` role (see the stub).
  await db.exec("set role migrator");
  for (const file of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(fs.readFileSync(path.join(MIGRATIONS, file), "utf8"));
  }
  await db.exec("reset role");

  async function as<T>(role: string, uid: string | null, sql: string, params: unknown[] = []): Promise<Results<T>> {
    await db.exec(`set role ${role}`);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid ?? ""]);
    try {
      return await db.query<T>(sql, params);
    } finally {
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.sub', '', false)");
    }
  }

  let users = 0;
  return {
    db,
    async createUser(email) {
      const id = `00000000-0000-4000-8000-${String(++users).padStart(12, "0")}`;
      await db.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
      return id;
    },
    asUser: (uid, sql, params) => as("authenticated", uid, sql, params),
    asAnon: (sql, params) => as("anon", null, sql, params),
    asService: (sql, params) => as("service_role", null, sql, params),
  };
}
