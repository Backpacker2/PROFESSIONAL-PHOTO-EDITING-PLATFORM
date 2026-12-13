"use client";

import { useState } from "react";
import { dateRuleDay, dateRuleValue, formatShutter, parseShutter, type Album, type SmartField, type SmartRule } from "@/modules/catalog";
import { Button, IconButton } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

type Op = SmartRule["op"];

/** Field → value type and the operators that make sense for it. */
type FieldType = "text" | "number" | "boolean" | "choice" | "date" | "shutter";

const FIELDS: ReadonlyArray<{ id: SmartField; label: string; type: FieldType; choices?: string[] }> = [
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
  { id: "shutter", label: "Shutter speed", type: "shutter" },
  { id: "focalLength", label: "Focal length (mm)", type: "number" },
  { id: "captureDate", label: "Capture date", type: "date" },
  { id: "keyword", label: "Keyword", type: "text" },
  { id: "fileName", label: "File name", type: "text" },
  { id: "folder", label: "Folder", type: "text" },
];

const OPS: Record<FieldType, ReadonlyArray<{ id: Op; label: string }>> = {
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
  // Both include the day itself (see dateRuleValue).
  date: [
    { id: "gte", label: "is on or after" },
    { id: "lte", label: "is on or before" },
  ],
  // Shutter speeds are exposure times: a faster speed is a shorter time.
  shutter: [
    { id: "lte", label: "is this fast or faster" },
    { id: "gte", label: "is this slow or slower" },
  ],
  choice: [
    { id: "eq", label: "is" },
    { id: "neq", label: "is not" },
  ],
};

function defaultRule(field: SmartField): SmartRule {
  const def = FIELDS.find((f) => f.id === field)!;
  const op = OPS[def.type][0].id;
  const value =
    def.type === "number"
      ? 0
      : def.type === "boolean"
        ? true
        : def.type === "choice"
          ? def.choices![0]
          : def.type === "date"
            ? dateRuleValue(new Date().toISOString().slice(0, 10), "gte")!
            : def.type === "shutter"
              ? 1 / 250
              : "";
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
              <select
                className="input w-32"
                aria-label={`Rule ${i + 1} condition`}
                value={rule.op}
                onChange={(e) => {
                  const op = e.target.value as Op;
                  // A date's value depends on the condition: the start or the end of the day.
                  const value = def.type === "date" ? dateRuleValue(dateRuleDay(rule.value as number), op as "gte" | "lte")! : rule.value;
                  update(i, { ...rule, op, value });
                }}
              >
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
              ) : def.type === "date" ? (
                <input
                  className="input"
                  type="date"
                  aria-label={`Rule ${i + 1} value`}
                  value={dateRuleDay(rule.value as number)}
                  onChange={(e) => {
                    const value = dateRuleValue(e.target.value, rule.op as "gte" | "lte");
                    if (value !== undefined) update(i, { ...rule, value });
                  }}
                />
              ) : def.type === "shutter" ? (
                <ShutterInput label={`Rule ${i + 1} value`} seconds={rule.value as number} onChange={(value) => update(i, { ...rule, value })} />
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

/** An exposure time typed as photographers write it ("1/250", "2\""); only valid times are kept. */
function ShutterInput({ label, seconds, onChange }: { label: string; seconds: number; onChange(seconds: number): void }) {
  const [text, setText] = useState(formatShutter(seconds));
  // When the value changes from outside (rows are keyed by position, so removing a rule hands
  // this input the next rule's value), show that value instead of the text typed for the old one.
  const [shown, setShown] = useState(seconds);
  if (seconds !== shown) {
    setShown(seconds);
    if (parseShutter(text) !== seconds) setText(formatShutter(seconds));
  }
  const valid = parseShutter(text) !== undefined;
  return (
    <input
      className="input"
      aria-label={label}
      aria-invalid={!valid}
      title='For example 1/250 or 2"'
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const parsed = parseShutter(e.target.value);
        if (parsed !== undefined) onChange(parsed);
      }}
    />
  );
}
