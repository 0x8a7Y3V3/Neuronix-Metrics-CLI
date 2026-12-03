/**
 * A small API v1 client: GET only, bearer key, retries on rate limits, server
 * errors and network failures, and the usage headers read from every answer.
 */
import { CliError } from "./errors.js";

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; signal?: AbortSignal },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

/** Units information the API returns in response headers. */
export interface Usage {
  unitsCharged?: number;
  quotaRemaining?: number;
  quotaReset?: string;
}

export interface ApiResult {
  /** The envelope's data member. */
  data: unknown;
  /** The envelope's meta member, when there is one. */
  meta?: unknown;
  usage: Usage;
}

export interface ClientOptions {
  baseUrl: string;
  apiKey: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  userAgent?: string;
  /** Called before each retry, so the UI can say why it is waiting. */
  onRetry?: (info: { attempt: number; waitMs: number; error: CliError }) => void;
}

const MAX_RETRY_WAIT_MS = 60_000;

/** Longer than the API's own deadline, so slow endpoints answer instead of timing out. */
export const DEFAULT_TIMEOUT_MS = 180_000;

export class NeuronixClient {
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly baseUrl: string;

  constructor(private readonly options: ClientOptions) {
    if (!options.apiKey.trim()) throw new CliError("auth", "An API key is required.", { code: "API_KEY_MISSING" });
    this.fetchImpl = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseBackoffMs = options.baseBackoffMs ?? 1_000;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
  }

