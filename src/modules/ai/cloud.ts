import Anthropic from "@anthropic-ai/sdk";

/**
 * Cloud AI (opt-in): suggestions for a photo's title, caption and keywords from Claude, through
 * the Anthropic API with the user's own API key. Nothing is sent unless the user has saved a key
 * on this device, agreed to what is sent, and asked for suggestions for one photo. What is sent:
 * one JPEG of the photo as edited, at most CLOUD_IMAGE_SIZE px on its long side, and the
 * instruction below; no file name, metadata or location. The key and the agreement stay on
 * this device (they are never synced).
 */

/** Key of the device-only settings in the catalog's key/value store (not in SYNCED_SETTING_KEYS). */
export const CLOUD_AI_KEY = "cloudAi";
export const CLOUD_AI_MODEL = "claude-opus-5-5";
export const CLOUD_AI_PROVIDER = "Anthropic (Claude)";
/** Long side of the image sent, in pixels. */
export const CLOUD_IMAGE_SIZE = 1024;
export const MAX_KEYWORDS = 25;
const MAX_TITLE = 100;
const MAX_CAPTION = 500;

export interface CloudAiSettings {
  apiKey: string;
  /** When the user agreed to what is sent (null: not agreed, nothing is sent). */
  consentedAt: number | null;
}

export interface MetadataSuggestion {
  title: string;
  caption: string;
  keywords: string[];
}

/** The answer's shape, enforced by the API (structured outputs). */
export const SUGGESTION_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "A short title for the photo, at most 8 words." },
    caption: { type: "string", description: "One or two plain sentences describing what the photo shows." },
    keywords: {
      type: "array",
      items: { type: "string" },
      description: "5 to 15 search keywords: subjects, setting, colours, mood. Lowercase, singular, one concept each.",
    },
  },
  required: ["title", "caption", "keywords"],
  additionalProperties: false,
} as const;

const INSTRUCTION =
  "Suggest catalog metadata for this photograph: a short title, a factual caption of one or two sentences, " +
  "and search keywords. Describe only what is visible; do not guess names of people or exact places.";

/** Why a request gave no suggestions, in words for the user. */
export class CloudAiError extends Error {}

/** Settings as stored, or null when they are missing or not in the expected shape. */
export function readCloudAiSettings(stored: unknown): CloudAiSettings | null {
  if (!stored || typeof stored !== "object") return null;
  const { apiKey, consentedAt } = stored as Record<string, unknown>;
  if (typeof apiKey !== "string" || !apiKey.trim()) return null;
  return { apiKey: apiKey.trim(), consentedAt: typeof consentedAt === "number" ? consentedAt : null };
}

/** True when suggestions may be requested: a key is saved and the user agreed to what is sent. */
export function cloudAiReady(settings: CloudAiSettings | null): settings is CloudAiSettings & { consentedAt: number } {
  return !!settings && settings.apiKey.length > 0 && settings.consentedAt !== null;
}

const clean = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);

/**
 * Checks and tidies the model's answer: the three fields present with the right types; text
 * trimmed and limited; keywords trimmed, lowercased, without duplicates, at most MAX_KEYWORDS.
 */
export function parseSuggestion(text: string): MetadataSuggestion {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CloudAiError("The answer was not in the expected format.");
  }
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== "object" || typeof v.title !== "string" || typeof v.caption !== "string" || !Array.isArray(v.keywords)) {
    throw new CloudAiError("The answer was not in the expected format.");
  }
  const keywords: string[] = [];
  for (const k of v.keywords) {
    if (typeof k !== "string") continue;
    const word = clean(k, 60).toLowerCase();
    if (word && !keywords.includes(word)) keywords.push(word);
    if (keywords.length === MAX_KEYWORDS) break;
  }
  return { title: clean(v.title, MAX_TITLE), caption: clean(v.caption, MAX_CAPTION), keywords };
}

/** Asks Claude for suggestions for one photo (`jpeg`: base64 JPEG data, at most CLOUD_IMAGE_SIZE px). */
export async function requestSuggestion(jpeg: string, settings: CloudAiSettings, signal?: AbortSignal): Promise<MetadataSuggestion> {
  if (!cloudAiReady(settings)) throw new CloudAiError("Save an API key and agree to what is sent first.");
  // The key is the user's own and stays in their browser; requests go straight to the API.
  // The API itself, whatever the environment says (no proxy or other base URL from it).
  const client = new Anthropic({ apiKey: settings.apiKey, baseURL: "https://api.anthropic.com", dangerouslyAllowBrowser: true });
  let response: Anthropic.Beta.BetaMessage;
  try {
    response = await client.beta.messages.create(
      {
        model: CLOUD_AI_MODEL,
        max_tokens: 16000,
        // A short, simple answer: little reasoning needed.
        output_config: { effort: "low", format: { type: "json_schema", schema: SUGGESTION_SCHEMA } },
        // A request the model declines is answered by the fallback the API chooses.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpeg } },
              { type: "text", text: INSTRUCTION },
            ],
          },
        ],
      },
      { signal },
    );
  } catch (error) {
    throw describeError(error);
  }
  if (response.stop_reason === "refusal") throw new CloudAiError("The model declined to describe this photo.");
  if (response.stop_reason === "max_tokens") throw new CloudAiError("The answer was cut off.");
  const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  return parseSuggestion(text);
}

function describeError(error: unknown): Error {
  if (error instanceof Anthropic.APIUserAbortError) return error;
  if (error instanceof Anthropic.AuthenticationError) return new CloudAiError("The API key was not accepted.");
  if (error instanceof Anthropic.PermissionDeniedError) return new CloudAiError("This API key may not use the model.");
  if (error instanceof Anthropic.RateLimitError) return new CloudAiError("Too many requests for this API key; try again later.");
  if (error instanceof Anthropic.APIConnectionError) return new CloudAiError("The Anthropic API could not be reached.");
  if (error instanceof Anthropic.APIError) return new CloudAiError(`The Anthropic API answered with an error (${error.status ?? "unknown"}).`);
  return error instanceof Error ? error : new Error(String(error));
}

/** The photo as sent: JPEG at most CLOUD_IMAGE_SIZE px on its long side, as base64. */
export async function imageForCloud(preview: Blob): Promise<string> {
  const bitmap = await createImageBitmap(preview);
  const scale = Math.min(1, CLOUD_IMAGE_SIZE / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 })).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
