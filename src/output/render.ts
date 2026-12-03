/**
 * Human views of each endpoint, and the flat rows used for CSV. The API's
 * answers are read defensively: a field that is missing is shown as a dash,
 * and an unknown shape falls back to a generic field list.
 */
import type { Usage } from "../api/client.js";
import type { DateRange, Endpoint } from "../api/endpoints.js";
import type { CliError } from "../api/errors.js";
import { areaChart, gauge, sparkline } from "./charts.js";
import { renderCard, renderTable, type Cell, type Column } from "./table.js";
import { gradient, truncate, visibleWidth, type Ui } from "./ui.js";
import { forecastRows, forecastView, scoreRows, scoreView } from "./views.js";
import { cellFor, Formatted, flatten, formatNumber, humanize, isObject, nestedLists, type Row } from "./values.js";

export interface TickerResult {
  ticker: string;
  ok: boolean;
  data?: unknown;
  meta?: unknown;
  usage?: Usage;
  error?: CliError;
}

export interface ViewOptions {
  limit?: number;
  period?: "annual" | "quarterly" | "all";
  range?: DateRange;
}

// ---- extracting rows ----

function pick(o: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}

/** The rows of a list answer: its one array of objects. */
export function listItems(data: unknown, preferred?: string): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter(isObject);
  if (!isObject(data)) return [];
  if (preferred && Array.isArray(data[preferred])) return (data[preferred] as unknown[]).filter(isObject);
  const arrays = Object.entries(data).filter(([, v]) => Array.isArray(v) && v.some(isObject));
  if (arrays.length >= 1) return (arrays[0]![1] as unknown[]).filter(isObject);
  return [];
}

function historyItems(data: unknown, range?: DateRange): Record<string, unknown>[] {
  const items = listItems(data, "observations");
  if (!range) return items;
  return items.filter((o) => typeof o.date !== "string" || o.date <= range.end);
}

/** Ratios come as a list of {key, label, value}; turn them into one record. */
function ratiosRecord(data: unknown, labels: boolean): Row {
  const row: Row = new Map();
  if (!isObject(data)) return row;
  if (data.currency !== undefined) row.set(labels ? "Currency" : "currency", data.currency);
  const list = Array.isArray(data.ratios) ? data.ratios : [];
  if (list.length === 0) return flatten(data);
  for (const r of list) {
    if (!isObject(r) || typeof r.key !== "string") continue;
    const value = labels && typeof r.value === "number" && typeof r.format === "string" ? new Formatted(r.value, r.format) : r.value;
    row.set(labels && typeof r.label === "string" ? r.label : r.key, value);
  }
  return row;
}

function sentimentRecord(data: unknown): Row {
  if (!isObject(data)) return flatten(data);
  const company = isObject(data.company) ? (isObject(data.company.current) ? data.company.current : data.company) : undefined;
  const market = isObject(data.market) ? (isObject(data.market.current) ? data.market.current : data.market) : undefined;
  if (!company && !market) return flatten(data);
  const row: Row = new Map();
  if (company) flatten(company, "company", row);
  if (market) flatten(market, "market", row);
  return row;
}

function financialRows(data: unknown, period: ViewOptions["period"] = "all"): Row[] {
  if (!isObject(data)) return [];
  const rows: Row[] = [];
  const frequencies = period === "all" ? (["annual", "quarterly"] as const) : ([period] as const);
  for (const frequency of frequencies) {
    const statements = data[frequency];
    if (!Array.isArray(statements)) continue;
    for (const st of statements) {
      if (!isObject(st) || !Array.isArray(st.metrics)) continue;
      for (const m of st.metrics) {
        if (!isObject(m) || !Array.isArray(m.observations)) continue;
        for (const o of m.observations) {
          if (!isObject(o)) continue;
          rows.push(
            new Map<string, unknown>([
              ["frequency", frequency],
              ["statement", st.statement],
              ["metric", m.key],
              ["label", m.label],
              ["period_end", o.period_end],
              ["fiscal_year", o.fiscal_year],
              ["fiscal_period", o.fiscal_period],
              ["value", o.value],
              ["unit", o.unit],
            ]),
          );
        }
      }
    }
  }
  return rows;
}

