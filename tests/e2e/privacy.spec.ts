import { expect, test } from "./fixtures";
import fs from "node:fs";
import path from "node:path";
import { FIXTURES, importFiles, openApp } from "./helpers";

/**
 * The on-device AI contacts no other server. MediaPipe's web runtime tries to upload usage
 * metrics to Google about a minute after a model starts (see src/modules/ai/ownOriginOnly.ts);
 * the AI workers refuse that request before it goes out. Slow by nature: it waits for that minute.
 */
const PORTRAIT = path.join(FIXTURES, "ai/portrait.jpg");
const MODELS = path.resolve(__dirname, "../../public/models");
const available = fs.existsSync(PORTRAIT) && fs.existsSync(path.join(MODELS, "efficientdet_lite0.tflite"));

test("the on-device AI sends nothing to other servers (MediaPipe's metrics upload is refused)", async ({ page, context }) => {
  test.skip(!available, "AI test photo or models missing (npm run fixtures, npm run models)");
  test.setTimeout(180_000);
  const outside: string[] = [];
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && !["localhost", "127.0.0.1"].includes(url.hostname)) outside.push(request.url());
  });
  const refused: string[] = [];
  context.on("console", (message) => {
    if (message.text().startsWith("Refused a request to")) refused.push(message.text());
  });

  await openApp(page);
  await importFiles(page, [PORTRAIT]);
  await expect(page.getByTestId("labelling-status")).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(() => refused, { timeout: 120_000, intervals: [2_000] }).toContain(
    "Refused a request to odml.pa.googleapis.com: the on-device AI contacts no other server.",
  );
  expect(outside).toEqual([]);
});
