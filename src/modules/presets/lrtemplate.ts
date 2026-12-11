import type { LightroomPresetData, LrSettings, LrValue } from "./types";
import { toBool } from "./values";
import { stripExtension } from "./xmp";

/**
 * Reader for legacy Lightroom `.lrtemplate` presets (Lightroom Classic 7.2 and older).
 *
 * The file is a Lua table literal, for example:
 *   s = {
 *     id = "6A1B…", internalName = "Warm", title = "Warm", type = "Develop",
 *     value = { settings = { Exposure2012 = 0.35, ToneCurvePV2012 = { 0, 0, 255, 255 } }, uuid = "…" },
 *     version = 0,
 *   }
 * This module implements a small, strict tokenizer + parser for that literal subset
 * (strings, numbers, booleans, nil, nested tables, `key =` and `["key"] =` fields).
 * Nothing is evaluated: it is data parsing only.
 */

type Token =
  | { kind: "ident"; value: string }
  | { kind: "string"; value: string }
  | { kind: "number"; value: number }
  | { kind: "punct"; value: "{" | "}" | "=" | "," | ";" | "[" | "]" };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // Comments: -- line, --[[ block ]]
    if (ch === "-" && src[i + 1] === "-") {
      if (src.startsWith("--[[", i)) {
        const end = src.indexOf("]]", i + 4);
        i = end < 0 ? src.length : end + 2;
      } else {
        const end = src.indexOf("\n", i);
        i = end < 0 ? src.length : end + 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const [value, next] = readQuoted(src, i);
      tokens.push({ kind: "string", value });
      i = next;
      continue;
    }
    if (ch === "[" && (src[i + 1] === "[" || src[i + 1] === "=")) {
      const [value, next] = readLongString(src, i);
      tokens.push({ kind: "string", value });
      i = next;
      continue;
    }
    if ("{}=,;[]".includes(ch)) {
      tokens.push({ kind: "punct", value: ch as "{" });
      i++;
      continue;
    }
    const num = /^-?(?:0x[0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(src.slice(i, i + 64));
    if (num && (ch === "-" || ch === "." || /\d/.test(ch))) {
      tokens.push({ kind: "number", value: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const ident = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i, i + 256));
    if (ident) {
      tokens.push({ kind: "ident", value: ident[0] });
      i += ident[0].length;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" at offset ${i}`);
  }
  return tokens;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", '"': '"', "'": "'", "\n": "\n" };

function readQuoted(src: string, start: number): [string, number] {
  const quote = src[start];
  let out = "";
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === quote) return [out, i + 1];
    if (ch === "\\") {
      const next = src[i + 1];
      if (/\d/.test(next)) {
        const digits = /^\d{1,3}/.exec(src.slice(i + 1))![0];
        out += String.fromCharCode(Number(digits));
        i += 1 + digits.length;
        continue;
      }
      out += ESCAPES[next] ?? next;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  throw new Error("Unterminated string in LRTemplate");
}

function readLongString(src: string, start: number): [string, number] {
  const open = /^\[(=*)\[/.exec(src.slice(start));
  if (!open) throw new Error(`Invalid long string at offset ${start}`);
  const close = `]${open[1]}]`;
  const bodyStart = start + open[0].length;
  const end = src.indexOf(close, bodyStart);
  if (end < 0) throw new Error("Unterminated long string in LRTemplate");
  let body = src.slice(bodyStart, end);
  if (body.startsWith("\n")) body = body.slice(1);
  return [body, end + close.length];
}

class LuaTableParser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  parseDocument(): LrValue {
    // Accept `s = {...}`, `return {...}` or a bare table.
    const first = this.tokens[0];
    if (first?.kind === "ident" && first.value === "return") this.pos = 1;
    else if (first?.kind === "ident" && this.isPunct(this.tokens[1], "=")) this.pos = 2;
    const value = this.parseValue();
    return value ?? {};
  }

  private isPunct(token: Token | undefined, value: string): boolean {
    return token?.kind === "punct" && token.value === value;
  }

  private expect(value: string): void {
    const token = this.tokens[this.pos];
    if (!this.isPunct(token, value)) {
      throw new Error(`Expected "${value}" in LRTemplate at token ${this.pos}`);
    }
    this.pos++;
  }

  /** Returns undefined for `nil`. */
  private parseValue(): LrValue | undefined {
    const token = this.tokens[this.pos++];
    if (!token) throw new Error("Unexpected end of LRTemplate");
    switch (token.kind) {
      case "string":
        return token.value;
      case "number":
        return token.value;
      case "ident":
        if (token.value === "true") return true;
        if (token.value === "false") return false;
        if (token.value === "nil") return undefined;
        // Localised strings: ZSTR "$$$/Key=Default text" or LOC "$$$/Key=Default text".
        if ((token.value === "ZSTR" || token.value === "LOC") && this.tokens[this.pos]?.kind === "string") {
          return localisedDefault(String(this.tokens[this.pos++].value));
        }
        throw new Error(`Unexpected identifier "${token.value}" in LRTemplate`);
      case "punct":
        if (token.value === "{") return this.parseTableBody();
        throw new Error(`Unexpected "${token.value}" in LRTemplate`);
    }
  }

  /** Parses fields until the closing brace. Pure lists become arrays, otherwise records. */
  private parseTableBody(): LrValue {
    // Null prototype: keys such as "__proto__" or "constructor" become ordinary own keys.
    const record: Record<string, LrValue> = Object.create(null);
    const list: LrValue[] = [];
    let hasKeys = false;
    while (!this.isPunct(this.tokens[this.pos], "}")) {
      const token = this.tokens[this.pos];
      if (!token) throw new Error("Unterminated table in LRTemplate");
      let key: string | undefined;
      if (token.kind === "ident" && this.isPunct(this.tokens[this.pos + 1], "=")) {
        key = token.value;
        this.pos += 2;
      } else if (this.isPunct(token, "[")) {
        this.pos++;
        const keyToken = this.tokens[this.pos++];
        if (!keyToken || (keyToken.kind !== "string" && keyToken.kind !== "number")) {
          throw new Error("Invalid table key in LRTemplate");
        }
        key = String(keyToken.value);
        this.expect("]");
        this.expect("=");
      }
      const value = this.parseValue();
      if (key !== undefined) {
        hasKeys = true;
        if (value !== undefined) record[key] = value;
      } else if (value !== undefined) {
        list.push(value);
      }
      if (this.isPunct(this.tokens[this.pos], ",") || this.isPunct(this.tokens[this.pos], ";")) this.pos++;
    }
    this.pos++; // closing brace
    if (!hasKeys) return list;
    list.forEach((v, i) => (record[String(i + 1)] = v));
    return record;
  }
}

/** Parses any Lua table literal into an LrValue. Exported for tests. */
export function parseLuaTable(src: string): LrValue {
  return new LuaTableParser(tokenize(src)).parseDocument();
}

/** "$$$/AgDevelop/Name=Warm Film" → "Warm Film". Plain strings are returned unchanged. */
export function localisedDefault(text: string): string {
  if (!text.startsWith("$$$/")) return text;
  const eq = text.indexOf("=");
  return eq >= 0 ? text.slice(eq + 1) : text.slice(text.lastIndexOf("/") + 1);
}

function asRecord(value: LrValue | undefined): Record<string, LrValue> | undefined {
  return value !== undefined && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

/** Parses an `.lrtemplate` develop preset. */
export function parseLrTemplate(src: string, fileName = "Untitled"): LightroomPresetData {
  const root = asRecord(parseLuaTable(src));
  if (!root) throw new Error("The LRTemplate file does not contain a preset table.");
  const type = typeof root.type === "string" ? root.type : "Develop";
  if (type !== "Develop") {
    throw new Error(`This LRTemplate is a "${type}" preset; only Develop presets contain edit settings.`);
  }
  const value = asRecord(root.value);
  const settings = asRecord(value?.settings);
  if (!settings || Object.keys(settings).length === 0) {
    throw new Error("The LRTemplate preset contains no develop settings.");
  }
  const title = typeof root.title === "string" && root.title ? root.title : undefined;
  // Localised titles look like "$$$/AgPreset/xyz=Visible Name".
  const name = title ? title.replace(/^\$\$\$\/[^=]*=/, "") : stripExtension(fileName);
  const uuid = typeof value?.uuid === "string" ? value.uuid : typeof root.id === "string" ? root.id : undefined;
  return {
    name,
    uuid,
    supportsAmount: toBool(settings.SupportsAmount) ?? false,
    settings: settings as LrSettings,
  };
}
