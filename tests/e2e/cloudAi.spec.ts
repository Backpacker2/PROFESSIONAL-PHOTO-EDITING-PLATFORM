import type { Route } from "@playwright/test";
import { expect, test } from "./fixtures";
import { importFiles, JPEG_A, openApp } from "./helpers";

/**
 * Cloud AI suggestions with the Anthropic API mocked at the network: nothing is sent without a
 * key and consent, the request carries the user's key and one small JPEG (no file name), and only
 * the suggestions the user keeps are written to the photo.
 */
const API = "https://api.anthropic.com/v1/messages";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "POST, OPTIONS",
};

/** Width and height from a JPEG's start-of-frame marker. */
function jpegSize(bytes: Buffer): { width: number; height: number } {
  let i = 2;
  while (i < bytes.length) {
    const marker = bytes[i + 1];
    const length = bytes.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
    i += 2 + length;
  }
  throw new Error("no JPEG frame");
}

function answer(route: Route, status: number, body: unknown) {
  return route.fulfill({ status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(body) });
}

test("cloud AI suggests a title, caption and keywords only with a key and consent", async ({ page }) => {
  const requests: { headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const suggestionReply = (suggestion: unknown) => (route: Route) =>
    answer(route, 200, {
      id: "msg_e2e",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 10 },
      content: [{ type: "text", text: JSON.stringify(suggestion) }],
    });
  let reply = suggestionReply({ title: "Soft  gradient", caption: "A smooth colour gradient.", keywords: ["Gradient", "abstract", "smooth tones"] });
  await page.context().route(API, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    requests.push({ headers: route.request().headers(), body: route.request().postDataJSON() });
    return reply(route);
  });

  await openApp(page);
  await importFiles(page, [JPEG_A]);
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  // A keyword the photo already has, in another letter case than the suggestion's.
  await page.getByTestId("info-panel").getByPlaceholder("Comma separated").fill("Gradient");
  await page.getByTestId("info-panel").getByPlaceholder("Comma separated").press("Enter");
  await page.getByRole("button", { name: /Suggest title, caption and keywords/ }).click();
  const dialog = page.getByRole("dialog");
  const suggest = dialog.getByTestId("request-suggestion");

  // No key: cloud AI is off.
  await expect(dialog).toContainText("Cloud AI is off");
  await expect(suggest).toBeDisabled();
  await dialog.getByLabel("API key").fill("sk-ant-e2e-key");
  await dialog.getByRole("button", { name: "Save key on this device" }).click();

  // A key alone is not enough: the user first agrees to what is sent.
  await expect(dialog.getByTestId("cloud-consent")).toContainText("No file name, metadata or location is sent");
  await expect(suggest).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Turn on cloud AI" })).toBeDisabled();
  await dialog.getByLabel("I agree to send photos this way").check();
  await dialog.getByRole("button", { name: "Turn on cloud AI" }).click();
  expect(requests).toHaveLength(0);

  await suggest.click();
  const suggestion = dialog.getByTestId("cloud-suggestion");
  await expect(suggestion).toContainText("Soft gradient");
  expect(requests).toHaveLength(1);
  const [{ headers, body }] = requests;
  expect(headers.authorization).toBe("Bearer sk-ant-e2e-key");
  expect(body.model).toBe("claude-opus-5-5");
  const content = (body.messages as { content: { type: string; source?: { media_type: string; data: string } }[] }[])[0].content;
  const image = content.find((c) => c.type === "image")!.source!;
  expect(image.media_type).toBe("image/jpeg");
  const size = jpegSize(Buffer.from(image.data, "base64"));
  expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(1024);
  expect(Math.min(size.width, size.height)).toBeGreaterThan(0);
  expect(JSON.stringify(body)).not.toContain("gradient-a");

  // The keyword the photo already has (in another letter case) is not offered again.
  // Keep the title and "abstract"; drop the caption and "smooth tones".
  await expect(suggestion.getByRole("checkbox", { name: "gradient" })).not.toBeChecked();
  await expect(suggestion.getByRole("checkbox", { name: "gradient" })).toBeDisabled();
  await expect(suggestion).toContainText("gradient(already on photo)");
  await expect(suggestion.getByLabel("Keep title")).toBeChecked();
  await suggestion.getByLabel("Keep caption").uncheck();
  await suggestion.getByRole("checkbox", { name: "smooth tones" }).uncheck();
  await dialog.getByTestId("apply-suggestion").click();
  await expect(dialog).toHaveCount(0);
  const info = page.getByTestId("info-panel");
  await info.getByRole("button", { name: "Metadata" }).click();
  await expect(info.getByTestId("photo-title")).toHaveText("Soft gradient");
  await expect(info.getByTestId("photo-caption")).toHaveCount(0);
  const keywords = info.getByPlaceholder("Comma separated");
  await expect(keywords).toHaveValue("Gradient, abstract");
  // The keyword field shows the new keywords, so saving it does not undo them.
  await keywords.focus();
  await keywords.blur();
  await page.getByTestId("search").fill("abstract");
  await expect(page.getByTestId("photo-count")).toHaveText("1 photo");
  await page.getByTestId("search").fill("smooth tones");
  await expect(page.getByTestId("photo-count")).toHaveText("0 photos");
  await page.getByTestId("search").fill("");

  // The key and consent stay on this device; a rejected key is reported, and can be forgotten.
  await page.reload();
  await expect(page.getByText("Opening catalog…")).toHaveCount(0, { timeout: 60_000 });
  await page.getByTestId("photo-grid").locator("[data-photo-id]").first().click();
  await page.getByRole("button", { name: /Suggest title, caption and keywords/ }).click();

  // A title the photo already has is shown and is replaced only if the user ticks it.
  reply = suggestionReply({ title: "Another title", caption: "", keywords: [] });
  await dialog.getByTestId("request-suggestion").click();
  await expect(suggestion).toContainText("Replaces: Soft gradient");
  await expect(suggestion.getByLabel("Keep title")).not.toBeChecked();
  await dialog.getByTestId("apply-suggestion").click();
  await expect(info.getByTestId("photo-title")).toHaveText("Soft gradient");
  await page.getByRole("button", { name: /Suggest title, caption and keywords/ }).click();

  reply = (route) => answer(route, 401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
  await dialog.getByTestId("request-suggestion").click();
  await expect(dialog.getByRole("alert")).toHaveText("The API key was not accepted.");
  expect(requests).toHaveLength(3);
  await dialog.getByRole("button", { name: "Forget key" }).click();
  await expect(dialog).toContainText("Cloud AI is off");
  await expect(dialog.getByTestId("request-suggestion")).toBeDisabled();
});
