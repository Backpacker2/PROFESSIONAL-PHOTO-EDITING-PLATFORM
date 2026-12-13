import { expect, it, vi } from "vitest";
import { reportCspViolations } from "./reportCspViolations";

it("logs a worker's CSP violations as errors that name the directive and what was blocked", () => {
  const scope = new EventTarget();
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  reportCspViolations(scope);
  const violation = (blockedURI: string) =>
    Object.assign(new Event("securitypolicyviolation"), { effectiveDirective: "connect-src", blockedURI });
  scope.dispatchEvent(violation("https://odml.pa.googleapis.com/v1/log"));
  scope.dispatchEvent(violation(""));
  expect(error.mock.calls).toEqual([
    ["Content Security Policy violation in a worker: connect-src blocked https://odml.pa.googleapis.com/v1/log"],
    ["Content Security Policy violation in a worker: connect-src blocked inline code"],
  ]);
  error.mockRestore();
});