/** Keeps the latest `limit` period ends of each frequency (annual, quarterly). */
function latestPeriods(rows: Row[], limit?: number): Row[] {
  if (!limit) return rows;
  const keep = new Set<string>();
  for (const f of new Set(rows.map((r) => String(r.get("frequency"))))) {
    const ends = [...new Set(rows.filter((r) => String(r.get("frequency")) === f).map((r) => String(r.get("period_end") ?? "")))].sort().reverse();
    for (const e of ends.slice(0, limit)) keep.add(`${f}|${e}`);
  }
  return rows.filter((r) => keep.has(`${String(r.get("frequency"))}|${String(r.get("period_end") ?? "")}`));
}

/** Flat rows for CSV: one row per ticker for records, many for lists. */
export function csvRows(ep: Endpoint, results: TickerResult[], opts: ViewOptions = {}): Row[] {
  const rows: Row[] = [];
  for (const r of results) {
    if (!r.ok) continue;
    const withTicker = (row: Row) => new Map<string, unknown>([["ticker", r.ticker], ...row]);
    const limit = opts.limit;
    if (ep.id === "ratios") rows.push(withTicker(ratiosRecord(r.data, false)));
    else if (ep.id === "sentiment") rows.push(withTicker(sentimentRecord(r.data)));
    else if (ep.id === "score") rows.push(...scoreRows(r.data).map(withTicker));
    else if (ep.id === "forecast") rows.push(...forecastRows(r.data, limit).map(withTicker));
    else if (ep.id === "financials") rows.push(...latestPeriods(financialRows(r.data, opts.period), limit).map(withTicker));
    else if (ep.id === "history") {
      const items = historyItems(r.data, opts.range);
      rows.push(...(limit ? items.slice(-limit) : items).map((o) => withTicker(flatten(o))));
    } else if (ep.shape === "list") {
      const items = listItems(r.data, ep.id === "news" ? "items" : undefined);
      const kept = limit ? items.slice(0, limit) : items;
      rows.push(...(items.length ? kept.map((o) => withTicker(flatten(o))) : [withTicker(flatten(r.data))]));
    } else rows.push(withTicker(flatten(r.data)));
  }
  return rows;
}

// ---- human views ----

function heading(ui: Ui, ticker: string, what: string, extra = ""): string {
  return `${gradient(ui, "◆")} ${ui.c.bold(ticker)} ${ui.c.dim("·")} ${what}${extra ? ui.c.dim("  " + extra) : ""}`;
}

/** A headline for quotes: price, change and percent, when the answer has them. */
function quoteHeadline(ui: Ui, ticker: string, data: unknown): string | undefined {
  if (!isObject(data)) return undefined;
  const price = pick(data, ["price", "last", "last_price", "close", "regular_market_price"]);
  if (typeof price !== "number") return undefined;
  const currency = typeof data.currency === "string" ? data.currency : "";
  const change = pick(data, ["change", "price_change", "change_abs"]);
  const pct = pick(data, ["change_percent", "change_pct", "percent_change", "changes_percentage"]);
  let move = "";
  if (typeof change === "number" || typeof pct === "number") {
    const sign = (typeof change === "number" ? change : (pct as number)) >= 0;
    const arrow = sign ? "▲" : "▼";
    const parts = [
      typeof change === "number" ? formatNumber(Math.abs(change)) : "",
      typeof pct === "number" ? `(${Math.abs(pct).toFixed(2)}%)` : "",
    ].filter(Boolean);
    move = (sign ? ui.c.green : ui.c.red)(`${arrow} ${parts.join(" ")}`);
  }
  return `${gradient(ui, "◆")} ${ui.c.bold(ticker)}  ${ui.c.bold(formatNumber(price))} ${ui.c.dim(currency)}  ${move}`.trimEnd();
}

/** The fields shown for a record; the ticker is already in the heading. */
function recordFor(ep: Endpoint, data: unknown): Row {
  const row = ep.id === "ratios" ? ratiosRecord(data, true) : ep.id === "sentiment" ? sentimentRecord(data) : flatten(data);
  row.delete("ticker");
  return row;
}

function entriesOf(ui: Ui, row: Row, labels: boolean): [string, Cell][] {
  return [...row].map(([k, v]) => [labels ? humanize(k) : k, cellFor(ui, k, v)]);
}

function subTables(ui: Ui, ep: Endpoint, data: unknown, limit: number): string[] {
  if (ep.id === "ratios" || ep.id === "sentiment") return [];
  const out: string[] = [];
  for (const [path, items] of nestedLists(data)) {
    out.push("");
    out.push(listTable(ui, items, limit, ui.c.bold(humanize(path))));
  }
  return out;
}

