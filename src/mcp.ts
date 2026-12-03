/**
 * `neuronix mcp`: a Model Context Protocol server over stdio, so Claude and
 * other agents can call Neuronix Metrics as tools. Every tool is read-only.
 * Unit guards: a per-call limit, an optional budget for the whole session,
 * and a dry run that shows the cost without sending anything.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { z } from "zod";
import { ENDPOINTS, MAX_TICKERS, type Endpoint } from "./api/endpoints.js";
import { CliError, EXIT_CODE_DOCS, toCliError } from "./api/errors.js";
import { fetchPlan, planEndpoint, plannedRequests, type DataOptions } from "./commands/data.js";
import { endpointsJson } from "./commands/meta.js";
import { maskKey } from "./config.js";
import { intFlag, settings, type Ctx, type GlobalFlags } from "./context.js";
import { parseHoldings } from "./holdings.js";
import { createUi } from "./output/ui.js";
import { VERSION } from "./version.js";

export interface McpOptions {
  /** Most units one tool call may cost. */
  maxUnitsPerCall?: string;
  /** Most units the whole session may spend. */
  budget?: string;
}

const INSTRUCTIONS = `Neuronix Metrics stock data (stocks only; no ETFs or funds). Every data tool costs API units per ticker, shown in its description; the user's monthly quota is limited. Prefer the cheapest tool that answers the question (quote 1 unit, company 1, history 2 ... score 8). Pass several tickers in one call instead of many calls. Use dry_run to see a call's cost without spending anything. Results keep the API's own data objects under results[].data; usage.quota_remaining shows units left. An error with code API_QUOTA_EXHAUSTED or SUBSCRIPTION_REQUIRED will not go away by retrying.`;

export function toolName(ep: Endpoint): string {
  return `neuronix_${ep.id.replace(/-/g, "_")}`;
}

/** The tool input for one endpoint. */
function inputFor(ep: Endpoint) {
  const shape: Record<string, z.ZodType> = {
    tickers: z
      .array(z.string().min(1).max(15))
      .min(1)
      .max(MAX_TICKERS)
      .describe("Stock tickers, such as [\"AAPL\", \"MSFT\"]. Each one costs the tool's units."),
  };
  if (ep.range) {
    const [a, b] = ep.range.defaultDays;
    const rel = (n: number) => (n === 0 ? "today" : `${n > 0 ? "+" : ""}${n}d`);
    shape.start = z.string().optional().describe(`First day of ${ep.range.meaning}: YYYY-MM-DD, "today", or an offset such as -30d, -6m, -1y. Default ${rel(a)}.`);
    shape.end = z.string().optional().describe(`Last day of ${ep.range.meaning}, same formats. Default ${rel(b)}.`);
  }
  for (const p of ep.params ?? []) {
    if (p.int) shape[p.name] = z.number().int().min(p.int.min).max(p.int.max).optional().describe(p.description);
    else if (p.choices) shape[p.name] = z.enum(p.choices as unknown as [string, ...string[]]).optional().describe(p.description);
  }
  shape.max_units = z.number().int().min(0).optional().describe("Refuse the call if it could cost more units than this.");
  shape.dry_run = z.boolean().optional().describe("Show the requests and their unit cost without sending anything.");
  return shape;
}

function json(value: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    structuredContent: value as Record<string, unknown>,
    ...(isError ? { isError: true } : {}),
  };
}

function errorResult(err: unknown, tool: string) {
  const e = toCliError(err);
  return json({ ok: false, schema_version: 1, command: tool, error: e.toJSON() }, true);
}

