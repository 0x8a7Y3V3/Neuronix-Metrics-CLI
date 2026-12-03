/** What every command gets: the output mode, the flags and the outside world. */
import { DEFAULT_TIMEOUT_MS, NeuronixClient, type FetchLike } from "./api/client.js";
import { CliError } from "./api/errors.js";
import { missingKeyError, resolveConfig, type Resolved } from "./config.js";
import type { Ui } from "./output/ui.js";
import { VERSION } from "./version.js";

export interface GlobalFlags {
  json?: boolean;
  output?: string;
  apiKey?: string;
  apiUrl?: string;
  color?: boolean;
  animation?: boolean;
  quiet?: boolean;
  timeout?: string;
  retries?: string;
  maxUnits?: string;
  dryRun?: boolean;
  concurrency?: string;
}

export interface Ctx {
  ui: Ui;
  env: Record<string, string | undefined>;
  now: () => Date;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  stdin: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (on: boolean) => unknown };
}

export function intFlag(value: string | undefined, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new CliError("usage", `${name} must be a whole number from ${min} to ${max}.`, { code: "FLAG_INVALID" });
  }
  return n;
}

export function settings(ctx: Ctx, flags: GlobalFlags): Resolved {
  return resolveConfig({ apiKey: flags.apiKey, apiUrl: flags.apiUrl }, ctx.env);
}

export function makeClient(
  ctx: Ctx,
  flags: GlobalFlags,
  onRetry?: ConstructorParameters<typeof NeuronixClient>[0]["onRetry"],
): NeuronixClient {
  const cfg = settings(ctx, flags);
  if (!cfg.apiKey) throw missingKeyError();
  const timeout = intFlag(flags.timeout, "--timeout", 1, 900) ?? DEFAULT_TIMEOUT_MS / 1000;
  const retries = intFlag(flags.retries, "--retries", 0, 10) ?? 3;
  return new NeuronixClient({
    baseUrl: cfg.apiUrl,
    apiKey: cfg.apiKey,
    timeoutMs: timeout * 1000,
    maxRetries: retries,
    userAgent: `neuronix-cli/${VERSION} node/${process.versions.node}`,
    ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
    ...(ctx.sleep ? { sleep: ctx.sleep } : {}),
    ...(onRetry ? { onRetry } : {}),
  });
}

/** Writes JSON: indented for people, one line for pipes and agents. */
export function writeJson(ctx: Ctx, value: unknown): void {
  ctx.ui.out(ctx.ui.stdout.isTTY ? JSON.stringify(value, null, 2) : JSON.stringify(value));
}
