import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { storageStub, type SqlAs } from "./storageStub";

/**
 * A local stand-in for a Supabase project's database API: PostgreSQL with the stub and the
 * migrations, and PostgREST (the API server Supabase runs) in front of it, so the Supabase
 * client library can be tested for real. Needs PostgreSQL's server binaries (PG_BIN, default
 * /usr/lib/postgresql/16/bin) and a PostgREST binary (POSTGREST_BIN, or `postgrest` on PATH);
 * `available()` says whether they are there. Postgres runs as the `postgres` system user when
 * the tests run as root (it refuses to run as root).
 */

const PG_BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/16/bin";
const POSTGREST_BIN = process.env.POSTGREST_BIN ?? "postgrest";
const ROOT = path.resolve(__dirname, "..");
const JWT_SECRET = crypto.randomBytes(32).toString("hex");

function which(bin: string): boolean {
  if (bin.includes("/")) return fs.existsSync(bin);
  try {
    execFileSync("sh", ["-c", `command -v ${bin}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function available(): boolean {
  return fs.existsSync(path.join(PG_BIN, "postgres")) && which(POSTGREST_BIN);
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

const base64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/** A JWT as Supabase Auth issues it (HS256), for the given role and user. */
export function jwt(claims: { role: string; sub?: string }): string {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 }));
  const signature = base64url(crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest());
  return `${header}.${body}.${signature}`;
}

/** Most rows the test server returns per request. */
export const MAX_ROWS = 5;

export interface LocalApi {
  /** The API's address (PostgREST at the root, where Supabase serves it under /rest/v1). */
  url: string;
  /** Answers a Storage request (a URL with /storage/v1/), see storageStub.ts. */
  storage(request: Request): Promise<Response>;
  /** A Supabase client signed in as `uid`; `afterRequest` gets the URL of each request after its response arrives. */
  clientFor(uid: string, afterRequest?: (url: string) => void): SupabaseClient;
  /** A Supabase client that sends `token` as its access token (to test rejected tokens). */
  clientWithToken(token: string, afterRequest?: (url: string) => void): SupabaseClient;
  createUser(email: string): string;
  /** Runs SQL as the database superuser (test setup only). */
  sql(statement: string): string;
  stop(): Promise<void>;
}

export async function startLocalApi(): Promise<LocalApi> {
  const asRoot = process.getuid?.() === 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pgapi-"));
  const data = path.join(dir, "data");
  const run = (bin: string, args: string[]) =>
    asRoot ? execFileSync("runuser", ["-u", "postgres", "--", path.join(PG_BIN, bin), ...args], { stdio: "pipe" }) : execFileSync(path.join(PG_BIN, bin), args, { stdio: "pipe" });
  if (asRoot) execFileSync("chown", ["postgres", dir]);
  run("initdb", ["-D", data, "-A", "trust", "-U", "postgres", "--no-sync"]);
  const pgPort = await freePort();
  run("pg_ctl", ["-D", data, "-o", `-p ${pgPort} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off`, "-w", "-l", path.join(dir, "log"), "start"]);

  const psql = (args: string[]) =>
    execFileSync("psql", ["-h", "127.0.0.1", "-p", String(pgPort), "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-At", ...args], {
      encoding: "utf8",
    });
  psql(["-f", path.join(ROOT, "tests/supabase-stub.sql")]);
  const migrations = fs.readdirSync(path.join(ROOT, "migrations")).filter((f) => f.endsWith(".sql")).sort();
  psql(["-c", "set role migrator", ...migrations.flatMap((f) => ["-f", path.join(ROOT, "migrations", f)])]);
  // PostgREST connects as `authenticator` and switches to the role in each request's JWT.
  psql(["-c", "create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator;"]);

  const apiPort = await freePort();
  const server: ChildProcess = spawn(POSTGREST_BIN, [], {
    env: {
      ...process.env,
      PGRST_DB_URI: `postgres://authenticator@127.0.0.1:${pgPort}/postgres`,
      PGRST_DB_SCHEMAS: "public",
      PGRST_DB_ANON_ROLE: "anon",
      PGRST_JWT_SECRET: JWT_SECRET,
      PGRST_SERVER_PORT: String(apiPort),
      PGRST_SERVER_HOST: "127.0.0.1",
      PGRST_LOG_LEVEL: "crit",
      // Far below Supabase's default of 1000, so the tests see responses cut short by the server.
      PGRST_DB_MAX_ROWS: String(MAX_ROWS),
    },
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${apiPort}`;
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${url}/`)).ok) break;
    } catch {
      // not up yet
    }
    if (i > 100) throw new Error("PostgREST did not start");
    await new Promise((r) => setTimeout(r, 100));
  }

  // Supabase serves PostgREST under /rest/v1; this server serves it at the root. Storage
  // (/storage/v1) is answered by a stand-in that works on the same database (storageStub.ts).
  const sqlAs: SqlAs = (claims, statement) =>
    psql(["-c", `begin; set local role ${claims.role}; set local "request.jwt.claims" = '${JSON.stringify(claims).replace(/'/g, "''")}'; ${statement}; commit;`]);
  const stub = storageStub(sqlAs);
  const storage = (request: Request) => {
    const { pathname } = new URL(request.url);
    return stub(request, pathname.slice(pathname.indexOf("/storage/v1/") + "/storage/v1".length));
  };
  const rewrite: typeof fetch = async (input, init) => {
    const address = String(input instanceof Request ? input.url : input);
    if (address.includes("/storage/v1/")) return storage(new Request(address, init));
    return fetch(address.replace("/rest/v1", ""), init);
  };
  const clientWithToken = (token: string, afterRequest?: (url: string) => void): SupabaseClient => {
    const send: typeof fetch = async (input, init) => {
      const response = await rewrite(input, init);
      afterRequest?.(decodeURIComponent(String(input instanceof Request ? input.url : input)));
      return response;
    };
    return createClient(url, jwt({ role: "anon" }), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: send, headers: { Authorization: `Bearer ${token}` } },
    });
  };
  let users = 0;
  return {
    url,
    storage,
    clientFor: (uid, afterRequest) => clientWithToken(jwt({ role: "authenticated", sub: uid }), afterRequest),
    clientWithToken,
    createUser(email) {
      const id = `00000000-0000-4000-9000-${String(++users).padStart(12, "0")}`;
      psql(["-c", `insert into auth.users (id, email) values ('${id}', '${email.replace(/'/g, "''")}')`]);
      return id;
    },
    sql: (statement) => psql(["-c", statement]),
    async stop() {
      server.kill();
      try {
        run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