  url(path: string): string {
    return `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  }

  private headers(): Record<string, string> {
    return {
      Accept: "application/json",
      Authorization: `Bearer ${this.options.apiKey.trim()}`,
      "User-Agent": this.options.userAgent ?? "neuronix-cli",
    };
  }

  /** GET a path under the API base, with retries. */
  async get(path: string, signal?: AbortSignal): Promise<ApiResult> {
    const url = this.url(path);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.once(url, signal);
      } catch (err) {
        const e = err instanceof CliError ? err : new CliError("network", "Could not reach Neuronix Metrics.");
        const canRetry = !e.fatal && attempt < this.maxRetries && !signal?.aborted && e.retryable;
        if (!canRetry) throw e;
        const backoff = this.baseBackoffMs * 2 ** attempt;
        const waitMs = Math.min(e.opts.retryAfterMs ?? backoff, MAX_RETRY_WAIT_MS);
        this.options.onRetry?.({ attempt: attempt + 1, waitMs, error: e });
        await this.sleep(waitMs);
      }
    }
  }

  private async once(url: string, outer?: AbortSignal): Promise<ApiResult> {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    outer?.addEventListener("abort", onAbort);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    let res: Awaited<ReturnType<FetchLike>>;
    let text: string;
    try {
      res = await this.fetchImpl(url, { method: "GET", headers: this.headers(), signal: controller.signal });
      text = await res.text();
    } catch {
      if (outer?.aborted) throw new CliError("network", "Cancelled.", { code: "CANCELLED" });
      if (timedOut) {
        // Not retried: the API may still finish the request and charge for it,
        // so a retry would be charged a second time.
        throw new CliError("timeout", `No answer within ${Math.round(this.timeoutMs / 1000)}s.`, {
          code: "TIMEOUT",
          retryable: false,
          hint: "The API may still have charged units for this request. Try again later, or raise --timeout.",
        });
      }
      throw new CliError("network", "Could not reach Neuronix Metrics.", {
        code: "NETWORK_ERROR",
        retryable: true,
        hint: "Check your connection, or the API address in NEURONIX_API_URL.",
      });
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onAbort);
    }

    const body = parseJson(text);
    if (res.status >= 200 && res.status < 300) {
      if (body === undefined) throw new CliError("invalid-response", "The answer was not valid JSON.", { status: res.status });
      return { ...unwrap(body), usage: readUsage(res.headers) };
    }
    throw errorFromResponse(res.status, res.headers, body, this.options.apiKey);
  }
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Success bodies wrap the payload as {schema_version, data, meta}. */
function unwrap(body: unknown): { data: unknown; meta?: unknown } {
  if (body && typeof body === "object" && !Array.isArray(body) && "data" in body) {
    const b = body as { data: unknown; meta?: unknown };
    return b.meta === undefined ? { data: b.data } : { data: b.data, meta: b.meta };
  }
  return { data: body };
}

function num(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function readUsage(headers: { get(name: string): string | null }): Usage {
  const usage: Usage = {};
  const charged = num(headers.get("X-Neuronix-Units-Charged"));
  const remaining = num(headers.get("X-Neuronix-Quota-Remaining"));
  const reset = headers.get("X-Neuronix-Quota-Reset");
  if (charged !== undefined) usage.unitsCharged = charged;
  if (remaining !== undefined) usage.quotaRemaining = remaining;
  if (reset) usage.quotaReset = reset;
  return usage;
}

interface ErrorBody {
  error?: { code?: unknown; message?: unknown; retryable?: unknown; retry_after_seconds?: unknown };
  detail?: unknown;
  message?: unknown;
}

/** Removes the key from any text that came back from the server. */
export function redact(text: string, key: string): string {
  const k = key.trim();
  return k.length >= 4 ? text.split(k).join("[key]") : text;
}

export function errorFromResponse(
  status: number,
  headers: { get(name: string): string | null },
  body: unknown,
  apiKey = "",
): CliError {
  const b = (body && typeof body === "object" ? body : {}) as ErrorBody;
  const err = b.error && typeof b.error === "object" ? b.error : {};
  const code = typeof err.code === "string" ? err.code : undefined;
  const serverMessage = [err.message, b.detail, b.message].find((v): v is string => typeof v === "string" && v.length > 0);
  const detail = serverMessage ? redact(serverMessage, apiKey).slice(0, 300) : undefined;
  const afterHeader = num(headers.get("Retry-After"));
  const afterBody = typeof err.retry_after_seconds === "number" ? err.retry_after_seconds : undefined;
  const after = afterHeader ?? afterBody;
  const retryAfterMs = after === undefined ? undefined : Math.max(0, after) * 1000;
  const reset = headers.get("X-Neuronix-Quota-Reset");

  if (status === 401) {
    return new CliError("auth", "The API key was not accepted.", {
      code: code ?? "AUTHENTICATION_REQUIRED",
      status,
      hint: "Run `neuronix auth login`, or set NEURONIX_API_KEY to a valid key.",
    });
  }
  if (status === 403 && code === "SUBSCRIPTION_REQUIRED") {
    return new CliError("subscription", "This key's account needs a Pro plan with API access.", { code, status });
  }
  if (status === 403) return new CliError("auth", detail ?? "This API key may not read this data.", { code: code ?? "FORBIDDEN", status });
  if (status === 429 && code === "API_QUOTA_EXHAUSTED") {
    return new CliError("quota", `This month's API units are used up.${reset ? ` They reset at ${reset}.` : ""}`, {
      code,
      status,
      retryable: false,
    });
  }
  if (status === 429) {
    return new CliError("rate-limit", "Too many requests; the API asked us to slow down.", {
      code: code ?? "API_RATE_LIMITED",
      status,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }
  if (status === 404 && code === "HISTORY_UNAVAILABLE") {
    return new CliError("not-found", detail ?? "No prices for these dates.", {
      code,
      status,
      hint: "The dates may hold no trading days, such as a weekend or holiday. Try a wider --start and --end.",
    });
  }
  if (status === 404) {
    return new CliError("not-found", detail ?? (code === "TICKER_NOT_FOUND" ? "No company has this ticker." : "Not found."), {
      code: code ?? "NOT_FOUND",
      status,
    });
  }
  if (status >= 500) {
    return new CliError("server", "Neuronix Metrics had a problem answering.", {
      code: code ?? "SERVER_ERROR",
      status,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }
  return new CliError("bad-request", detail ?? `Request refused (${code ?? status}).`, {
    code: code ?? "BAD_REQUEST",
    status,
    retryable: err.retryable === true,
  });
}
