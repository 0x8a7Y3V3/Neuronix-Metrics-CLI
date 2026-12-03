/** `neuronix endpoints`, `neuronix schema` and `neuronix api`. */
import type { Command } from "commander";
import { ENDPOINTS } from "../api/endpoints.js";
import { CliError, EXIT, EXIT_CODE_DOCS, toCliError, type ExitCode } from "../api/errors.js";
import { makeClient, settings, writeJson, type Ctx, type GlobalFlags } from "../context.js";
import { renderCard, renderTable } from "../output/table.js";
import { Spinner } from "../output/spinner.js";
import { gradient } from "../output/ui.js";
import { usageLine } from "../output/render.js";
import { cellFor, flatten, humanize } from "../output/values.js";
import { VERSION } from "../version.js";

export function endpointsJson() {
  return ENDPOINTS.map((e) => ({
    command: e.id,
    aliases: e.aliases ?? [],
    summary: e.summary,
    path: e.path,
    ticker_in: e.tickerInQuery ? "query" : "path",
    units_per_ticker: e.units,
    shape: e.shape,
    dates: e.range ? { meaning: e.range.meaning, required_by_api: e.range.required, default_days: e.range.defaultDays } : null,
    params: (e.params ?? []).map((p) => ({ name: p.name, flag: `--${p.name}`, description: p.description, ...(p.int ? { int: p.int } : {}), ...(p.choices ? { choices: p.choices } : {}) })),
  }));
}

export function endpoints(ctx: Ctx): ExitCode {
  const { ui } = ctx;
  if (ui.format !== "table") {
    writeJson(ctx, { ok: true, schema_version: 1, command: "endpoints", endpoints: endpointsJson() });
    return EXIT.OK;
  }
  ui.out(`${gradient(ui, "◆")} ${ui.c.bold("Endpoints")} ${ui.c.dim("· units are charged per ticker, per request")}`);
  ui.out(
    renderTable(ui, {
      columns: [
        { header: "Command", min: 20 },
        { header: "Units", align: "right" },
        { header: "Dates", min: 9 },
        { header: "What", min: 18 },
        { header: "API path", min: 18 },
      ],
      rows: ENDPOINTS.map((e) => [
        { text: e.id, style: (s) => ui.c.bold(ui.c.cyan(s)) },
        { text: String(e.units), align: "right", style: e.units >= 6 ? ui.c.yellow : undefined },
        { text: e.range ? (e.range.required ? "start/end" : "optional") : "", style: ui.c.dim },
        { text: e.summary },
        { text: e.path + (e.tickerInQuery ? "?ticker=" : ""), style: ui.c.dim },
      ]),
    }),
  );
  return EXIT.OK;
}

function describeCommand(cmd: Command): unknown {
  return {
    name: cmd.name(),
    aliases: cmd.aliases(),
    description: cmd.description(),
    usage: cmd.usage(),
    arguments: cmd.registeredArguments.map((a) => ({ name: a.name(), required: a.required, variadic: a.variadic, description: a.description })),
    options: cmd.options.filter((o) => !o.hidden).map((o) => ({ flags: o.flags, description: o.description, default: o.defaultValue })),
    commands: cmd.commands.length ? cmd.commands.map(describeCommand) : undefined,
  };
}

/** A machine-readable description of the whole CLI, for AI agents and scripts. */
export function schema(ctx: Ctx, program: Command): ExitCode {
  writeJson(ctx, {
    ok: true,
    schema_version: 1,
    name: "neuronix",
    version: VERSION,
    description: program.description(),
    auth: {
      env: "NEURONIX_API_KEY",
      config_file: "~/.config/neuronix/config.json (XDG_CONFIG_HOME or %APPDATA% respected; override with NEURONIX_CONFIG)",
      precedence: ["--api-key", "NEURONIX_API_KEY", "config file"],
      key_format: "nmx_<12 hex>_<secret>",
    },
    output: {
      default: "table at a terminal; json when stdout is not a terminal",
      formats: ["table", "json", "jsonl", "csv"],
      json_envelope: {
        ok: "boolean: true only when every ticker succeeded",
        schema_version: 1,
        command: "string",
        request: "{ tickers, start?, end? }",
        units_estimated: "number: the most this run can cost",
        results: "[{ ticker, ok, data?, meta?, units_charged?, error? }]",
        usage: "{ units_charged, quota_remaining?, quota_reset? }",
        error: "present when a fatal error stopped the run: { kind, code, message, hint?, status?, retryable, retry_after_seconds?, exit_code }",
      },
    },
    exit_codes: EXIT_CODE_DOCS,
    global_options: program.options.filter((o) => !o.hidden).map((o) => ({ flags: o.flags, description: o.description })),
    endpoints: endpointsJson(),
    commands: program.commands.map(describeCommand),
  });
  return EXIT.OK;
}

/** Raw GET of any API v1 path, for endpoints this CLI does not wrap yet. */
export async function api(ctx: Ctx, path: string, flags: GlobalFlags): Promise<ExitCode> {
  const { ui } = ctx;
  if (!path.startsWith("/") || path.startsWith("//") || /^\/*[a-z]+:/i.test(path)) {
    throw new CliError("usage", "Give a path under the API base, such as /companies/AAPL/.", {
      code: "PATH_INVALID",
      hint: "Full URLs are refused so the key is only ever sent to the configured API.",
    });
  }
  if (flags.dryRun) {
    const url = settings(ctx, flags).apiUrl + path;
    if (ui.format === "table") ui.out(`${ui.c.cyan("◇")} Dry run: GET ${url}`);
    else writeJson(ctx, { ok: true, schema_version: 1, command: "api", dry_run: true, requests: [{ method: "GET", url }] });
    return EXIT.OK;
  }
  const spinner = new Spinner(ui).start(`GET ${ui.c.bold(path)}`);
  let res;
  try {
    res = await makeClient(ctx, flags).get(path);
    spinner.succeed(`GET ${path}`);
  } catch (err) {
    spinner.stop();
    throw toCliError(err);
  }
  const usage = {
    units_charged: res.usage.unitsCharged ?? 0,
    ...(res.usage.quotaRemaining !== undefined ? { quota_remaining: res.usage.quotaRemaining } : {}),
    ...(res.usage.quotaReset ? { quota_reset: res.usage.quotaReset } : {}),
  };
  if (ui.format === "table") {
    ui.out(renderCard(ui, undefined, [...flatten(res.data)].map(([k, v]) => [humanize(k), cellFor(ui, k, v)])));
    if (!ui.quiet) ui.out(usageLine(ui, usage));
  } else {
    writeJson(ctx, { ok: true, schema_version: 1, command: "api", path, data: res.data, ...(res.meta !== undefined ? { meta: res.meta } : {}), usage });
  }
  return EXIT.OK;
}