/** A table of list rows; columns that do not fit are left out, with a note. */
export function listTable(ui: Ui, items: Record<string, unknown>[], limit: number, title?: string): string {
  const rows = items.map((o) => flatten(o));
  const keys: string[] = [];
  for (const r of rows) for (const k of r.keys()) if (!keys.includes(k)) keys.push(k);
  const shown = rows.slice(0, limit);
  // Keep columns while they fit at a readable width.
  const budget = ui.width - 1;
  const cols: string[] = [];
  let used = 0;
  for (const k of keys) {
    const natural = Math.max(visibleWidth(k), ...shown.map((r) => cellFor(ui, k, r.get(k)).text.length));
    const w = Math.min(natural, 28) + 3;
    if (used + w > budget && cols.length > 0) break;
    cols.push(k);
    used += w;
  }
  const numeric = (k: string) => shown.some((r) => typeof r.get(k) === "number") && shown.every((r) => r.get(k) == null || typeof r.get(k) === "number");
  const columns: Column[] = cols.map((k) => ({ header: k, min: Math.min(10, visibleWidth(k)), ...(numeric(k) ? { align: "right" as const } : {}) }));
  const table = renderTable(ui, {
    title,
    columns,
    rows: shown.map((r) => cols.map((k) => cellFor(ui, k, r.get(k)))),
  });
  const notes: string[] = [];
  if (rows.length > shown.length) notes.push(`${rows.length - shown.length} more rows`);
  if (keys.length > cols.length) notes.push(`${keys.length - cols.length} more columns`);
  return notes.length ? `${table}\n ${ui.c.dim(`… ${notes.join(", ")} · use --limit, --json or -o csv for everything`)}` : table;
}

function errorLine(ui: Ui, r: TickerResult): string {
  return `${ui.c.red("✖")} ${ui.c.bold(r.ticker)} ${ui.c.dim("·")} ${r.error?.message ?? "Failed."}${r.error?.opts.hint ? ui.c.dim(`  ${r.error.opts.hint}`) : ""}`;
}

function recordView(ui: Ui, ep: Endpoint, results: TickerResult[], opts: ViewOptions): string[] {
  const ok = results.filter((r) => r.ok);
  const out: string[] = [];
  if (ok.length === 1) {
    const r = ok[0]!;
    const headline = ep.id === "quote" ? quoteHeadline(ui, r.ticker, r.data) : undefined;
    out.push(headline ?? heading(ui, r.ticker, ep.summary.toLowerCase()));
    if (ep.id === "sentiment") out.push(...sentimentGauges(ui, r.data));
    out.push(renderCard(ui, undefined, entriesOf(ui, recordFor(ep, r.data), ep.id !== "ratios")));
    out.push(...subTables(ui, ep, r.data, opts.limit ?? 10));
  } else if (ok.length > 1) {
    // Fields down the side, tickers across, six tickers per table.
    for (let i = 0; i < ok.length; i += 6) {
      const group = ok.slice(i, i + 6);
      const records = group.map((r) => recordFor(ep, r.data));
      const keys: string[] = [];
      for (const rec of records) for (const k of rec.keys()) if (!keys.includes(k)) keys.push(k);
      if (i === 0) out.push(heading(ui, group.length === ok.length ? ok.map((r) => r.ticker).join(" ") : `${ok.length} tickers`, ep.summary.toLowerCase()));
      out.push(
        renderTable(ui, {
          columns: [{ header: "Field", min: 12 }, ...group.map((r) => ({ header: r.ticker, align: "right" as const, min: 8 }))],
          rows: keys.map((k) => [
            { text: ep.id === "ratios" ? k : humanize(k), style: ui.c.dim },
            ...records.map((rec) => {
              const cell = cellFor(ui, k, rec.get(k));
              return { ...cell, align: "right" as const };
            }),
          ]),
        }),
      );
    }
  }
  return out;
}

function sentimentGauges(ui: Ui, data: unknown): string[] {
  const rec = sentimentRecord(data);
  const lines: string[] = [];
  for (const who of ["company", "market"]) {
    const score = rec.get(`${who}.score`);
    if (typeof score !== "number") continue;
    const label = rec.get(`${who}.label`);
    const lo = score < -1 || score > 1 ? 0 : -1;
    const hi = score < -1 || score > 1 ? 100 : 1;
    lines.push(`  ${ui.c.dim(who.padEnd(8))}${gauge(ui, score, lo, hi)} ${ui.c.bold(formatNumber(score))}${typeof label === "string" ? ui.c.dim(`  ${label}`) : ""}`);
  }
  return lines;
}