export function createMcpServer(ctx: Ctx, flags: GlobalFlags, opts: McpOptions = {}): McpServer {
  const perCall = intFlag(opts.maxUnitsPerCall, "--max-units-per-call", 0, 1_000_000) ?? 100;
  const budget = intFlag(opts.budget, "--budget", 0, 1_000_000_000);
  let spent = 0;

  const server = new McpServer({ name: "neuronix", version: VERSION }, { instructions: INSTRUCTIONS });

  for (const ep of ENDPOINTS) {
    const name = toolName(ep);
    server.registerTool(
      name,
      {
        title: `Neuronix: ${ep.summary}`,
        description:
          `${ep.summary} for one or more stocks. Costs ${ep.units} API unit${ep.units === 1 ? "" : "s"} per ticker.` +
          (ep.range ? ` start and end set ${ep.range.meaning}${ep.range.required ? "; defaults are filled in when left out" : ""}.` : "") +
          (ep.params?.length ? ` Optional: ${ep.params.map((p) => `${p.name} (${p.description})`).join("; ")}.` : ""),
        inputSchema: inputFor(ep),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async (args: Record<string, unknown>) => {
        try {
          const { tickers, max_units, dry_run, ...rest } = args as { tickers: string[]; max_units?: number; dry_run?: boolean } & DataOptions;
          const limit = Math.min(perCall, typeof max_units === "number" ? max_units : Infinity);
          const plan = planEndpoint(ctx, ep, tickers, rest as DataOptions, { ...flags, maxUnits: String(limit) });
          if (budget !== undefined && spent + plan.estimated > budget) {
            throw new CliError("over-budget", `This call could cost ${plan.estimated} units, but only ${budget - spent} of this session's ${budget}-unit budget are left. Nothing was sent.`, {
              code: "SESSION_BUDGET_EXCEEDED",
            });
          }
          if (dry_run) {
            return json({ ok: true, schema_version: 1, command: ep.id, dry_run: true, request: plan.request, units_estimated: plan.estimated, requests: plannedRequests(ctx, plan, flags) });
          }
          const outcome = await fetchPlan(ctx, plan, flags);
          spent += outcome.envelope.usage.units_charged;
          const envelope = budget !== undefined ? { ...outcome.envelope, session: { units_spent: spent, budget } } : outcome.envelope;
          return json(envelope, outcome.results.every((r) => !r.ok));
        } catch (err) {
          return errorResult(err, ep.id);
        }
      },
    );
  }

  server.registerTool(
    "neuronix_endpoints",
    {
      title: "Neuronix: endpoints and unit costs",
      description: "Lists every Neuronix data tool with its API path, unit cost per ticker, date rules and options. Free: sends nothing.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      json({
        ok: true,
        schema_version: 1,
        endpoints: endpointsJson().map((e) => ({ tool: `neuronix_${e.command.replace(/-/g, "_")}`, ...e })),
        limits: { max_units_per_call: perCall, session_budget: budget ?? null, session_units_spent: spent },
        exit_codes: EXIT_CODE_DOCS,
      }),
  );

  server.registerTool(
    "neuronix_auth_status",
    {
      title: "Neuronix: API key status",
      description: "Says whether an API key is configured and where it comes from (the key itself is never shown). Free: sends nothing.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const cfg = settings(ctx, flags);
        return json({
          ok: true,
          schema_version: 1,
          authenticated: !!cfg.apiKey,
          key: cfg.apiKey ? maskKey(cfg.apiKey) : null,
          key_source: cfg.keySource ?? null,
          api_url: cfg.apiUrl,
          ...(cfg.apiKey ? {} : { hint: "Set NEURONIX_API_KEY in this server's environment, or run `neuronix auth login` on this machine." }),
        });
      } catch (err) {
        return errorResult(err, "auth status");
      }
    },
  );

  server.registerTool(
    "neuronix_holdings_check",
    {
      title: "Neuronix: check a holdings file",
      description:
        "Reads a portfolio (CSV or JSON text with ticker and shares, optional cost_basis and currency) and returns the cleaned positions. Free and local: nothing is sent. Uploading holdings for analysis is not in the Neuronix API yet.",
      inputSchema: {
        content: z.string().min(1).max(2 * 1024 * 1024).describe("The file's text: CSV with a header row, or a JSON list of holdings."),
        format: z.enum(["csv", "json"]).optional().describe("Leave out to detect it."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ content, format }) => {
      try {
        const h = parseHoldings(content, "holdings", format);
        return json({ ok: true, schema_version: 1, holdings: h.positions, merged_rows: h.merged, warnings: h.warnings, upload_available: false });
      } catch (err) {
        return errorResult(err, "holdings check");
      }
    },
  );

  return server;
}

/** Runs the server until the client closes stdin. Nothing but the protocol goes to stdout. */
export async function startMcp(base: Ctx, flags: GlobalFlags, opts: McpOptions, transport?: Transport): Promise<number> {
  const quiet = { write: () => true, isTTY: false };
  const ctx: Ctx = { ...base, ui: createUi({ json: true }, { stdout: quiet, stderr: base.ui.stderr }, base.env) };
  const server = createMcpServer(ctx, flags, opts);
  await server.connect(transport ?? new StdioServerTransport());
  return 0;
}
