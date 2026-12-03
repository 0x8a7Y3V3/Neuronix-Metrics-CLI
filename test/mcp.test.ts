import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../src/context.js";
import { createMcpServer, type McpOptions } from "../src/mcp.js";
import { createUi } from "../src/output/ui.js";
import { BASE, capture, fakeApi, TEST_KEY, type FakeOptions } from "./helpers/fake-api.js";

async function connect(o: { key?: string | null; fake?: FakeOptions; opts?: McpOptions } = {}) {
  const api = fakeApi(o.fake);
  const env: Record<string, string> = { NEURONIX_API_URL: BASE, NEURONIX_CONFIG: "/nonexistent/neuronix.json" };
  if (o.key !== null) env.NEURONIX_API_KEY = o.key ?? TEST_KEY;
  const ctx: Ctx = {
    ui: createUi({ json: true }, { stdout: capture().stream, stderr: capture().stream }, env),
    env,
    now: () => new Date("2026-12-03T12:00:00Z"),
    fetch: api.fetch,
    sleep: async () => {},
    stdin: process.stdin,
  };
  const server = createMcpServer(ctx, {}, o.opts);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; structuredContent?: any; content: { text: string }[] };
    return { isError: !!res.isError, body: res.structuredContent ?? JSON.parse(res.content[0]!.text) };
  };
  return { client, call, api };
}

describe("MCP server", () => {
  it("offers a read-only tool per endpoint plus free helpers", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["neuronix_quote", "neuronix_valuation_v2", "neuronix_fundamental_forecast", "neuronix_score", "neuronix_endpoints", "neuronix_auth_status", "neuronix_holdings_check"]),
    );
    expect(names).toHaveLength(16);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
    const score = tools.find((t) => t.name === "neuronix_score")!;
    expect(score.description).toContain("8 API units per ticker");
    expect(Object.keys(score.inputSchema.properties ?? {})).toEqual(["tickers", "start", "end", "max_units", "dry_run"]);
    const ff = tools.find((t) => t.name === "neuronix_fundamental_forecast")!;
    expect(Object.keys(ff.inputSchema.properties ?? {})).toContain("horizon");
  });

  it("answers with the same envelope as the CLI", async () => {
    const { call } = await connect();
    const r = await call("neuronix_quote", { tickers: ["aapl", "MSFT"] });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ ok: true, command: "quote", request: { tickers: ["AAPL", "MSFT"] }, usage: { units_charged: 2 } });
    expect(r.body.results[0].data.price).toBe(231.5);
  });

  it("passes dates and options", async () => {
    const { call, api } = await connect();
    await call("neuronix_forecast", { tickers: ["AAPL"], start: "2026-12-10", end: "+2m", horizon: 30 });
    expect(api.calls[0]!.url).toBe(`${BASE}/companies/AAPL/forecast/?start=2026-12-10&end=2027-02-03&horizon=30`);
    await call("neuronix_research", { tickers: ["AAPL"], category: "competitor" });
    expect(api.calls[1]!.url).toContain("category=competitor");
  });

  it("shows the cost of a dry run without spending anything", async () => {
    const { call, api } = await connect();
    const r = await call("neuronix_score", { tickers: ["AAPL", "MSFT"], dry_run: true });
    expect(r.body).toMatchObject({ dry_run: true, units_estimated: 16 });
    expect(api.calls).toHaveLength(0);
  });

  it("refuses calls over the per-call limit and the session budget", async () => {
    const { call, api } = await connect({ opts: { maxUnitsPerCall: "10", budget: "12" } });
    const big = await call("neuronix_score", { tickers: ["AAPL", "MSFT"] });
    expect(big.isError).toBe(true);
    expect(big.body.error.code).toBe("OVER_BUDGET");
    const own = await call("neuronix_quote", { tickers: ["AAPL", "MSFT"], max_units: 1 });
    expect(own.body.error.code).toBe("OVER_BUDGET");
    expect((await call("neuronix_score", { tickers: ["AAPL"] })).body.session).toEqual({ units_spent: 8, budget: 12 });
    const over = await call("neuronix_ratios", { tickers: ["AAPL", "MSFT", "NVDA"] });
    expect(over.body.error.code).toBe("SESSION_BUDGET_EXCEEDED");
    expect(api.calls).toHaveLength(1);
  });

  it("reports API errors as tool errors", async () => {
    const { call } = await connect({ fake: { failWith: { status: 429, code: "API_QUOTA_EXHAUSTED" } } });
    const r = await call("neuronix_quote", { tickers: ["AAPL"] });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe("API_QUOTA_EXHAUSTED");
    const bad = await call("neuronix_quote", { tickers: ["BAD!"] });
    expect(bad.body.error.code).toBe("TICKER_INVALID");
  });

  it("says when no key is configured, and never shows a key", async () => {
    const none = await connect({ key: null });
    expect((await none.call("neuronix_auth_status")).body).toMatchObject({ authenticated: false });
    expect((await none.call("neuronix_quote", { tickers: ["AAPL"] })).body.error.code).toBe("API_KEY_MISSING");
    const some = await connect();
    const status = await some.call("neuronix_auth_status");
    expect(JSON.stringify(status.body)).not.toContain(TEST_KEY);
    expect(status.body.key).toBe("nmx_0123456789ab_••••");
  });

  it("checks holdings locally", async () => {
    const { call, api } = await connect();
    const r = await call("neuronix_holdings_check", { content: "ticker,shares\nAAPL,3\nAAPL,2\n" });
    expect(r.body).toMatchObject({ ok: true, holdings: [{ ticker: "AAPL", shares: 5 }], merged_rows: 1, upload_available: false });
    expect(api.calls).toHaveLength(0);
  });

  it("lists endpoints with their tool names for free", async () => {
    const { call, api } = await connect();
    const r = await call("neuronix_endpoints");
    expect(r.body.endpoints).toHaveLength(13);
    expect(r.body.endpoints[0]).toMatchObject({ tool: "neuronix_quote", units_per_ticker: 1 });
    expect(api.calls).toHaveLength(0);
  });
});
