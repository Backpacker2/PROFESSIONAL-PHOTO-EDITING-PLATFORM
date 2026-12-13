/**
 * Browsers report a Content Security Policy violation inside a worker only as an event in that
 * worker: nothing appears in the console, so a blocked request or script would go unnoticed.
 * Every worker of the app calls this at start so that a violation is logged like one in the page
 * (the end-to-end tests fail on such messages, see tests/e2e/fixtures.ts).
 */
export function reportCspViolations(scope: EventTarget = self): void {
  scope.addEventListener("securitypolicyviolation", (event) => {
    const { effectiveDirective, blockedURI } = event as SecurityPolicyViolationEvent;
    console.error(`Content Security Policy violation in a worker: ${effectiveDirective} blocked ${blockedURI || "inline code"}`);
  });
}
