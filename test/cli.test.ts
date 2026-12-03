import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli.js";
import { EXIT } from "../src/api/errors.js";
import { stripAnsi } from "../src/output/ui.js";
import { BASE, capture, fakeApi, TEST_KEY, type FakeOptions } from "./helpers/fake-api.js";

interface RunOpts {
  tty?: boolean;
  key?: string | null;
  fake?: FakeOptions;
  env?: Record<string, string>;
  stdin?: string;
}

async function run(argv: string[], o: RunOpts = {}) {
  const out = capture(o.tty ?? false);
  const err = capture(false);
  const api = fakeApi(o.fake);
  const dir = mkdtempSync(join(tmpdir(), "nmx-cli-"));
  const env: Record<string, string> = { NEURONIX_API_URL: BASE, NEURONIX_CONFIG: join(dir, "config.json"), ...o.env };
  if (o.key !== null) env.NEURONIX_API_KEY = o.key ?? TEST_KEY;
  const stdin = Object.assign(Readable.from(o.stdin !== undefined ? [o.stdin] : []), { isTTY: false });
  const code = await main(argv, {
    stdout: out.stream,
    stderr: err.stream,
    env,
    stdin,
    fetch: api.fetch,
    now: () => new Date("2026-12-03T12:00:00Z"),
    sleep: async () => {},
  });
  const json = () => JSON.parse(out.text);
  return { code, out: out.text, err: err.text, json, calls: api.calls, configFile: env.NEURONIX_CONFIG! };
}

