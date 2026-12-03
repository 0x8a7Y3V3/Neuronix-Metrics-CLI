/**
 * The API v1 endpoints the CLI offers, one command each, with their unit
 * prices. Stocks only: ETFs and pension funds are not in the API.
 */
import { CliError } from "./errors.js";

export type Shape = "record" | "list";

export interface RangeRule {
  /** The API refuses the request without start and end. */
  required: boolean;
  /** Default range as day offsets from today, such as [-365, 0]. */
  defaultDays: [number, number];
  /** The API leaves out the end day, so the CLI sends one day more and trims. */
  endExclusive?: boolean;
  /** What the dates mean, for help text. */
  meaning: string;
}

export interface ParamRule {
  /** Query parameter and flag name, such as "horizon". */
  name: string;
  description: string;
  /** Whole number from min to max. */
  int?: { min: number; max: number };
  /** One of these values. */
  choices?: readonly string[];
}

export const RESEARCH_CATEGORIES = [
  "product",
  "customer",
  "customer_group",
  "supplier",
  "competitor",
  "distributor_partner",
  "geography",
  "dependency",
] as const;

export interface Endpoint {
  /** Command name, such as "quote". */
  id: string;
  summary: string;
  /** Path under the API base path. {ticker} is replaced and URL-encoded. */
  path: string;
  /** Send the ticker as ?ticker= instead of in the path. */
  tickerInQuery?: boolean;
  /** API units one successful request costs. */
  units: number;
  /** "record": one object per ticker. "list": many rows per ticker. */
  shape: Shape;
  range?: RangeRule;
  /** Optional query parameters, offered as --<name> flags. */
  params?: ParamRule[];
  aliases?: string[];
  /** Where the command is listed in --help. */
  group: "Market data" | "Fundamentals" | "Forecasts and scores";
}

const LAST_YEAR: RangeRule = { required: false, defaultDays: [-365, 0], meaning: "the days to return" };

export const ENDPOINTS: readonly Endpoint[] = [
  { id: "quote", group: "Market data", summary: "Latest price quote", path: "/market/quote/", tickerInQuery: true, units: 1, shape: "record", aliases: ["q"] },
  {
    id: "history",
    group: "Market data",
    summary: "Daily price history, charted",
    path: "/market/history/",
    tickerInQuery: true,
    units: 2,
    shape: "list",
    range: { ...LAST_YEAR, endExclusive: true },
    aliases: ["prices"],
  },
  { id: "company", group: "Market data", summary: "Company overview", path: "/companies/{ticker}/", units: 1, shape: "record", aliases: ["co"] },
  { id: "news", group: "Market data", summary: "Latest company news", path: "/companies/{ticker}/news/", units: 2, shape: "list" },
  { id: "sentiment", group: "Market data", summary: "Company and market sentiment", path: "/companies/{ticker}/sentiment/", units: 2, shape: "record" },
  { id: "ratios", group: "Fundamentals", summary: "Financial ratios", path: "/companies/{ticker}/ratios/", units: 2, shape: "record" },
  { id: "financials", group: "Fundamentals", summary: "Reported financial statements", path: "/companies/{ticker}/financials/", units: 3, shape: "list", aliases: ["fin"] },
  { id: "valuation", group: "Fundamentals", summary: "Valuation", path: "/companies/{ticker}/valuation/", units: 3, shape: "record", aliases: ["val"] },
  { id: "valuation-v2", group: "Fundamentals", summary: "Valuation, model v2", path: "/companies/{ticker}/valuation-v2/", units: 6, shape: "record", aliases: ["val2"] },
  { id: "research", group: "Fundamentals", summary: "Research summary", path: "/companies/{ticker}/research/", units: 4, shape: "record",
    params: [{ name: "category", description: "Only one kind of research item", choices: RESEARCH_CATEGORIES }] },
  {
    id: "fundamental-forecast",
    group: "Forecasts and scores",
    summary: "Fundamentals forecast",
    path: "/companies/{ticker}/fundamental-forecast/",
    units: 5,
    params: [{ name: "horizon", description: "Years ahead, 1 to 10 (API default: 5)", int: { min: 1, max: 10 } }],
    shape: "record",
    aliases: ["ff"],
  },
  {
    id: "forecast",
    group: "Forecasts and scores",
    summary: "Price forecast from recent price history",
    path: "/companies/{ticker}/forecast/",
    units: 6,
    shape: "list",
    range: { required: true, defaultDays: [-365, 0], meaning: "the price history the model learns from" },
    params: [{ name: "horizon", description: "Days ahead, 1 to 365", int: { min: 1, max: 365 } }],
  },
  {
    id: "score",
    group: "Forecasts and scores",
    summary: "Neuronix score with its sections",
    path: "/companies/{ticker}/score/",
    units: 8,
    shape: "list",
    range: { ...LAST_YEAR, required: true, meaning: "the period the score covers" },
  },
];

