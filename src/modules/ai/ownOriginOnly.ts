/**
 * MediaPipe Tasks' web runtime reports usage metrics to Google (a POST to
 * odml.pa.googleapis.com every minute, see the NOTICE of @mediapipe/tasks-vision), with no option
 * to turn that off. This app's AI runs on the device and contacts no third party, so the workers
 * that run MediaPipe let `fetch` reach their own origin only. (The Content Security Policy forbids
 * the request too; this keeps the promise also where the policy is not sent, e.g. `next dev`
 * behind another server.)
 */

/** Wraps `scope.fetch` so that requests to another origin fail without going out (logged once per host). */
export function ownOriginOnly(scope: { fetch: typeof fetch; location: { href: string } }): void {
  const fetchOwn = scope.fetch.bind(scope);
  const origin = new URL(scope.location.href).origin;
  const refused = new Set<string>();
  scope.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const target = new URL(url, scope.location.href); // a malformed URL rejects, as fetch does
    // blob: and data: URLs hold data already in this worker; anything else must be this origin.
    if (target.protocol !== "blob:" && target.protocol !== "data:" && target.origin !== origin) {
      if (!refused.has(target.host)) {
        refused.add(target.host);
        console.warn(`Refused a request to ${target.host}: the on-device AI contacts no other server.`);
      }
      throw new TypeError(`This worker does not contact other servers (${target.host}).`);
    }
    return fetchOwn(input, init);
  };
}
