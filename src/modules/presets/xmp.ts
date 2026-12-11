import { XMLParser } from "fast-xml-parser";
import type { LightroomPresetData, LrSettings, LrValue } from "./types";
import { toBool } from "./values";

/**
 * Reader for Lightroom / Camera Raw XMP presets (and any XMP packet with crs: settings,
 * such as the packet embedded in a DNG file).
 *
 * Lightroom writes settings in two equivalent RDF forms which both must be handled:
 *   <rdf:Description crs:Exposure2012="+0.50" .../>          (attribute form)
 *   <crs:Exposure2012>+0.50</crs:Exposure2012>              (element form)
 * Curves are rdf:Seq lists, names are rdf:Alt language alternatives, and nested
 * structures (Look, masks) are rdf:Description resources or rdf:parseType="Resource".
 * Namespace prefixes are resolved from xmlns declarations, so a file using a prefix
 * other than "crs" still works.
 */

export const CRS_NS = "http://ns.adobe.com/camera-raw-settings/1.0/";
const RDF_NS = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";

type XmlNode = Record<string, unknown>;
type NsMap = Record<string, string>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  // Every element can repeat in RDF; normalising to arrays keeps the walker simple.
  isArray: (_name, _path, _isLeaf, isAttribute) => !isAttribute,
});

/** Splits "prefix:local" into its parts. */
function splitName(qname: string): [string, string] {
  const i = qname.indexOf(":");
  return i < 0 ? ["", qname] : [qname.slice(0, i), qname.slice(i + 1)];
}

/** Returns a new namespace map extended with the xmlns declarations of `node`. */
function extendNs(ns: NsMap, node: XmlNode): NsMap {
  let out = ns;
  for (const key of Object.keys(node)) {
    if (key.startsWith("@_xmlns:")) {
      if (out === ns) out = { ...ns };
      out[key.slice("@_xmlns:".length)] = String(node[key]);
    }
  }
  return out;
}

function nsOf(qname: string, ns: NsMap): { uri: string | undefined; local: string } {
  const [prefix, local] = splitName(qname);
  return { uri: ns[prefix], local };
}

function asNode(value: unknown): XmlNode | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as XmlNode) : null;
}

function textOf(node: XmlNode): string {
  const text = node["#text"];
  return text === undefined ? "" : String(text);
}

/** Collects crs: attributes and child elements of a node into an LrSettings record. */
function readCrsMembers(node: XmlNode, ns: NsMap, into: LrSettings): void {
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith("@_")) {
      const { uri, local } = nsOf(key.slice(2), ns);
      if (uri === CRS_NS) into[local] = String(value);
      continue;
    }
    if (key === "#text") continue;
    const { uri, local } = nsOf(key, ns);
    if (uri !== CRS_NS) continue;
    const elements = Array.isArray(value) ? value : [value];
    for (const element of elements) {
      into[local] = readValue(element, ns);
    }
  }
}

/** Converts a crs: element (or rdf:li) into an LrValue. */
function readValue(raw: unknown, parentNs: NsMap): LrValue {
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") return String(raw);
  const node = asNode(raw);
  if (!node) return "";
  const ns = extendNs(parentNs, node);

  // Containers: rdf:Seq / rdf:Bag → arrays, rdf:Alt → default-language string.
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith("@_") || key === "#text") continue;
    const { uri, local } = nsOf(key, ns);
    if (uri !== RDF_NS) continue;
    const container = asNode(Array.isArray(value) ? value[0] : value);
    if (!container) continue;
    const containerNs = extendNs(ns, container);
    const items = liItems(container, containerNs);
    if (local === "Seq" || local === "Bag") {
      return items.map((li) => readValue(li, containerNs));
    }
    if (local === "Alt") {
      const preferred =
        items.find((li) => asNode(li)?.["@_xml:lang"] === "x-default") ?? items[0];
      return preferred === undefined ? "" : (readValue(preferred, containerNs) as LrValue);
    }
    if (local === "Description") {
      const record: LrSettings = Object.create(null);
      readCrsMembers(container, containerNs, record);
      return record;
    }
  }

  // Resource with crs: attributes/children (rdf:parseType="Resource" or li with attributes).
  const record: LrSettings = Object.create(null);
  readCrsMembers(node, ns, record);
  if (Object.keys(record).length > 0) return record;
  return textOf(node);
}

function liItems(container: XmlNode, ns: NsMap): unknown[] {
  for (const [key, value] of Object.entries(container)) {
    const { uri, local } = nsOf(key, ns);
    if (uri === RDF_NS && local === "li") return Array.isArray(value) ? value : [value];
  }
  return [];
}

/** Finds every rdf:Description in the document, together with its namespace scope. */
function findDescriptions(node: unknown, ns: NsMap, out: Array<{ node: XmlNode; ns: NsMap }>): void {
  if (Array.isArray(node)) {
    for (const child of node) findDescriptions(child, ns, out);
    return;
  }
  const obj = asNode(node);
  if (!obj) return;
  const scope = extendNs(ns, obj);
  for (const [key, value] of Object.entries(obj)) {
    if (key.startsWith("@_") || key === "#text") continue;
    const { uri, local } = nsOf(key, scope);
    if (uri === RDF_NS && local === "Description") {
      const list = Array.isArray(value) ? value : [value];
      for (const description of list) {
        const descNode = asNode(description);
        if (descNode) out.push({ node: descNode, ns: extendNs(scope, descNode) });
      }
    } else if (uri === CRS_NS) {
      // crs elements may contain nested Descriptions (Look, masks); those belong to the parent.
      continue;
    } else {
      findDescriptions(value, scope, out);
    }
  }
}

/** Extracts all top-level crs: settings from an XMP document. */
export function readXmpSettings(xml: string): LrSettings {
  let doc: unknown;
  try {
    doc = parser.parse(xml);
  } catch (error) {
    throw new Error(`Not a valid XMP document: ${(error as Error).message}`);
  }
  const descriptions: Array<{ node: XmlNode; ns: NsMap }> = [];
  findDescriptions(doc, {}, descriptions);
  const settings: LrSettings = Object.create(null);
  for (const { node, ns } of descriptions) readCrsMembers(node, ns, settings);
  return settings;
}

/**
 * Parses a Lightroom XMP preset file. All crs: values are kept, including descriptive ones
 * (Name, Group, UUID…), so nothing from the file is lost; the converter labels those as metadata.
 * @param fileName used as preset name when the XMP has no crs:Name.
 */
export function parseXmpPreset(xml: string, fileName = "Untitled"): LightroomPresetData {
  const settings = readXmpSettings(xml);
  if (Object.keys(settings).length === 0) {
    throw new Error("The XMP file contains no Camera Raw / Lightroom settings.");
  }
  const name = typeof settings.Name === "string" && settings.Name ? settings.Name : stripExtension(fileName);
  const group = typeof settings.Group === "string" && settings.Group ? settings.Group : undefined;
  const uuid = typeof settings.UUID === "string" ? settings.UUID : undefined;
  const supportsAmount = toBool(settings.SupportsAmount) ?? false;
  return { name, group, uuid, supportsAmount, settings };
}

export function stripExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}
