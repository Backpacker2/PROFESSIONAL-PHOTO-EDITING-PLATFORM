import { expect, test } from "./fixtures";

/** The security headers next.config.ts sets, as the production server sends them. */
test("sends a Content Security Policy and the other security headers", async ({ request }) => {
  const response = await request.get("/");
  expect(response.ok()).toBe(true);
  const headers = response.headers();
  const csp = Object.fromEntries(
    headers["content-security-policy"].split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources.join(" ")];
    }),
  );
  expect(csp["default-src"]).toBe("'self'");
  // No eval in production; WebAssembly may compile.
  expect(csp["script-src"]).toBe("'self' 'unsafe-inline' 'wasm-unsafe-eval'");
  // The Anthropic API (opt-in cloud AI) and the cloud project the build was configured with, and
  // nothing else outside this origin.
  const cloud = new URL(process.env.E2E_CLOUD_URL ?? "http://cloud.e2e.test").origin;
  expect(csp["connect-src"]).toBe(`'self' blob: data: https://api.anthropic.com ${cloud}`);
  expect(csp["object-src"]).toBe("'none'");
  expect(csp["frame-ancestors"]).toBe("'none'");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(headers["permissions-policy"]).toContain("camera=()");
});

test("only the RAW decoder's worker may use eval (LibRaw's bindings are generated with new Function)", async ({ request }) => {
  const scriptSrc = async (url: string, dest = "worker") => {
    const policy = (await request.get(url, { headers: { "sec-fetch-dest": dest } })).headers()["content-security-policy"];
    return policy.split(";").find((part) => part.trim().startsWith("script-src"))?.trim();
  };
  expect(await scriptSrc("/vendor/libraw/worker.js")).toBe("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' 'unsafe-eval'");
  // The answer depends on Sec-Fetch-Dest, so caches must not hand one to the other.
  for (const dest of ["worker", "document"]) {
    const vary = (await request.get("/vendor/libraw/worker.js", { headers: { "sec-fetch-dest": dest } })).headers()["vary"] ?? "";
    expect(vary.toLowerCase(), dest).toContain("sec-fetch-dest");
  }
  expect(await scriptSrc("/vendor/mediapipe/vision_wasm_internal.js")).toBe("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'");
  // Opened as a page (Next.js matches paths without regard to case, so this covers
  // /VENDOR/LIBRAW/WORKER.JS too), the worker's address gets the page's policy.
  for (const page of ["/vendor/libraw/worker.js", "/VENDOR/LIBRAW/WORKER.JS"]) {
    expect(await scriptSrc(page, "document"), page).toBe("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'");
  }
  for (const other of ["/vendor/libraw/libraw.js", "/vendor/libraw/index.js", "/vendor/libraw/nope", "/vendor/libraw/worker.jsx", "/vendor/libraw-evil/x.js"]) {
    expect(await scriptSrc(other), other).toBe("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'");
  }
});