describe("agent mode (stdout is not a terminal)", () => {
  it("prints one JSON envelope with results and usage", async () => {
    const r = await run(["quote", "AAPL", "msft"]);
    expect(r.code).toBe(EXIT.OK);
    const j = r.json();
    expect(j).toMatchObject({ ok: true, schema_version: 1, command: "quote", request: { tickers: ["AAPL", "MSFT"] }, units_estimated: 2 });
    expect(j.results.map((x: { ticker: string; ok: boolean }) => [x.ticker, x.ok])).toEqual([["AAPL", true], ["MSFT", true]]);
    expect(j.results[0].data.price).toBe(231.5);
    expect(j.results[0].meta).toEqual({ as_of: "2026-12-03" });
    expect(j.usage).toEqual({ units_charged: 2, quota_remaining: 9998, quota_reset: "2027-01-01T00:00:00Z" });
  });

  it("has no colour codes, spinners or progress lines", async () => {
    const r = await run(["history", "AAPL", "--start", "-1m"]);
    expect(r.out).toBe(stripAnsi(r.out));
    expect(r.err).toBe("");
  });

  it("reports a partial failure per ticker with exit code 10", async () => {
    const r = await run(["ratios", "AAPL", "ZZZZ"]);
    expect(r.code).toBe(EXIT.PARTIAL);
    const j = r.json();
    expect(j.ok).toBe(false);
    expect(j.results[1]).toMatchObject({ ticker: "ZZZZ", ok: false, error: { code: "NOT_FOUND", exit_code: EXIT.NOT_FOUND } });
  });

  it.each([
    [{ failWith: { status: 403, code: "SUBSCRIPTION_REQUIRED" } }, EXIT.SUBSCRIPTION, "SUBSCRIPTION_REQUIRED"],
    [{ failWith: { status: 429, code: "API_QUOTA_EXHAUSTED" } }, EXIT.QUOTA, "API_QUOTA_EXHAUSTED"],
    [{ failWith: { status: 503, code: "SERVER_ERROR" } }, EXIT.SERVER, "SERVER_ERROR"],
  ])("stops on fatal or repeated errors with the right exit code", async (fake, exit, code) => {
    const r = await run(["quote", "AAPL", "MSFT", "NVDA"], { fake });
    expect(r.code).toBe(exit);
    const j = r.json();
    expect(j.ok).toBe(false);
    expect(j.results.every((x: { error?: { code: string } }) => x.error?.code === code)).toBe(true);
  });

  it("stops after the first fatal error instead of trying every ticker", async () => {
    const r = await run(["quote", "AAPL", "MSFT", "NVDA", "--concurrency", "1"], { fake: { failWith: { status: 429, code: "API_QUOTA_EXHAUSTED" } } });
    expect(r.calls).toHaveLength(1);
    expect(r.json().error.code).toBe("API_QUOTA_EXHAUSTED");
  });

  it("retries rate limits and succeeds", async () => {
    const r = await run(["quote", "AAPL"], { fake: { rateLimitTimes: 2 } });
    expect(r.code).toBe(EXIT.OK);
    expect(r.calls).toHaveLength(3);
  });

  it("exits 3 with a hint when there is no key, without calling the API", async () => {
    const r = await run(["quote", "AAPL"], { key: null });
    expect(r.code).toBe(EXIT.AUTH);
    expect(r.calls).toHaveLength(0);
    expect(r.json().error).toMatchObject({ code: "API_KEY_MISSING", hint: expect.stringContaining("auth login") });
  });

  it("exits 3 when the key is refused", async () => {
    const r = await run(["quote", "AAPL"], { key: "nmx_aaaaaaaaaaaa_testwrongvalue" });
    expect(r.code).toBe(EXIT.AUTH);
    expect(r.json().error.code).toBe("AUTHENTICATION_REQUIRED");
  });

  it("answers usage errors in JSON with exit code 2", async () => {
    for (const argv of [["quote"], ["nope"], ["quote", "AAPL", "--bogus"], ["quote", "BAD!"], ["history", "AAPL", "--start", "2026-13-01"]]) {
      const r = await run(argv);
      expect(r.code, argv.join(" ")).toBe(EXIT.USAGE);
      expect(r.json()).toMatchObject({ ok: false, error: { kind: "usage", exit_code: 2 } });
    }
  });

  it("shows the plan and cost of a dry run without sending anything", async () => {
    const r = await run(["score", "AAPL", "MSFT", "--dry-run", "--start", "2026-01-01", "--end", "2026-06-30"]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.calls).toHaveLength(0);
    expect(r.json()).toMatchObject({ dry_run: true, units_estimated: 16 });
    expect(r.json().requests[0].url).toBe(`${BASE}/companies/AAPL/score/?start=2026-01-01&end=2026-06-30`);
  });

  it("passes the optional horizon and category parameters, and checks them", async () => {
    const ff = await run(["fundamental-forecast", "AAPL", "--horizon", "3", "--dry-run"]);
    expect(ff.json().requests[0].url).toBe(`${BASE}/companies/AAPL/fundamental-forecast/?horizon=3`);
    const fc = await run(["forecast", "AAPL", "--horizon", "90", "--dry-run"]);
    expect(fc.json().requests[0].url).toBe(`${BASE}/companies/AAPL/forecast/?start=2025-12-03&end=2026-12-03&horizon=90`);
    const rs = await run(["research", "AAPL", "--category", "supplier"]);
    expect(rs.calls[0]!.url).toBe(`${BASE}/companies/AAPL/research/?category=supplier`);
    expect(rs.json().request.params).toEqual({ category: "supplier" });
    expect((await run(["fundamental-forecast", "AAPL", "--horizon", "11"])).code).toBe(EXIT.USAGE);
    expect((await run(["research", "AAPL", "--category", "weather"])).code).toBe(EXIT.USAGE);
    expect((await run(["quote", "AAPL", "--horizon", "2"])).code).toBe(EXIT.USAGE);
  });

  it("refuses to run over --max-units", async () => {
    const r = await run(["score", "AAPL", "MSFT", "--max-units", "10"]);
    expect(r.code).toBe(EXIT.OVER_BUDGET);
    expect(r.calls).toHaveLength(0);
  });

  it("writes CSV and JSON lines", async () => {
    const csv = await run(["ratios", "AAPL", "MSFT", "-o", "csv"]);
    expect(csv.out.split("\n")[0]).toBe("ticker,currency,pe_ratio,price_to_book,gross_margin,return_on_equity,dividend_yield,debt_to_equity");
    expect(csv.out.trim().split("\n")).toHaveLength(3);
    const jsonl = await run(["quote", "AAPL", "MSFT", "-o", "jsonl"]);
    const lines = jsonl.out.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.type)).toEqual(["result", "result", "summary"]);
  });

  it("trims history to the requested end day", async () => {
    const r = await run(["history", "AAPL", "--start", "2026-11-23", "--end", "2026-11-27", "-o", "csv"]);
    const days = r.out.trim().split("\n").slice(1).map((l) => l.split(",")[1]);
    expect(days).toEqual(["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"]);
    expect(r.calls[0]!.url).toContain("end=2026-11-28");
  });

  it("never prints the API key", async () => {
    for (const argv of [["quote", "AAPL"], ["auth", "status"], ["quote", "AAPL", "--dry-run"], ["quote", "ZZZZ"]]) {
      const r = await run(argv);
      expect(r.out + r.err).not.toContain(TEST_KEY);
    }
  });

  it("describes itself for agents", async () => {
    const r = await run(["schema"]);
    const j = r.json();
    expect(j.exit_codes.map((e: { code: number }) => e.code)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(j.endpoints).toHaveLength(13);
    expect(j.commands.map((c: { name: string }) => c.name)).toContain("holdings");
  });
});

