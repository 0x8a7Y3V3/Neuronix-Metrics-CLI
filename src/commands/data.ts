/**
 * Runs one endpoint for one or more tickers and prints the answer in the
 * chosen format. Tickers run a few at a time; an error that no retry can fix
 * (bad key, no plan, no units left) stops the rest.
 */
import type { NeuronixClient, Usage } from "../api/client.js";
import { checkParams, parseTickers, requestPath, resolveRange, type DateRange, type Endpoint } from "../api/endpoints.js";
import { CliError, EXIT, exitCodeFor, toCliError, type ErrorJson, type ExitCode } from "../api/errors.js";
import { intFlag, makeClient, settings, writeJson, type Ctx, type GlobalFlags } from "../context.js";
import { csvRows, renderHuman, usageLine, type TickerResult, type ViewOptions } from "../output/render.js";
import { progressBar, Spinner } from "../output/spinner.js";
import { toCsv } from "../output/values.js";

export interface DataOptions {
  [param: string]: unknown;
  start?: string;
  end?: string;
  limit?: string;
  period?: string;
}

export interface UsageJson {
  units_charged: number;
  quota_remaining?: number;
  quota_reset?: string;
}

export interface ResultJson {
  ticker: string;
  ok: boolean;
  data?: unknown;
  meta?: unknown;
  units_charged?: number;
  error?: ErrorJson;
}

export interface Envelope {
  ok: boolean;
  schema_version: 1;
  command: string;
  request: { tickers: string[]; start?: string; end?: string; params?: Record<string, string> };
  units_estimated: number;
  results: ResultJson[];
  usage: UsageJson;
  error?: ErrorJson;
}

export function sumUsage(results: TickerResult[], ep: Endpoint): UsageJson {
  const usage: UsageJson = { units_charged: 0 };
  for (const r of results) {
    const u: Usage | undefined = r.usage;
    usage.units_charged += u?.unitsCharged ?? (r.ok ? ep.units : 0);
    if (u?.quotaRemaining !== undefined) {
      usage.quota_remaining = Math.min(usage.quota_remaining ?? Infinity, u.quotaRemaining);
    }
    if (u?.quotaReset) usage.quota_reset = u.quotaReset;
  }
  return usage;
}

function resultJson(r: TickerResult): ResultJson {
  const out: ResultJson = { ticker: r.ticker, ok: r.ok };
  if (r.ok) {
    out.data = r.data;
    if (r.meta !== undefined) out.meta = r.meta;
    if (r.usage?.unitsCharged !== undefined) out.units_charged = r.usage.unitsCharged;
  } else if (r.error) out.error = r.error.toJSON();
  return out;
}

function periodOption(value: string | undefined): ViewOptions["period"] {
  if (value === undefined) return undefined;
  const v = value.toLowerCase();
  if (v === "annual" || v === "quarterly" || v === "all") return v;
  throw new CliError("usage", "--period must be annual, quarterly or all.", { code: "FLAG_INVALID" });
}

/** A checked request: tickers, dates, parameters and its most possible cost. */
export interface Plan {
  ep: Endpoint;
  tickers: string[];
  range?: DateRange;
  params: Record<string, string>;
  view: ViewOptions;
  estimated: number;
  request: Envelope["request"];
}

/** Checks the command line and the unit budget; sends nothing. */
export function planEndpoint(ctx: Ctx, ep: Endpoint, tickerArgs: string[], opts: DataOptions, flags: GlobalFlags): Plan {
  const tickers = parseTickers(tickerArgs);
  const range: DateRange | undefined = ep.range ? resolveRange(ep.range, ctx.now(), opts.start, opts.end) : undefined;
  if (!ep.range && (opts.start || opts.end)) {
    throw new CliError("usage", `${ep.id} does not take --start or --end.`, { code: "FLAG_INVALID" });
  }
  const params = checkParams(ep, opts);
  const view: ViewOptions = {};
  const limit = intFlag(opts.limit, "--limit", 1, 100_000);
  if (limit !== undefined) view.limit = limit;
  const period = periodOption(opts.period);
  if (period) view.period = period;
  if (range) view.range = range;

  const estimated = tickers.length * ep.units;
  const maxUnits = intFlag(flags.maxUnits, "--max-units", 0, 1_000_000_000);
  if (maxUnits !== undefined && estimated > maxUnits) {
    throw new CliError("over-budget", `This would cost up to ${estimated} units; the limit is ${maxUnits}. Nothing was sent.`, {
      code: "OVER_BUDGET",
    });
  }
  const request: Envelope["request"] = {
    tickers,
    ...(range ? { start: range.start, end: range.end } : {}),
    ...(Object.keys(params).length ? { params } : {}),
  };
  const plan: Plan = { ep, tickers, params, view, estimated, request };
  if (range) plan.range = range;
  return plan;
}

