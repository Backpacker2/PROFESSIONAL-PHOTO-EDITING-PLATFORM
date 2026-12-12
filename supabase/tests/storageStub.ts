/**
 * A stand-in for Supabase Storage's object API, for tests through `@supabase/supabase-js`.
 * It answers the requests storage-js sends for upload, download and remove, and does what the
 * real server does with the database: it writes and reads `storage.objects` as the signed-in
 * user (role `authenticated` with the token's claims), so the bucket's RLS policies and triggers
 * (e.g. the storage limit) decide, and it checks the bucket's size and type limits. The files
 * themselves are kept in memory. Not covered: resumable uploads, signed URLs, image transforms,
 * listing, and the exact error texts of the real server (codes are mapped as documented:
 * 400/403/404/409/413/415).
 */

export type SqlAs = (claims: { sub: string; role: string }, statement: string) => string;

interface StoredObject {
  body: ArrayBuffer;
  type: string;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const error = (status: number, code: string, message: string) => json(status === 404 ? 400 : status, { statusCode: String(status), error: code, message });
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** Claims of a token (signature not checked: the database API next to it checks tokens). */
function claimsOf(authorization: string | null): { sub: string; role: string } | null {
  const token = authorization?.replace(/^Bearer /, "") ?? "";
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as { sub?: string; role?: string };
    return claims.role ? { sub: claims.sub ?? "", role: claims.role } : null;
  } catch {
    return null;
  }
}

export function storageStub(sqlAs: SqlAs) {
  const files = new Map<string, StoredObject>();

  /** Runs SQL as the request's user; database errors become Storage errors. */
  function run(claims: { sub: string; role: string }, statement: string): { rows: string[] } | Response {
    try {
      const out = sqlAs(claims, statement).trim();
      return { rows: out ? out.split("\n") : [] };
    } catch (e) {
      const message = String((e as { stderr?: string }).stderr ?? e).replace(/^[\s\S]*?ERROR:\s*/, "").split("\n")[0];
      if (/row-level security/.test(message)) return error(403, "Unauthorized", message);
      return error(400, "DatabaseError", message);
    }
  }

  return async function handle(request: Request, path: string): Promise<Response> {
    const claims = claimsOf(request.headers.get("authorization"));
    if (!claims) return error(400, "InvalidJWT", "invalid token");
    const match = /^\/object\/([^/]+)(?:\/(.+))?$/.exec(path);
    if (!match) return error(404, "not_found", `not served in this test: ${path}`);
    const bucket = decodeURIComponent(match[1]);
    const name = match[2] ? decodeURIComponent(match[2]) : null;

    if (request.method === "POST" && name) {
      const form = await request.formData();
      const file = [...form.values()].find((v): v is File => typeof v !== "string");
      if (!file) return error(400, "InvalidRequest", "no file");
      const limits = run(claims.role === "service_role" ? claims : { sub: "", role: "service_role" },
        `select coalesce(file_size_limit, -1), coalesce(array_to_string(allowed_mime_types, ','), '') from storage.buckets where id = ${literal(bucket)}`);
      if (limits instanceof Response) return limits;
      if (limits.rows.length === 0) return error(404, "Bucket not found", "Bucket not found");
      const [sizeLimit, types] = limits.rows[0].split("|");
      if (Number(sizeLimit) >= 0 && file.size > Number(sizeLimit)) return error(413, "Payload too large", "The object exceeded the maximum allowed size");
      if (types && !types.split(",").includes(file.type)) return error(415, "invalid_mime_type", `mime type ${file.type} is not supported`);
      const upsert = request.headers.get("x-upsert") === "true";
      const metadata = literal(JSON.stringify({ size: file.size, mimetype: file.type }));
      const insert = `insert into storage.objects (bucket_id, name, owner, metadata) values (${literal(bucket)}, ${literal(name)}, auth.uid(), ${metadata})`;
      const written = run(
        claims,
        upsert ? `${insert} on conflict (bucket_id, name) do update set metadata = excluded.metadata returning id` : `${insert} on conflict do nothing returning id`,
      );
      if (written instanceof Response) return written;
      if (written.rows.length === 0) return error(409, "Duplicate", "The resource already exists");
      files.set(`${bucket}/${name}`, { body: await file.arrayBuffer(), type: file.type });
      return json(200, { Id: written.rows[0], Key: `${bucket}/${name}` });
    }

    if (request.method === "GET" && name) {
      const seen = run(claims, `select name from storage.objects where bucket_id = ${literal(bucket)} and name = ${literal(name)}`);
      if (seen instanceof Response) return seen;
      const stored = files.get(`${bucket}/${name}`);
      if (seen.rows.length === 0 || !stored) return error(404, "not_found", "Object not found");
      return new Response(stored.body, { status: 200, headers: { "content-type": stored.type } });
    }

    if (request.method === "DELETE" && !name) {
      const { prefixes } = (await request.json()) as { prefixes: string[] };
      const list = prefixes.map(literal).join(", ");
      const removed = run(claims, `delete from storage.objects where bucket_id = ${literal(bucket)} and name in (${list}) returning name`);
      if (removed instanceof Response) return removed;
      for (const n of removed.rows) files.delete(`${bucket}/${n}`);
      return json(200, removed.rows.map((n) => ({ name: n, bucket_id: bucket })));
    }

    return error(404, "not_found", `not served in this test: ${request.method} ${path}`);
  };
}