describe("views of nested answers", () => {
  const human = (argv: string[]) => run(argv, { tty: true, env: { NO_COLOR: "1" } });

  it("shows ratios by their format: multiples, fractions as percents, and percents", async () => {
    const r = await human(["ratios", "AAPL"]);
    expect(r.out).toContain("31.20x");
    expect(r.out).toContain("48.79%");
    expect(r.out).toContain("157.00%");
    expect(r.out).toContain("0.31%");
    const csv = await run(["ratios", "AAPL", "-o", "csv"]);
    expect(csv.out).toContain("0.4879");
  });

  it("shows the score's sections, in tables and CSV", async () => {
    const r = await human(["score", "AAPL"]);
    expect(r.out).toContain("Quality");
    expect(r.out).toContain("74");
    expect(r.out).toContain("Not available: momentum");
    const csv = (await run(["score", "AAPL", "-o", "csv"])).out.trim().split("\n");
    expect(csv[0]).toBe("ticker,section,label,score,score_label,status,confidence,coverage,weight,effective_weight,contribution");
    expect(csv.map((l) => l.split(",")[1])).toEqual(["section", "overall", "quality", "value", "momentum"]);
  });

  it("shows the forecast values from each model, and what is unavailable", async () => {
    const r = await human(["forecast", "AAPL", "--horizon", "4"]);
    expect(r.out).toContain("trend");
    expect(r.out).toContain("band_lower");
    expect(r.out).toContain("seasonal");
    expect(r.out).toContain("24.50%");
    const csv = (await run(["forecast", "AAPL", "--horizon", "4", "-o", "csv", "--limit", "2"])).out.trim().split("\n");
    expect(csv[0]).toBe("ticker,series,date,value");
    expect(csv.filter((l) => l.includes(",trend,"))).toHaveLength(2);
  });

  it("labels financial columns by period end, and CSV honours --limit", async () => {
    const r = await human(["financials", "AAPL", "--limit", "2"]);
    expect(r.out).toContain("2025-09-30");
    expect(r.out).toContain("2024-09-30");
    expect(r.out).not.toContain("2023-09-30");
    const csv = (await run(["financials", "AAPL", "-o", "csv", "--limit", "1"])).out.trim().split("\n");
    expect(csv.slice(1).every((l) => l.includes("2025-09-30"))).toBe(true);
  });
});

