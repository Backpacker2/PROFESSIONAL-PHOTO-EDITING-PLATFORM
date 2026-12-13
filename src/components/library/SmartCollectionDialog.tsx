"use client";

import { useState } from "react";
import type { Album, SmartField, SmartRule } from "@/modules/catalog";
import { Button, IconButton } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

type Op = SmartRule["op"];

/** Field → value type and the operators that make sense for it. */
const FIELDS: ReadonlyArray<{ id: SmartField; label: string; type: "text" | "number" | "boolean" | "choice"; choices?: string[] }> = [
  { id: "rating", label: "Rating", type: "number" },
  { id: "flag", label: "Flag", type: "choice", choices: ["pick", "reject", "none"] },
  { id: "colorLabel", label: "Color label", type: "choice", choices: ["red", "yellow", "green", "blue", "purple", "none"] },
  { id: "favorite", label: "Favorite", type: "boolean" },
  { id: "edited", label: "Edited", type: "boolean" },
  { id: "kind", label: "File type", type: "choice", choices: ["raw", "jpeg", "png", "tiff", "webp"] },
  { id: "camera", label: "Camera", type: "text" },
  { id: "lens", label: "Lens", type: "text" },
  { id: "iso", label: "ISO", type: "number" },
  { id: "aperture", label: "Aperture (f/)", type: "number" },
  { id: "focalLength", label: "Focal length (mm)", type: "number" },
  { id: "keyword", label: "Keyword", type: "text" },
  { id: "fileName", label: "File name", type: "text" },
  { id: "folder", label: "Folder", type: "text" },
];

const OPS: Record<string, ReadonlyArray<{ id: Op; label: string }>> = {
  text: [
    { id: "contains", label: "contains" },
    { id: "notContains", label: "does not contain" },
    { id: "eq", label: "is" },
    { id: "neq", label: "is not" },
  ],
  number: [
    { id: "gte", label: "≥" },
    { id: "lte", label: "≤" },
    { id: "eq", label: "=" },
    { id: "neq", label: "≠" },
  ],
  boolean: [{ id: "eq", label: "is" }],
  choice: [
    { id: "eq", label: "is" },
    { id: "neq", label: "is not" },
  ],
};

function defaultRule(field: SmartField): SmartRule {
  const def = FIELDS.find((f) => f.id === field)!;
  const op = OPS[def.type][0].id;
  const value = def.type === "number" ? 0 : def.type === "boolean" ? true : def.type === "choice" ? def.choices![0] : "";
  return { field, op, value };
}

/** Rule editor for smart collections (evaluated live against the catalog). */
export function SmartCollectionDialog({
  album,
  onClose,
  onSave,
}: {
  album: Album;
  onClose(): void;
  onSave(rules: SmartRule[], match: "all" | "any", name: string): void | Promise<void>;
}) {
  const [name, setName] = useState(album.name);
  const [match, setMatch] = useState<"all" | "any">(album.match ?? "all");
  const [rules, setRules] = useState<SmartRule[]>(album.rules?.length ? album.rules : [defaultRule("rating")]);
  const update = (i: number, rule: SmartRule) => setRules((rs) => rs.map((r, j) => (j === i ? rule : r)));

  return (
    <Dialog
      title={album.name ? `Smart collection: ${album.name}` : "New smart collection"}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!name.trim()} onClick={() => void onSave(rules, match, name.trim())}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <input className="input" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Collection name" />
        <p className="flex items-center gap-2">
          Match
          <select className="input w-20" aria-label="Match" value={match} onChange={(e) => setMatch(e.target.value as "all" | "any")}>
            <option value="all">all</option>
            <option value="any">any</option>
          </select>
          of these rules:
        </p>
        {rules.map((rule, i) => {
          const def = FIELDS.find((f) => f.id === rule.field)!;
          return (
            <div key={i} className="flex items-center gap-2">
              <select className="input w-36" aria-label={`Rule ${i + 1} field`} value={rule.field} onChange={(e) => update(i, defaultRule(e.target.value as SmartField))}>
                {FIELDS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              <select className="input w-32" aria-label={`Rule ${i + 1} condition`} value={rule.op} onChange={(e) => update(i, { ...rule, op: e.target.value as Op })}>
                {OPS[def.type].map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
              {def.type === "boolean" ? (
                <select className="input" aria-label={`Rule ${i + 1} value`} value={String(rule.value)} onChange={(e) => update(i, { ...rule, value: e.target.value === "true" })}>
                  <option value="true">yes</option>
                  <option value="false">no</option>
                </select>
              ) : def.type === "choice" ? (
                <select className="input" aria-label={`Rule ${i + 1} value`} value={String(rule.value)} onChange={(e) => update(i, { ...rule, value: e.target.value })}>
                  {def.choices!.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="input"
                  aria-label={`Rule ${i + 1} value`}
                  type={def.type === "number" ? "number" : "text"}
                  value={String(rule.value)}
                  onChange={(e) => update(i, { ...rule, value: def.type === "number" ? Number(e.target.value) : e.target.value })}
                />
              )}
              <IconButton icon="minus" label="Remove rule" disabled={rules.length === 1} onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))} />
            </div>
          );
        })}
        <Button icon="plus" onClick={() => setRules((rs) => [...rs, defaultRule("rating")])}>
          Add rule
        </Button>
      </div>
    </Dialog>
  );
}
