/** Turning API values into table cells and CSV fields. */
import type { Cell } from "./table.js";
import type { Ui } from "./ui.js";

export type Row = Map<string, unknown>;

/**
 * A number with the API's format hint:
 * - ratio: a multiple, shown as 1.02x
 * - percent_ratio: a fraction, shown ×100 as 48.79% (can pass 100%)
 * - percent: already a percent, shown as 0.31%
 * - currency, number: shown as a number
 * CSV and JSON keep the raw number.
 */
export class Formatted {
  constructor(
    readonly value: number,
    readonly format: string,
  ) {}

  toString(): string {
    return String(this.value);
  }

  toJSON(): number {
    return this.value;
  }

  display(key = ""): string {
    const v = this.value;
    switch (this.format.toLowerCase()) {
      case "ratio":
        return `${fmt2.format(v)}x`;
      case "percent_ratio":
        return `${fmt2.format(v * 100)}%`;
      case "percent":
        return `${fmt2.format(v)}%`;
      default:
        return formatNumber(v, key);
    }
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const isObjectArray = (v: unknown): v is Record<string, unknown>[] =>
  Array.isArray(v) && v.length > 0 && v.every(isObject);

/**
 * Flattens nested objects into dotted names. Lists of objects are left out
 * (they are shown as their own tables); lists of plain values are kept.
 */
export function flatten(value: unknown, prefix = "", out: Row = new Map()): Row {
  if (isObject(value)) {
    // {value, format} pairs keep their format so tables can show 48.79% or 1.02x.
    const formatted = typeof value.format === "string" && typeof value.value === "number";
    for (const [k, v] of Object.entries(value)) {
      if (isObjectArray(v)) continue;
      const key = prefix ? `${prefix}.${k}` : k;
      if (formatted && k === "value") out.set(key, new Formatted(v as number, value.format as string));
      else flatten(v, key, out);
    }
    return out;
  }
  out.set(prefix || "value", value);
  return out;
}

/** Arrays of objects inside a record, by dotted path. */
export function nestedLists(value: unknown, prefix = ""): [string, Record<string, unknown>[]][] {
  if (!isObject(value)) return [];
  const out: [string, Record<string, unknown>[]][] = [];
  for (const [k, v] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (isObjectArray(v)) out.push([path, v]);
    else if (isObject(v)) out.push(...nestedLists(v, path));
  }
  return out;
}

/** "price_to_book" → "Price to book". */
export function humanize(key: string): string {
  const last = key.split(".").map((p) => p.replace(/_/g, " "));
  const s = last.join(" › ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const SIGNED = /(change|return|growth|delta|upside|surprise|gain|pnl)/i;
/** "Return on equity" is a level, not a move. */
const NOT_SIGNED = /(^|[\s_.])on([\s_]|$)/i;
const COMPACT = /(market_?cap|revenue|volume|shares|income|assets|liabilities|equity|cash|debt|ebitda|enterprise|float|sales|value)$/i;

const fmt2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt4 = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function formatNumber(n: number, key = ""): string {
  if (!Number.isFinite(n)) return String(n);
  const abs = Math.abs(n);
  if (abs >= 1e6 && COMPACT.test(key)) return compact.format(n);
  if (Number.isInteger(n) && abs >= 1000 && /year|^fy|count|id$/i.test(key)) return String(n);
  if (abs >= 1e6 || Number.isInteger(n)) return whole.format(n);
  if (abs >= 1) return fmt2.format(n);
  if (n === 0) return "0";
  return fmt4.format(n);
}

export function cellFor(ui: Ui, key: string, value: unknown): Cell {
  const { c } = ui;
  if (value === null || value === undefined || value === "") return { text: "—", style: c.dim };
  if (value instanceof Formatted) {
    const text = value.display(key);
    const signed = SIGNED.test(key) && !NOT_SIGNED.test(key) && value.value !== 0;
    if (!signed) return { text, align: "right" };
    return value.value > 0 ? { text: `▲ ${text}`, style: c.green, align: "right" } : { text: `▼ ${text.replace(/^-/, "")}`, style: c.red, align: "right" };
  }
  if (typeof value === "number") {
    const text = formatNumber(value, key);
    if (SIGNED.test(key) && !NOT_SIGNED.test(key) && value !== 0) {
      return value > 0
        ? { text: `▲ ${text}`, style: c.green, align: "right" }
        : { text: `▼ ${text.replace(/^-/, "")}`, style: c.red, align: "right" };
    }
    return { text, align: "right" };
  }
  if (typeof value === "boolean") return value ? { text: "✓ yes", style: c.green } : { text: "✗ no", style: c.red };
  if (Array.isArray(value)) {
    const text = value.map((v) => (isObject(v) ? JSON.stringify(v) : String(v))).join(", ");
    return { text: text || "—", style: text ? undefined : c.dim };
  }
  if (isObject(value)) return { text: JSON.stringify(value), style: c.dim };
  const s = String(value).replace(/\s+/g, " ").trim();
  if (/^https?:\/\//.test(s)) return { text: s, style: (t) => c.underline(c.blue(t)) };
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    const zone = /Z$|\+00:?00$/.test(s) ? " UTC" : "";
    return { text: s.slice(0, 16).replace("T", " ") + zone };
  }
  return { text: s };
}

export function csvField(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = value instanceof Formatted ? String(value.value) : Array.isArray(value) || isObject(value) ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: Row[]): string {
  const headers: string[] = [];
  for (const r of rows) for (const k of r.keys()) if (!headers.includes(k)) headers.push(k);
  const lines = [headers.map(csvField).join(",")];
  for (const r of rows) lines.push(headers.map((h) => csvField(r.get(h))).join(","));
  return lines.join("\n");
}
