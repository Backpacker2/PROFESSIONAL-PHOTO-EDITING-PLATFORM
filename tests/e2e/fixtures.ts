import { test as base, expect, type BrowserContext } from "@playwright/test";

/**
 * Playwright's `test` with a check that runs in every test: the browser reported no Content
 * Security Policy violation (next.config.ts sets the policy), so every end-to-end test also
 * shows that the policy allows what the app does. The test's own context is watched on its own;
 * a test that opens more contexts passes each one to guardCsp().
 */

let violations: string[] | null = null;

/** Adds the CSP violations that pages of `context` report to the running test's check. */
export function guardCsp(context: BrowserContext): void {
  const found = violations;
  if (found === null) throw new Error("guardCsp() runs only inside a test");
  const note = (text: string) => {
    if (/Content Security Policy/i.test(text)) found.push(text);
  };
  context.on("console", (message) => note(message.text()));
  context.on("weberror", (error) => note(error.error().message));
}

export const test = base.extend<{ cspGuard: void }>({
  cspGuard: [
    async ({ context }, use) => {
      violations = [];
      guardCsp(context);
      await use();
      const found = violations;
      violations = null;
      expect(found, "Content Security Policy violations").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