describe("answers the API gives for missing data", () => {
  const human = (argv: string[]) => run(argv, { tty: true, env: { NO_COLOR: "1" } });

  it("suggests the dash form when a dot-form ticker is not found", async () => {
    const r = await run(["quote", "BRK.B"]);
    expect(r.code).toBe(EXIT.NOT_FOUND);
    const j = JSON.parse(r.out);
    expect(j.results[0].error).toMatchObject({ code: "TICKER_NOT_FOUND", exit_code: EXIT.NOT_FOUND });
    expect(j.results[0].error.hint).toContain("BRK-B");
    const h = await human(["quote", "BRK.B"]);
    expect(h.out + h.err).toContain("try BRK-B");
    expect((await run(["quote", "BRK.B", "-o", "csv"])).err).toContain("try BRK-B");
  });

  it("says no units were charged for an unknown ticker, and still reads the older answer", async () => {
    const r = JSON.parse((await run(["quote", "NOPE"])).out);
    expect(r.results[0].error).toMatchObject({ code: "TICKER_NOT_FOUND" });
    expect(r.results[0].error.hint).toContain("No units were charged");
    const old = JSON.parse((await run(["quote", "ZZZZ"])).out);
    expect(old.results[0].error).toMatchObject({ code: "NOT_FOUND" });
  });

  it("explains a history range with no trading days", async () => {
    const r = await run(["history", "AAPL", "--start", "2026-11-28", "--end", "2026-11-29"]);
    expect(r.code).toBe(EXIT.NOT_FOUND);
    const j = JSON.parse(r.out);
    expect(j.results[0].error.code).toBe("HISTORY_UNAVAILABLE");
    expect(j.results[0].error.hint).toContain("trading days");
  });

  it("says when there are no annual statements, and points to quarterly", async () => {
    const r = await human(["financials", "NEWCO"]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.out).toContain("No annual statements for NEWCO.");
    expect(r.out).toContain("Try --period quarterly.");
    const q = await human(["financials", "NEWCO", "--period", "quarterly"]);
    expect(q.out).toContain("2026-09-30");
    expect(JSON.parse((await run(["financials", "NEWCO"])).out).usage.units_charged).toBe(0);
  });
});

describe("human mode (stdout is a terminal)", () => {
  it("draws a table and a usage line", async () => {
    const r = await run(["quote", "AAPL"], { tty: true, env: { NO_COLOR: "1" } });
    expect(r.code).toBe(EXIT.OK);
    expect(r.out).toContain("╭");
    expect(r.out).toContain("231.50");
    expect(r.out).toContain("1 unit charged · 9,999 left this month");
  });

  it("charts price history", async () => {
    const r = await run(["history", "AAPL", "--start", "-3m"], { tty: true, env: { NO_COLOR: "1" } });
    expect(r.out).toMatch(/┤[ ▁▂▃▄▅▆▇█]+/);
    expect(r.out).toContain("Latest 10 days");
  });

  it("colours output only when allowed", async () => {
    const plain = await run(["quote", "AAPL"], { tty: true, env: { NO_COLOR: "1" } });
    expect(plain.out).toBe(stripAnsi(plain.out));
    const colour = await run(["quote", "AAPL"], { tty: true });
    expect(colour.out).not.toBe(stripAnsi(colour.out));
    const off = await run(["quote", "AAPL", "--no-color"], { tty: true });
    expect(off.out).toBe(stripAnsi(off.out));
  });

  it("can still be asked for JSON", async () => {
    const r = await run(["quote", "AAPL", "--json"], { tty: true });
    expect(JSON.parse(r.out).ok).toBe(true);
  });

  it("shows the logo for a bare command", async () => {
    const r = await run([], { tty: true, env: { NO_COLOR: "1" } });
    expect(r.out).toContain("███╗   ██╗");
    expect(r.out).toContain("neuronix auth login");
  });

  it("prints help and exits 0", async () => {
    const r = await run(["--help"], { tty: true, env: { NO_COLOR: "1" } });
    expect(r.code).toBe(EXIT.OK);
    expect(r.out).toContain("Exit codes:");
    expect(r.out).toContain("fundamental-forecast, ff");
  });
});