function historyView(ui: Ui, r: TickerResult, opts: ViewOptions): string[] {
  const items = historyItems(r.data, opts.range);
  const currency = isObject(r.data) && typeof r.data.currency === "string" ? r.data.currency : "";
  const span = opts.range ? `${opts.range.start} → ${opts.range.end}` : "";
  const out = [heading(ui, r.ticker, "price history", `${span}  ${items.length} days`)];
  if (items.length === 0) return [...out, ui.c.dim("  No prices in this range.")];
  const closes = items.map((o) => pick(o, ["adjusted_close", "close", "price"])).map(Number);
  const chart = areaChart(ui, closes, { height: 8, width: Math.min(ui.width, 100) - 2 });
  out.push(...chart.map((l) => "  " + l));
  const first = closes.find(Number.isFinite);
  const last = [...closes].reverse().find(Number.isFinite);
  if (first !== undefined && last !== undefined) {
    const change = last - first;
    const pct = first ? (change / first) * 100 : 0;
    const paint = change >= 0 ? ui.c.green : ui.c.red;
    const hi = Math.max(...closes.filter(Number.isFinite));
    const lo = Math.min(...closes.filter(Number.isFinite));
    out.push(
      "  " +
        [
          `${ui.c.dim("last")} ${ui.c.bold(formatNumber(last))} ${ui.c.dim(currency)}`,
          `${ui.c.dim("change")} ${paint(`${change >= 0 ? "▲" : "▼"} ${formatNumber(Math.abs(change))} (${Math.abs(pct).toFixed(2)}%)`)}`,
          `${ui.c.dim("high")} ${formatNumber(hi)}`,
          `${ui.c.dim("low")} ${formatNumber(lo)}`,
        ].join(ui.c.dim("   ")),
    );
  }
  const limit = opts.limit ?? 10;
  out.push("");
  out.push(listTable(ui, items.slice(-limit).reverse(), limit, ui.c.dim(`Latest ${Math.min(limit, items.length)} days`)));
  return out;
}

function newsView(ui: Ui, r: TickerResult, opts: ViewOptions): string[] {
  const items = listItems(r.data, "items");
  const out = [heading(ui, r.ticker, "news", `${items.length} stories`)];
  if (items.length === 0) return [...out, ui.c.dim("  No news right now.")];
  const width = ui.width - 4;
  for (const item of items.slice(0, opts.limit ?? 10)) {
    const title = String(pick(item, ["title", "headline"]) ?? "(untitled)");
    const source = pick(item, ["source", "publisher", "site"]);
    const when = pick(item, ["published_at", "date", "time", "datetime"]);
    const url = pick(item, ["url", "link"]);
    const summary = pick(item, ["summary", "description", "snippet"]);
    const sentiment = pick(item, ["sentiment", "sentiment_label"]);
    const tone =
      typeof sentiment === "string"
        ? /pos|bull/i.test(sentiment)
          ? ui.c.green(` ${sentiment}`)
          : /neg|bear/i.test(sentiment)
            ? ui.c.red(` ${sentiment}`)
            : ui.c.yellow(` ${sentiment}`)
        : "";
    out.push("");
    out.push(`  ${ui.c.cyan("●")} ${ui.c.bold(truncate(title, width))}`);
    const metaLine = [source, when ? cellFor(ui, "date", when).text : undefined].filter(Boolean).join(" · ");
    if (metaLine || tone) out.push(`    ${ui.c.dim(metaLine)}${tone}`);
    if (typeof summary === "string" && summary) out.push(`    ${truncate(summary.replace(/\s+/g, " "), width * 2 - 4)}`);
    if (typeof url === "string") out.push(`    ${ui.c.dim(ui.c.underline(truncate(url, width)))}`);
  }
  if (items.length > (opts.limit ?? 10)) out.push("", ui.c.dim(`  … ${items.length - (opts.limit ?? 10)} more · use --limit or --json`));
  return out;
}

