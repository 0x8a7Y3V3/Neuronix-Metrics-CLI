/**
 * Reading a holdings file (CSV or JSON) into positions. Holdings analysis is
 * not in the Neuronix API yet; this is the part that can be built and tested
 * now, so the upload only needs its request once the API has one.
 */
import { CliError } from "./api/errors.js";

export interface Position {
  ticker: string;
  shares: number;
  /** Average cost per share, when the file has one. */
  cost_basis?: number;
  currency?: string;
}

export interface Holdings {
  positions: Position[];
  /** Rows that were merged into an earlier row with the same ticker. */
  merged: number;
  warnings: string[];
}

const TICKER = /^[A-Z0-9][A-Z0-9.\-^=]{0,14}$/;
export const MAX_ROWS = 2_000;
export const MAX_BYTES = 2 * 1024 * 1024;

const ALIASES: Record<keyof Position, string[]> = {
  ticker: ["ticker", "symbol", "code"],
  shares: ["shares", "quantity", "qty", "units", "position"],
  cost_basis: ["cost_basis", "avg_cost", "average_cost", "cost", "cost_per_share", "avg_price", "purchase_price"],
  currency: ["currency", "ccy"],
};

function norm(h: string): string {
  return h.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** Splits CSV text into rows, with quoted fields and doubled quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const delimiter = detectDelimiter(text);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

function detectDelimiter(text: string): string {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map((d) => [d, first.split(d).length] as const);
  return counts.sort((a, b) => b[1] - a[1])[0]![0];
}

function toNumber(raw: unknown): number | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw !== "string") return undefined;
  let s = raw.trim().replace(/[$€£¥\s]/g, "");
  // "150,25" is a decimal comma; "1,200" and "1,200.50" use commas for thousands.
  if (/^-?\d+,\d{1,2}$/.test(s) || /^-?\d{1,3}(\.\d{3})+,\d+$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  if (s === "") return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

function fromRecords(records: Record<string, unknown>[], source: string): Holdings {
  if (records.length === 0) throw new CliError("usage", `${source} has no holdings.`, { code: "HOLDINGS_EMPTY" });
  if (records.length > MAX_ROWS) {
    throw new CliError("usage", `${source} has ${records.length} rows; the limit is ${MAX_ROWS}.`, { code: "HOLDINGS_TOO_LARGE" });
  }
  const keys = Object.keys(records[0]!).map((k) => [k, norm(k)] as const);
  const column = (field: keyof Position) => keys.find(([, n]) => ALIASES[field].includes(n))?.[0];
  const tickerCol = column("ticker");
  const sharesCol = column("shares");
  if (!tickerCol || !sharesCol) {
    throw new CliError("usage", `${source} needs a ticker column and a shares column.`, {
      code: "HOLDINGS_COLUMNS",
      hint: "Run `neuronix holdings template` for an example file.",
    });
  }
  const costCol = column("cost_basis");
  const ccyCol = column("currency");

  const byTicker = new Map<string, Position>();
  const warnings: string[] = [];
  let merged = 0;
  records.forEach((rec, i) => {
    const line = i + 2;
    const ticker = String(rec[tickerCol] ?? "").trim().toUpperCase();
    if (!ticker) return void warnings.push(`Row ${line}: no ticker; skipped.`);
    if (!TICKER.test(ticker)) return void warnings.push(`Row ${line}: "${ticker.slice(0, 16)}" is not a valid ticker; skipped.`);
    const shares = toNumber(rec[sharesCol]);
    if (shares === undefined) return void warnings.push(`Row ${line}: ${ticker} has no share count; skipped.`);
    if (shares < 0) warnings.push(`Row ${line}: ${ticker} has a negative share count (a short position).`);
    const cost = costCol ? toNumber(rec[costCol]) : undefined;
    const currency = ccyCol && typeof rec[ccyCol] === "string" && rec[ccyCol] ? String(rec[ccyCol]).trim().toUpperCase() : undefined;

    const existing = byTicker.get(ticker);
    if (!existing) {
      byTicker.set(ticker, { ticker, shares, ...(cost !== undefined ? { cost_basis: cost } : {}), ...(currency ? { currency } : {}) });
      return;
    }
    merged++;
    const total = existing.shares + shares;
    if (existing.cost_basis !== undefined && cost !== undefined && total !== 0) {
      existing.cost_basis = (existing.cost_basis * existing.shares + cost * shares) / total;
    } else if (cost !== undefined || existing.cost_basis !== undefined) {
      delete existing.cost_basis;
      warnings.push(`${ticker}: some rows have no cost, so its average cost is left out.`);
    }
    existing.shares = total;
  });

  const positions = [...byTicker.values()];
  if (positions.length === 0) throw new CliError("usage", `${source} has no usable rows.`, { code: "HOLDINGS_EMPTY" });
  return { positions, merged, warnings };
}

export function parseHoldings(text: string, source: string, kind?: "csv" | "json"): Holdings {
  if (Buffer.byteLength(text) > MAX_BYTES) {
    throw new CliError("usage", `${source} is larger than ${MAX_BYTES / 1024 / 1024} MB.`, { code: "HOLDINGS_TOO_LARGE" });
  }
  const trimmed = text.replace(/^﻿/, "").trim();
  const isJson = kind === "json" || (kind === undefined && /^[[{]/.test(trimmed));
  if (isJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new CliError("usage", `${source} is not valid JSON.`, { code: "HOLDINGS_INVALID" });
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { holdings?: unknown }).holdings)
        ? (parsed as { holdings: unknown[] }).holdings
        : undefined;
    if (!list) throw new CliError("usage", `${source} must be a list of holdings, or {"holdings": [...]}.`, { code: "HOLDINGS_INVALID" });
    const records = list.filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r));
    // Use the union of keys so a column missing from the first object is still found.
    const allKeys = [...new Set(records.flatMap((r) => Object.keys(r)))];
    return fromRecords(records.map((r) => Object.fromEntries(allKeys.map((k) => [k, r[k]]))), source);
  }
  const rows = parseCsv(trimmed);
  const [header, ...body] = rows;
  if (!header) throw new CliError("usage", `${source} is empty.`, { code: "HOLDINGS_EMPTY" });
  const records = body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
  return fromRecords(records, source);
}

export const TEMPLATE_CSV = `ticker,shares,cost_basis,currency
AAPL,25,182.40,USD
MSFT,10,401.15,USD
NVDA,40,96.80,USD
`;
