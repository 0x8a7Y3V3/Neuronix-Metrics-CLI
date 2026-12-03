/**
 * A made-up Neuronix API v1 for tests and demos. Every number here is
 * invented; it answers in the documented envelope with the usage headers.
 */
import type { FetchLike } from "../../src/api/client.js";

export const TEST_KEY = "nmx_0123456789ab_testsecretvalue";
export const BASE = "https://api.example.com/api/v1";

const KNOWN: Record<string, { name: string; price: number }> = {
  AAPL: { name: "Example Apple Co.", price: 231.5 },
  MSFT: { name: "Example Software Corp.", price: 412.2 },
  NVDA: { name: "Example Chips Inc.", price: 141.9 },
  NEWCO: { name: "Example Newly Listed Inc.", price: 18.4 },
};

function rand(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

function walk(ticker: string, start: string, endExclusive: string) {
  const r = rand(ticker.charCodeAt(0) * 31 + ticker.length);
  let p = KNOWN[ticker]!.price * 0.8;
  const out = [];
  for (let d = Date.parse(start); d < Date.parse(endExclusive); d += 86_400_000) {
    const day = new Date(d);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    p = p * (1 + (r() - 0.47) * 0.03);
    const close = Math.round(p * 100) / 100;
    out.push({ date: day.toISOString().slice(0, 10), open: close * 0.99, high: close * 1.01, low: close * 0.98, close, adjusted_close: close, volume: Math.round(5e7 + r() * 3e7) });
  }
  return out;
}

function datasets(ticker: string, kind: string, q: URLSearchParams): unknown {
  const k = KNOWN[ticker]!;
  switch (kind) {
    case "quote":
      return {
        ticker,
        price: k.price,
        currency: "USD",
        observed_at: "2026-12-03T15:59:00Z",
        retrieved_at: "2026-12-03T16:00:05Z",
        exchange_timezone: "America/New_York",
        trading_session: "regular",
        source: "made-up feed",
      };
    case "company":
      return { ticker, name: k.name, exchange: "EXAMPLE", sector: "Technology", industry: "Made-up devices", country: "US", currency: "USD", website: "https://www.example.com", employees: 150000 };
    case "history":
      return { ticker, currency: "USD", stale: false, observations: walk(ticker, q.get("start")!, q.get("end")!) };
    case "ratios":
      return {
        ticker,
        currency: "USD",
        ratios: [
          { key: "pe_ratio", label: "P/E", value: 31.2, format: "ratio" },
          { key: "price_to_book", label: "Price to book", value: 48.1, format: "ratio" },
          { key: "gross_margin", label: "Gross margin", value: 0.4879, format: "percent_ratio" },
          { key: "return_on_equity", label: "Return on equity", value: 1.57, format: "percent_ratio" },
          { key: "dividend_yield", label: "Dividend yield", value: 0.31, format: "percent" },
          { key: "debt_to_equity", label: "Debt to equity", value: 1.87, format: "ratio" },
        ],
      };
    case "news":
      return {
        ticker,
        items: [
          { title: `${k.name} unveils a made-up product`, source: "Example Wire", published_at: "2026-12-03T13:00:00Z", url: "https://news.example.com/a", sentiment: "positive" },
          { title: "Analysts debate an invented forecast", source: "Sample Daily", published_at: "2026-12-02T09:30:00Z", url: "https://news.example.com/b", sentiment: "neutral" },
          { title: "Supply chain story that never happened", source: "Fake Times", published_at: "2026-12-01T18:45:00Z", url: "https://news.example.com/c", sentiment: "negative" },
        ],
      };
    case "sentiment":
      return { ticker, company: { current: { score: 0.42, label: "bullish", articles: 18 }, history: [{ date: "2026-12-01", score: 0.3 }] }, market: { current: { score: -0.08, label: "neutral" } } };
    case "financials":
      if (ticker === "NEWCO") {
        const q = ["2026-06-30", "2026-09-30"].map((end, i) => ({ period_end: end, fiscal_year: 2026, fiscal_period: `Q${i + 2}`, value: 4e6 + i * 1e6, unit: "USD" }));
        return { ticker, annual: [], quarterly: [{ statement: "income", metrics: [{ key: "revenue", label: "Revenue", observations: q }] }] };
      }
      return {
        ticker,
        annual: [
          {
            statement: "income",
            metrics: [
              { key: "revenue", label: "Revenue", observations: [2023, 2024, 2025].map((y, i) => ({ period_end: `${y}-09-30`, fiscal_year: y, fiscal_period: "FY", value: 380e9 + i * 18e9, unit: "USD" })) },
              { key: "net_income", label: "Net income", observations: [2023, 2024, 2025].map((y, i) => ({ period_end: `${y}-09-30`, fiscal_year: y, fiscal_period: "FY", value: 95e9 + i * 4e9, unit: "USD" })) },
            ],
          },
        ],
        quarterly: [],
      };
    case "valuation":
    case "valuation-v2":
      return { ticker, currency: "USD", fair_value: k.price * 1.08, price: k.price, upside: 0.08, method: "made-up DCF", confidence: "medium" };
    case "research":
      return { ticker, rating: "hold", summary: "An invented research note for tests.", strengths: ["brand", "cash"], risks: ["valuation"] };
    case "fundamental-forecast":
      return { ticker, horizon: "FY2027", revenue_growth: 0.061, eps_growth: 0.083, margin_change: -0.004 };
    case "score": {
      const section = (key: string, label: string, score: number | null, weight: number) => ({
        section: key,
        label,
        score,
        score_label: score === null ? null : score >= 60 ? "strong" : "weak",
        status: score === null ? "unavailable" : "ok",
        confidence: 0.8,
        coverage: 0.9,
        weight,
        effective_weight: weight,
        contribution: score === null ? 0 : (score * weight) / 100,
        reason_codes: [],
        input_sources: ["made-up"],
        components: [{ metric: "m1", label: "Metric one", raw_value: 1.2, format: "ratio", benchmark: 1, direction: "higher_is_better", normalized_score: 70, weight: 1, contribution: 0.7, score_impact: 2, status: "ok", reason_code: null, provenance: "made-up" }],
      });
      return {
        ticker,
        score: 68,
        label: "Good",
        status: "ok",
        confidence: 0.82,
        coverage: 0.9,
        available_sections: ["quality", "value"],
        unavailable_sections: ["momentum"],
        input_sources: ["made-up"],
        effective_weights: [{ section: "quality", configured_weight: 0.5, effective_weight: 0.6 }],
        sections: [section("quality", "Quality", 74, 0.6), section("value", "Value", 59, 0.4), section("momentum", "Momentum", null, 0)],
      };
    }
    case "forecast": {
      const r = rand(ticker.length * 7);
      const end = q.get("end")!;
      const days = Number(q.get("horizon") ?? 5);
      const points = [];
      for (let i = 1; i <= days; i++) {
        const date = new Date(Date.parse(end) + i * 86_400_000).toISOString().slice(0, 10);
        points.push({ date, value: Math.round(k.price * (1 + (r() - 0.4) * 0.05) * 100) / 100 });
      }
      return {
        ticker,
        requested_start: q.get("start"),
        requested_end: end,
        horizon_days: days,
        source: "made-up",
        input_sources: ["made-up"],
        models: [
          { key: "trend", available: true, error: null, provenance: "made-up", points },
          { key: "seasonal", available: false, error: "Not enough history.", provenance: "made-up", points: [] },
        ],
        risk_metrics: [{ key: "annual_volatility", value: 24.5, format: "percent", provenance: "made-up" }],
        monte_carlo_band: points.map((p) => ({ date: p.date, lower: p.value * 0.95, upper: p.value * 1.05 })),
        volatility_forecast: points.map((p) => ({ date: p.date, value: 0.2 })),
      };
    }
  }
  return undefined;
}

export interface FakeOptions {
  /** Answer every request with this status and error code. */
  failWith?: { status: number; code: string; retryAfter?: string };
  /** Fail this many times with 429 before answering. */
  rateLimitTimes?: number;
  remaining?: number;
}

export function fakeApi(opts: FakeOptions = {}) {
  let remaining = opts.remaining ?? 10_000;
  let limited = opts.rateLimitTimes ?? 0;
  const calls: { url: string; auth: string | undefined }[] = [];

  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
    status,
    headers: { get: (n: string) => headers[Object.keys(headers).find((h) => h.toLowerCase() === n.toLowerCase()) ?? ""] ?? null },
    text: async () => JSON.stringify(body),
  });
  const error = (status: number, code: string, headers: Record<string, string> = {}) =>
    reply(status, { schema_version: 1, error: { code, message: `Made-up ${code}.`, retryable: status === 429 && code === "API_RATE_LIMITED" }, meta: {} }, headers);

  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    if (init.headers.Authorization !== `Bearer ${TEST_KEY}`) return error(401, "AUTHENTICATION_REQUIRED");
    if (opts.failWith) {
      return error(opts.failWith.status, opts.failWith.code, opts.failWith.retryAfter ? { "Retry-After": opts.failWith.retryAfter } : {});
    }
    if (limited > 0) {
      limited--;
      return error(429, "API_RATE_LIMITED", { "Retry-After": "1" });
    }
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api\/v1/, "");
    let ticker: string | undefined;
    let kind: string | undefined;
    let m: RegExpExecArray | null;
    if (path === "/market/quote/") [ticker, kind] = [u.searchParams.get("ticker") ?? "", "quote"];
    else if (path === "/market/history/") [ticker, kind] = [u.searchParams.get("ticker") ?? "", "history"];
    else if ((m = /^\/companies\/([^/]+)\/(?:([a-z0-9-]+)\/)?$/.exec(path))) [ticker, kind] = [decodeURIComponent(m[1]!), m[2] ?? "company"];
    if (ticker?.includes(".") || ticker === "NOPE") return error(404, "TICKER_NOT_FOUND");
    if (kind === "history" && u.searchParams.get("start") === "2026-11-28" && u.searchParams.get("end") === "2026-11-30") return error(404, "HISTORY_UNAVAILABLE");
    if (!ticker || !kind || !KNOWN[ticker]) return error(404, "NOT_FOUND");
    const data = datasets(ticker, kind, u.searchParams);
    if (data === undefined) return error(404, "NOT_FOUND");
    const units = { quote: 1, company: 1, history: 2, ratios: 2, news: 2, sentiment: 2, financials: 3, valuation: 3, research: 4, "fundamental-forecast": 5, forecast: 6, "valuation-v2": 6, score: 8 }[kind] ?? 1;
    const charged = kind === "financials" && ticker === "NEWCO" ? 0 : units;
    remaining -= charged;
    return reply(200, { schema_version: 1, data, meta: { as_of: "2026-12-03" } }, {
      "X-Neuronix-Units-Charged": String(charged),
      "X-Neuronix-Quota-Remaining": String(remaining),
      "X-Neuronix-Quota-Reset": "2027-01-01T00:00:00Z",
    });
  };
  return { fetch, calls };
}

/** A stream that records what is written, optionally pretending to be a terminal. */
export function capture(isTTY = false, columns = 100) {
  let text = "";
  return {
    stream: { isTTY, columns, write: (s: string) => ((text += s), true) },
    get text() {
      return text;
    },
  };
}