/** The requests a plan would send, for dry runs. */
export function plannedRequests(ctx: Ctx, plan: Plan, flags: GlobalFlags) {
  const base = settings(ctx, flags).apiUrl;
  return plan.tickers.map((t) => ({
    ticker: t,
    method: "GET",
    url: `${base}${requestPath(plan.ep, t, plan.range, plan.params)}`,
    units: plan.ep.units,
  }));
}

export interface Outcome {
  results: TickerResult[];
  fatal?: CliError;
  code: ExitCode;
  envelope: Envelope;
}

/**
 * Sends a plan's requests, a few tickers at a time. An error no retry can
 * fix (bad key, no plan, no units left) stops the tickers not yet sent.
 */
export async function fetchPlan(
  ctx: Ctx,
  plan: Plan,
  flags: GlobalFlags,
  hooks: { onProgress?: (done: number) => void; onRetry?: ConstructorParameters<typeof NeuronixClient>[0]["onRetry"] } = {},
): Promise<Outcome> {
  const { ep, tickers, range, params } = plan;
  const client = makeClient(ctx, flags, hooks.onRetry);
  const results: TickerResult[] = new Array(tickers.length);
  const abort = new AbortController();
  let fatal: CliError | undefined;
  let next = 0;
  let done = 0;
  const concurrency = intFlag(flags.concurrency, "--concurrency", 1, 16) ?? 4;

  const worker = async () => {
    while (!fatal) {
      const i = next++;
      if (i >= tickers.length) return;
      const ticker = tickers[i]!;
      try {
        const res = await client.get(requestPath(ep, ticker, range, params), abort.signal);
        results[i] = { ticker, ok: true, data: res.data, meta: res.meta, usage: res.usage };
      } catch (err) {
        const e = tickerHint(toCliError(err), ticker);
        results[i] = { ticker, ok: false, error: e };
        if (e.fatal && !fatal) {
          fatal = e;
          abort.abort();
        }
      }
      done++;
      hooks.onProgress?.(done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, tickers.length) }, worker));
  for (let i = 0; i < tickers.length; i++) {
    if (!results[i]) results[i] = { ticker: tickers[i]!, ok: false, error: fatal ?? new CliError("internal", "Not run.") };
  }
  const code = exitCodeFor(results, fatal);
  const envelope: Envelope = {
    ok: code === EXIT.OK,
    schema_version: 1,
    command: ep.id,
    request: plan.request,
    units_estimated: plan.estimated,
    results: results.map(resultJson),
    usage: sumUsage(results, ep),
    ...(fatal ? { error: fatal.toJSON() } : {}),
  };
  return { results, code, envelope, ...(fatal ? { fatal } : {}) };
}

export async function runEndpoint(
  ctx: Ctx,
  ep: Endpoint,
  tickerArgs: string[],
  opts: DataOptions,
  flags: GlobalFlags,
): Promise<ExitCode> {
  const { ui } = ctx;
  const plan = planEndpoint(ctx, ep, tickerArgs, opts, flags);
  const { tickers, estimated } = plan;
  if (flags.dryRun) return dryRun(ctx, plan, flags);

  const spinner = new Spinner(ui);
  const label = (done: number) =>
    tickers.length === 1
      ? `Fetching ${ui.c.bold(ep.id)} for ${ui.c.bold(tickers[0]!)} ${ui.c.dim(`· ${ep.units} unit${ep.units === 1 ? "" : "s"}`)}`
      : `Fetching ${ui.c.bold(ep.id)} ${progressBar(ui, done, tickers.length)} ${ui.c.dim(`${done}/${tickers.length} · up to ${estimated} units`)}`;
  const started = Date.now();
  // The key is checked before the spinner starts, so a missing key prints cleanly.
  makeClient(ctx, flags);
  spinner.start(label(0));
  let outcome: Outcome;
  try {
    outcome = await fetchPlan(ctx, plan, flags, {
      onProgress: (done) => spinner.update(label(done)),
      onRetry: ({ waitMs, error }) => {
        const why = error.kind === "rate-limit" ? "Rate limited" : error.kind === "server" ? "Server hiccup" : "Connection problem";
        spinner.note(ui.c.yellow(`  ${why}; retrying in ${Math.ceil(waitMs / 1000)}s…`));
      },
    });
  } catch (err) {
    spinner.stop();
    throw err;
  }
  const { results, fatal, code, envelope } = outcome;
  const okCount = results.filter((r) => r.ok).length;
  const elapsed = `${((Date.now() - started) / 1000).toFixed(1)}s`;
  if (okCount === results.length) spinner.succeed(`${ep.summary} ${ui.c.dim(`· ${tickers.join(" ")} · ${elapsed}`)}`);
  else if (okCount > 0) spinner.stop(`${ui.c.yellow("▲")} ${ep.summary} ${ui.c.dim(`· ${okCount} of ${results.length} answered · ${elapsed}`)}`);
  else spinner.stop();

  emit(ctx, ep, results, plan.view, envelope, fatal);
  return code;
}

