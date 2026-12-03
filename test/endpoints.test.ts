import { describe, expect, it } from "vitest";
import { ENDPOINTS, findEndpoint, parseDay, parseTickers, requestPath, resolveRange } from "../src/api/endpoints.js";
import { CliError } from "../src/api/errors.js";

const today = new Date("2026-12-03T12:00:00Z");

describe("endpoints", () => {
  it("lists every endpoint with the documented unit price", () => {
    const units = Object.fromEntries(ENDPOINTS.map((e) => [e.id, e.units]));
    expect(units).toEqual({
      quote: 1,
      company: 1,
      history: 2,
      ratios: 2,
      news: 2,
      sentiment: 2,
      financials: 3,
      valuation: 3,
      research: 4,
      "fundamental-forecast": 5,
      forecast: 6,
      "valuation-v2": 6,
      score: 8,
    });
  });

  it("finds endpoints by name and alias", () => {
    expect(findEndpoint("Q")?.id).toBe("quote");
    expect(findEndpoint("ff")?.id).toBe("fundamental-forecast");
    expect(findEndpoint("nope")).toBeUndefined();
  });

  it("builds paths with the ticker in the query or the path", () => {
    expect(requestPath(findEndpoint("quote")!, "AAPL")).toBe("/market/quote/?ticker=AAPL");
    expect(requestPath(findEndpoint("company")!, "BRK.B")).toBe("/companies/BRK.B/");
    expect(requestPath(findEndpoint("ratios")!, "AAPL")).toBe("/companies/AAPL/ratios/");
  });

  it("sends one day more for history, whose end is exclusive", () => {
    const ep = findEndpoint("history")!;
    expect(requestPath(ep, "AAPL", { start: "2026-01-01", end: "2026-01-31" })).toBe(
      "/market/history/?ticker=AAPL&start=2026-01-01&end=2026-02-01",
    );
  });

  it("always sends start and end where the API requires them", () => {
    const ep = findEndpoint("score")!;
    const range = resolveRange(ep.range!, today);
    expect(range).toEqual({ start: "2025-12-03", end: "2026-12-03" });
    expect(requestPath(ep, "AAPL", range)).toBe("/companies/AAPL/score/?start=2025-12-03&end=2026-12-03");
    // A forecast's dates are the price history the model learns from: the last year by default.
    expect(resolveRange(findEndpoint("forecast")!.range!, today)).toEqual({ start: "2025-12-03", end: "2026-12-03" });
  });
});

describe("parseTickers", () => {
  it("upper-cases, splits on commas and spaces, and removes duplicates", () => {
    expect(parseTickers(["aapl,msft", "AAPL", " nvda "])).toEqual(["AAPL", "MSFT", "NVDA"]);
  });

  it("refuses bad tickers with a usage error", () => {
    expect(() => parseTickers(["AAPL", "BAD!"])).toThrow(CliError);
    expect(() => parseTickers([])).toThrow(/at least one ticker/);
  });
});

describe("parseDay", () => {
  it("reads dates, today and offsets", () => {
    expect(parseDay("2026-02-28", today, "--start")).toBe("2026-02-28");
    expect(parseDay("today", today, "--start")).toBe("2026-12-03");
    expect(parseDay("-30d", today, "--start")).toBe("2026-11-03");
    expect(parseDay("+2w", today, "--start")).toBe("2026-12-17");
    expect(parseDay("-6m", today, "--start")).toBe("2026-06-03");
    expect(parseDay("-1y", today, "--start")).toBe("2025-12-03");
  });

  it("refuses impossible dates", () => {
    expect(() => parseDay("2026-02-30", today, "--start")).toThrow(/--start/);
    expect(() => parseDay("yesterday", today, "--end")).toThrow(/--end/);
  });

  it("refuses a start after the end", () => {
    expect(() => resolveRange({ required: true, defaultDays: [0, 1], meaning: "x" }, today, "2026-05-01", "2026-04-01")).toThrow(/after/);
  });
});