function financialsView(ui: Ui, r: TickerResult, opts: ViewOptions): string[] {
  const period = opts.period === "all" || !opts.period ? "annual" : opts.period;
  const rows = financialRows(r.data, period);
  const out = [heading(ui, r.ticker, `financials`, period)];
  if (rows.length === 0) {
    const other = period === "annual" ? "quarterly" : "annual";
    const hasOther = financialRows(r.data, other).length > 0;
    return [
      ...out,
      "",
      `  ${ui.c.yellow("!")} No ${period} statements for ${r.ticker}.`,
      ...(hasOther ? [`  ${ui.c.dim(`Try --period ${other}.`)}`] : []),
    ];
  }
  const statements = [...new Set(rows.map((x) => String(x.get("statement") ?? "")))];
  const periods = opts.limit ?? 4;
  for (const st of statements) {
    const stRows = rows.filter((x) => String(x.get("statement") ?? "") === st);
    const ends = [...new Set(stRows.map((x) => String(x.get("period_end") ?? "")))].sort().reverse().slice(0, periods);
    const metrics = [...new Set(stRows.map((x) => String(x.get("metric") ?? "")))];
    const label = (m: string) => String(stRows.find((x) => x.get("metric") === m)?.get("label") ?? m);
    // Period end, not fiscal year: the API can report several periods under one fiscal year.
    const headerFor = (end: string) => end || "—";
    out.push("");
    out.push(
      renderTable(ui, {
        title: ui.c.bold(humanize(st || "statement")),
        columns: [{ header: "Metric", min: 14 }, ...ends.map((e) => ({ header: headerFor(e), align: "right" as const, min: 8 }))],
        rows: metrics.map((m) => [
          { text: label(m), style: ui.c.dim },
          ...ends.map((e) => {
            const v = stRows.find((x) => x.get("metric") === m && x.get("period_end") === e)?.get("value");
            return { ...cellFor(ui, "value", v), align: "right" as const };
          }),
        ]),
      }),
    );
  }
  return out;
}

const SERIES_KEYS = ["score", "value", "close", "price", "forecast", "predicted_price", "predicted", "yhat", "mean"];

function genericListView(ui: Ui, ep: Endpoint, r: TickerResult, opts: ViewOptions): string[] {
  const items = listItems(r.data);
  const span = opts.range ? `${opts.range.start} → ${opts.range.end}` : "";
  const out = [heading(ui, r.ticker, ep.summary.toLowerCase(), span)];
  if (items.length === 0) {
    out.push(renderCard(ui, undefined, entriesOf(ui, flatten(r.data), true)));
    return out;
  }
  // Context fields that sit beside the list, such as currency or model.
  const context = [...flatten(r.data)].filter(([k]) => !k.includes(".") && k !== "ticker");
  if (context.length > 0 && context.length <= 8) {
    out.push("  " + context.map(([k, v]) => `${ui.c.dim(k)} ${cellFor(ui, k, v).text}`).join(ui.c.dim("   ")));
  }
  const key = SERIES_KEYS.find((k) => items.some((o) => typeof o[k] === "number"));
  if (key) {
    const series = items.map((o) => Number(o[key]));
    if (items.length >= 8) out.push(...areaChart(ui, series, { height: 6, width: Math.min(ui.width, 100) - 2 }).map((l) => "  " + l));
    else out.push(`  ${ui.c.dim(key)} ${ui.c.cyan(sparkline(series))}`);
  }
  out.push(listTable(ui, items, opts.limit ?? 25));
  return out;
}

export function renderHuman(ui: Ui, ep: Endpoint, results: TickerResult[], opts: ViewOptions = {}): string[] {
  const out: string[] = [];
  if (ep.shape === "record") out.push(...recordView(ui, ep, results, opts));
  else {
    for (const r of results.filter((x) => x.ok)) {
      if (out.length) out.push("");
      if (ep.id === "history") out.push(...historyView(ui, r, opts));
      else if (ep.id === "score") out.push(...scoreView(ui, r.ticker, r.data));
      else if (ep.id === "forecast") out.push(...forecastView(ui, r.ticker, r.data, opts.limit));
      else if (ep.id === "news") out.push(...newsView(ui, r, opts));
      else if (ep.id === "financials") out.push(...financialsView(ui, r, opts));
      else out.push(...genericListView(ui, ep, r, opts));
    }
  }
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    if (out.length) out.push("");
    out.push(...failed.map((r) => errorLine(ui, r)));
  }
  return out;
}

/** One dim line with the units this run charged and what is left. */
export function usageLine(ui: Ui, usage: { units_charged: number; quota_remaining?: number; quota_reset?: string }): string {
  const parts = [`${usage.units_charged} unit${usage.units_charged === 1 ? "" : "s"} charged`];
  if (usage.quota_remaining !== undefined) parts.push(`${usage.quota_remaining.toLocaleString("en-US")} left this month`);
  if (usage.quota_reset) parts.push(`resets ${usage.quota_reset.slice(0, 10)}`);
  return ui.c.dim(`◇ ${parts.join(" · ")}`);
}