function emit(ctx: Ctx, ep: Endpoint, results: TickerResult[], view: ViewOptions, envelope: Envelope, fatal?: CliError): void {
  const { ui } = ctx;
  switch (ui.format) {
    case "json":
      writeJson(ctx, envelope);
      return;
    case "jsonl":
      for (const r of envelope.results) ui.out(JSON.stringify({ type: "result", command: ep.id, ...r }));
      ui.out(
        JSON.stringify({
          type: "summary",
          ok: envelope.ok,
          command: ep.id,
          units_estimated: envelope.units_estimated,
          usage: envelope.usage,
          ...(envelope.error ? { error: envelope.error } : {}),
        }),
      );
      return;
    case "csv": {
      const rows = csvRows(ep, results, view);
      if (rows.length) ui.out(toCsv(rows));
      for (const r of results.filter((x) => !x.ok)) ui.err(`${r.ticker}: ${r.error?.message ?? "failed"}${r.error?.opts.hint ? ` ${r.error.opts.hint}` : ""}`);
      return;
    }
    default: {
      const shown = fatal ? results.filter((r) => r.ok || r.error !== fatal) : results;
      const lines = renderHuman(ui, ep, shown, view);
      if (lines.length) ui.out(lines.join("\n"));
      if (fatal) printErrorHuman(ctx, fatal);
      if (!ui.quiet) {
        if (lines.length) ui.out("");
        ui.out(usageLine(ui, envelope.usage));
      }
    }
  }
}

function dryRun(ctx: Ctx, plan: Plan, flags: GlobalFlags): ExitCode {
  const { ui } = ctx;
  const requests = plannedRequests(ctx, plan, flags);
  if (ui.format === "table") {
    ui.out(`${ui.c.cyan("◇")} Dry run: nothing is sent and no units are used.`);
    for (const r of requests) ui.out(`  ${ui.c.dim("GET")} ${r.url} ${ui.c.dim(`· ${r.units} unit${r.units === 1 ? "" : "s"}`)}`);
    ui.out(ui.c.dim(`  Up to ${plan.estimated} units in total.`));
  } else {
    writeJson(ctx, { ok: true, schema_version: 1, command: plan.ep.id, dry_run: true, request: plan.request, units_estimated: plan.estimated, requests });
  }
  return EXIT.OK;
}

/**
 * Adds a ticker-specific hint to a not-found answer. Share classes are written
 * with a dash (BRK-B); the API does not accept the dot form (BRK.B).
 */
export function tickerHint(e: CliError, ticker: string): CliError {
  const tickerMissing = e.kind === "not-found" && (e.code === "TICKER_NOT_FOUND" || e.code === "NOT_FOUND");
  if (!tickerMissing || e.opts.hint) return e;
  const hint = ticker.includes(".")
    ? `Share classes use a dash: try ${ticker.replace(/\./g, "-")}.`
    : e.code === "TICKER_NOT_FOUND"
      ? "Check the ticker symbol. No units were charged."
      : undefined;
  return hint ? new CliError(e.kind, e.message, { ...e.opts, hint }) : e;
}

export function printErrorHuman(ctx: Ctx, err: CliError): void {
  const { ui } = ctx;
  ui.err(`${ui.c.red("✖")} ${ui.c.bold(err.message)}${err.opts.status ? ui.c.dim(`  (${err.code}, HTTP ${err.opts.status})`) : ""}`);
  if (err.opts.hint) ui.err(`  ${ui.c.dim(err.opts.hint)}`);
}
