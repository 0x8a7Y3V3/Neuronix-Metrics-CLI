import { describe, expect, it } from "vitest";
import { DEFAULT_TIMEOUT_MS, errorFromResponse, NeuronixClient, readUsage, redact, type FetchLike } from "../src/api/client.js";
import { EXIT } from "../src/api/errors.js";

const headers = (h: Record<string, string> = {}) => ({ get: (n: string) => h[n] ?? null });
const body = (code: string) => ({ schema_version: 1, error: { code, message: `Made-up ${code}.` } });

describe("errorFromResponse", () => {
  it("maps the documented API errors to kinds and exit codes", () => {
    expect(errorFromResponse(401, headers(), body("AUTHENTICATION_REQUIRED")).exitCode).toBe(EXIT.AUTH);
    expect(errorFromResponse(403, headers(), body("SUBSCRIPTION_REQUIRED")).exitCode).toBe(EXIT.SUBSCRIPTION);
    const quota = errorFromResponse(429, headers({ "X-Neuronix-Quota-Reset": "2027-01-01T00:00:00Z" }), body("API_QUOTA_EXHAUSTED"));
    expect(quota.exitCode).toBe(EXIT.QUOTA);
    expect(quota.retryable).toBe(false);
    expect(quota.message).toContain("2027-01-01");
    const limited = errorFromResponse(429, headers({ "Retry-After": "7" }), body("API_RATE_LIMITED"));
    expect(limited.exitCode).toBe(EXIT.RATE_LIMITED);
    expect(limited.retryable).toBe(true);
    expect(limited.opts.retryAfterMs).toBe(7000);
    expect(errorFromResponse(404, headers(), body("NOT_FOUND")).exitCode).toBe(EXIT.NOT_FOUND);
    expect(errorFromResponse(503, headers(), {}).retryable).toBe(true);
  });

  it("never repeats the key from a server message", () => {
    const key = "nmx_0123456789ab_testsecretvalue";
    const e = errorFromResponse(400, headers(), { error: { code: "BAD", message: `bad key ${key}` } }, key);
    expect(e.message).not.toContain(key);
    expect(redact(`x ${key} y`, key)).toBe("x [key] y");
  });
});

describe("readUsage", () => {
  it("reads the unit headers", () => {
    expect(
      readUsage(headers({ "X-Neuronix-Units-Charged": "2", "X-Neuronix-Quota-Remaining": "998", "X-Neuronix-Quota-Reset": "2027-01-01T00:00:00Z" })),
    ).toEqual({ unitsCharged: 2, quotaRemaining: 998, quotaReset: "2027-01-01T00:00:00Z" });
    expect(readUsage(headers({ "X-Neuronix-Units-Charged": "n/a" }))).toEqual({});
  });
});

describe("NeuronixClient", () => {
  const ok = (data: unknown) => ({ status: 200, headers: headers({ "X-Neuronix-Units-Charged": "1" }), text: async () => JSON.stringify({ schema_version: 1, data, meta: { m: 1 } }) });
  const fail = (status: number, code: string, h: Record<string, string> = {}) => ({ status, headers: headers(h), text: async () => JSON.stringify(body(code)) });

  it("sends the bearer key and unwraps the envelope", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetch: FetchLike = async (url, init) => (seen.push({ url, headers: init.headers }), ok({ a: 1 }));
    const client = new NeuronixClient({ baseUrl: "https://api.example.com/api/v1/", apiKey: "k", fetch });
    const res = await client.get("/companies/AAPL/");
    expect(seen[0]!.url).toBe("https://api.example.com/api/v1/companies/AAPL/");
    expect(seen[0]!.headers.Authorization).toBe("Bearer k");
    expect(res).toEqual({ data: { a: 1 }, meta: { m: 1 }, usage: { unitsCharged: 1 } });
  });

  it("waits as long as Retry-After says, then retries", async () => {
    const waits: number[] = [];
    let n = 0;
    const fetch: FetchLike = async () => (n++ < 2 ? fail(429, "API_RATE_LIMITED", { "Retry-After": "3" }) : ok({}));
    const client = new NeuronixClient({ baseUrl: "https://api.example.com", apiKey: "k", fetch, sleep: async (ms) => void waits.push(ms) });
    await client.get("/x/");
    expect(waits).toEqual([3000, 3000]);
  });

  it("does not retry an exhausted quota or a bad key", async () => {
    for (const [status, code] of [[429, "API_QUOTA_EXHAUSTED"], [401, "AUTHENTICATION_REQUIRED"]] as const) {
      let calls = 0;
      const fetch: FetchLike = async () => (calls++, fail(status, code));
      const client = new NeuronixClient({ baseUrl: "https://api.example.com", apiKey: "k", fetch, sleep: async () => {} });
      await expect(client.get("/x/")).rejects.toMatchObject({ opts: { code } });
      expect(calls).toBe(1);
    }
  });

  it("never retries a timeout, because the API may still charge for it", async () => {
    let calls = 0;
    const fetch: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        calls++;
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const client = new NeuronixClient({ baseUrl: "https://api.example.com", apiKey: "k", fetch, sleep: async () => {}, timeoutMs: 20 });
    await expect(client.get("/x/")).rejects.toMatchObject({ kind: "timeout", retryable: false });
    expect(calls).toBe(1);
  });

  it("waits up to 180 seconds by default, longer than the API's own deadline", () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(180_000);
  });

  it("gives up after the retry limit", async () => {
    let calls = 0;
    const fetch: FetchLike = async () => (calls++, fail(500, "SERVER"));
    const client = new NeuronixClient({ baseUrl: "https://api.example.com", apiKey: "k", fetch, sleep: async () => {}, maxRetries: 2 });
    await expect(client.get("/x/")).rejects.toMatchObject({ kind: "server" });
    expect(calls).toBe(3);
  });

  it("reports network failures and bad JSON", async () => {
    const down: FetchLike = async () => {
      throw new Error("ECONNREFUSED");
    };
    await expect(new NeuronixClient({ baseUrl: "https://a.example.com", apiKey: "k", fetch: down, sleep: async () => {}, maxRetries: 0 }).get("/x/")).rejects.toMatchObject({ kind: "network" });
    const garbage: FetchLike = async () => ({ status: 200, headers: headers(), text: async () => "<html>" });
    await expect(new NeuronixClient({ baseUrl: "https://a.example.com", apiKey: "k", fetch: garbage }).get("/x/")).rejects.toMatchObject({ kind: "invalid-response" });
  });
});