describe("auth", () => {
  it("checks a key from stdin, then saves it readable only by the owner", async () => {
    const r = await run(["auth", "login"], { key: null, stdin: TEST_KEY + "\n" });
    expect(r.code).toBe(EXIT.OK);
    expect(r.calls).toHaveLength(1);
    expect(JSON.parse(readFileSync(r.configFile, "utf8"))).toEqual({ api_key: TEST_KEY });
    if (process.platform !== "win32") expect(statSync(r.configFile).mode & 0o777).toBe(0o600);
    expect(r.json()).toMatchObject({ ok: true, key: "nmx_0123456789ab_••••", verified: true });
  });

  it("does not save a key the API refuses", async () => {
    const r = await run(["auth", "login"], { key: null, stdin: "nmx_aaaaaaaaaaaa_testwrongvalue" });
    expect(r.code).toBe(EXIT.AUTH);
    expect(() => readFileSync(r.configFile)).toThrow();
  });

  it("refuses text that is not a key", async () => {
    const r = await run(["auth", "login", "--no-verify"], { key: null, stdin: "hello" });
    expect(r.code).toBe(EXIT.USAGE);
  });

  it("reports status without spending units unless asked", async () => {
    const r = await run(["auth", "status"]);
    expect(r.calls).toHaveLength(0);
    expect(r.json()).toMatchObject({ authenticated: true, key_source: "env" });
    const none = await run(["auth", "status"], { key: null });
    expect(none.code).toBe(EXIT.AUTH);
    const checked = await run(["auth", "status", "--check"]);
    expect(checked.calls).toHaveLength(1);
    expect(checked.json().check.usage.quota_remaining).toBe(9999);
  });
});

describe("holdings (placeholder until the API supports it)", () => {
  const file = () => {
    const f = join(mkdtempSync(join(tmpdir(), "nmx-h-")), "h.csv");
    writeFileSync(f, "ticker,shares,cost_basis\nAAPL,10,100\nMSFT,5,300\n");
    return f;
  };

  it("checks a file locally", async () => {
    const r = await run(["holdings", "check", file()]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.calls).toHaveLength(0);
    expect(r.json().summary).toEqual({ positions: 2, merged_rows: 0, invested: 2500 });
  });

  it("says upload is not available yet, with exit code 11, and sends nothing", async () => {
    const r = await run(["holdings", "upload", file()]);
    expect(r.code).toBe(EXIT.NOT_AVAILABLE);
    expect(r.calls).toHaveLength(0);
    expect(r.json().error.code).toBe("FEATURE_NOT_AVAILABLE");
    const dry = await run(["holdings", "upload", file(), "--dry-run"]);
    expect(dry.code).toBe(EXIT.OK);
  });

  it("reads holdings from stdin", async () => {
    const r = await run(["holdings", "check", "-"], { stdin: '[{"ticker":"AAPL","shares":1}]' });
    expect(r.json().holdings).toEqual([{ ticker: "AAPL", shares: 1 }]);
  });
});

describe("api", () => {
  it("gets any path under the API base", async () => {
    const r = await run(["api", "/companies/AAPL/"]);
    expect(r.json()).toMatchObject({ ok: true, data: { ticker: "AAPL" } });
  });

  it("refuses full URLs so the key cannot be sent elsewhere", async () => {
    for (const p of ["https://evil.example.com/x", "//evil.example.com/x", "companies/AAPL/"]) {
      const r = await run(["api", p]);
      expect(r.code).toBe(EXIT.USAGE);
      expect(r.calls).toHaveLength(0);
    }
  });
});