export function findEndpoint(id: string): Endpoint | undefined {
  const key = id.trim().toLowerCase();
  return ENDPOINTS.find((e) => e.id === key || e.aliases?.includes(key));
}

// ---- tickers ----

const TICKER = /^[A-Z0-9][A-Z0-9.\-^=]{0,14}$/;
export const MAX_TICKERS = 100;

/** Splits, upper-cases, checks and de-duplicates tickers typed on the command line. */
export function parseTickers(input: string[]): string[] {
  const parts = input
    .flatMap((s) => s.split(/[\s,;]+/))
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (parts.length === 0) throw new CliError("usage", "Give at least one ticker, such as AAPL.", { code: "TICKER_MISSING" });
  const bad = parts.filter((p) => !TICKER.test(p));
  if (bad.length > 0) {
    throw new CliError("usage", `Not a valid ticker: ${bad.slice(0, 5).join(", ")}`, {
      code: "TICKER_INVALID",
      hint: "Tickers are letters, digits and . - ^ = only, such as AAPL or BRK.B.",
    });
  }
  const unique = [...new Set(parts)];
  if (unique.length > MAX_TICKERS) {
    throw new CliError("usage", `At most ${MAX_TICKERS} tickers per command.`, { code: "TOO_MANY_TICKERS" });
  }
  return unique;
}

// ---- dates ----

export interface DateRange {
  /** First day, YYYY-MM-DD. */
  start: string;
  /** Last day to include, YYYY-MM-DD. */
  end: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Reads a date flag: YYYY-MM-DD, "today", or an offset such as -30d, +2w,
 * -6m or -1y from today.
 */
export function parseDay(value: string, today: Date, flag: string): string {
  const v = value.trim().toLowerCase();
  const base = today.toISOString().slice(0, 10);
  if (v === "today") return base;
  const rel = /^([+-]?\d+)([dwmy])$/.exec(v);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2];
    if (unit === "d") return addDays(base, n);
    if (unit === "w") return addDays(base, n * 7);
    const d = new Date(Date.parse(base));
    if (unit === "m") d.setUTCMonth(d.getUTCMonth() + n);
    else d.setUTCFullYear(d.getUTCFullYear() + n);
    return d.toISOString().slice(0, 10);
  }
  if (ISO_DAY.test(v) && !Number.isNaN(Date.parse(v)) && new Date(Date.parse(v)).toISOString().startsWith(v)) return v;
  throw new CliError("usage", `${flag} must be a date like 2026-01-31, "today", or an offset like -30d, -6m, -1y.`, {
    code: "DATE_INVALID",
  });
}

export function resolveRange(rule: RangeRule, today: Date, start?: string, end?: string): DateRange {
  const base = today.toISOString().slice(0, 10);
  const range = {
    start: start ? parseDay(start, today, "--start") : addDays(base, rule.defaultDays[0]),
    end: end ? parseDay(end, today, "--end") : addDays(base, rule.defaultDays[1]),
  };
  if (range.start > range.end) {
    throw new CliError("usage", `--start (${range.start}) is after --end (${range.end}).`, { code: "DATE_RANGE_INVALID" });
  }
  return range;
}

/** The request path and query for one ticker. */
/** Checks optional parameter values typed on the command line. */
export function checkParams(endpoint: Endpoint, values: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of endpoint.params ?? []) {
    const raw = values[p.name];
    if (raw === undefined || raw === null || raw === "") continue;
    const v = String(raw).trim();
    if (p.int) {
      const n = Number(v);
      if (!Number.isInteger(n) || n < p.int.min || n > p.int.max) {
        throw new CliError("usage", `--${p.name} must be a whole number from ${p.int.min} to ${p.int.max}.`, { code: "FLAG_INVALID" });
      }
    }
    if (p.choices && !p.choices.includes(v.toLowerCase())) {
      throw new CliError("usage", `--${p.name} must be one of: ${p.choices.join(", ")}.`, { code: "FLAG_INVALID" });
    }
    out[p.name] = p.choices ? v.toLowerCase() : v;
  }
  return out;
}

export function requestPath(endpoint: Endpoint, ticker: string, range?: DateRange, params: Record<string, string> = {}): string {
  const path = endpoint.path.replace("{ticker}", encodeURIComponent(ticker));
  const q = new URLSearchParams();
  if (endpoint.tickerInQuery) q.set("ticker", ticker);
  if (endpoint.range && range) {
    q.set("start", range.start);
    q.set("end", endpoint.range.endExclusive ? addDays(range.end, 1) : range.end);
  }
  for (const [k, v] of Object.entries(params)) q.set(k, v);
  const query = q.toString();
  return query ? `${path}?${query}` : path;
}

/** The cheap call used to test a key: a company overview, 1 unit. */
export const CONNECTION_CHECK_PATH = "/companies/AAPL/";
