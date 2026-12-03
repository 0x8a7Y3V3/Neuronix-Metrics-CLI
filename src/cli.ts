/** The command line: commands, flags, help, and turning errors into exit codes. */
import { Command, CommanderError, Option } from "commander";
import { ENDPOINTS } from "./api/endpoints.js";
import { CliError, EXIT, EXIT_CODE_DOCS, toCliError } from "./api/errors.js";
import * as auth from "./commands/auth.js";
import { printErrorHuman, runEndpoint, type DataOptions } from "./commands/data.js";
import * as holdings from "./commands/holdings.js";
import { api, endpoints, schema } from "./commands/meta.js";
import { startMcp, type McpOptions } from "./mcp.js";
import type { FetchLike } from "./api/client.js";
import { writeJson, type Ctx, type GlobalFlags } from "./context.js";
import { showBanner } from "./output/banner.js";
import { createUi, gradient, sniffFlags, type Ui, type WritableLike } from "./output/ui.js";
import { VERSION } from "./version.js";

const EXAMPLES: Record<string, string[]> = {
  quote: ["neuronix quote AAPL", "neuronix quote AAPL MSFT NVDA --json"],
  company: ["neuronix company TSLA"],
  history: ["neuronix history AAPL --start -6m", "neuronix history MSFT --start 2026-01-01 --end 2026-06-30 -o csv > msft.csv"],
  ratios: ["neuronix ratios AAPL MSFT GOOGL"],
  news: ["neuronix news NVDA --limit 5"],
  sentiment: ["neuronix sentiment AMD"],
  financials: ["neuronix financials AAPL", "neuronix financials AAPL --period quarterly --limit 6"],
  valuation: ["neuronix valuation AAPL MSFT"],
  research: ["neuronix research META", "neuronix research AAPL --category supplier"],
  "fundamental-forecast": ["neuronix fundamental-forecast AAPL", "neuronix fundamental-forecast AAPL --horizon 3"],
  forecast: ["neuronix forecast AAPL", "neuronix forecast AAPL --start -2y --horizon 90   # learn from 2 years, forecast 90 days"],
  "valuation-v2": ["neuronix valuation-v2 AAPL"],
  score: ["neuronix score AAPL --start -1y --end today"],
};

const AGENT_HELP = `
For AI agents and scripts:
  Output is JSON whenever stdout is not a terminal (or with --json): no colour,
  no spinners. Every reply has "ok", "results" and "usage"; errors carry
  "error.code" and a stable exit code. Run \`neuronix schema\` for the full
  machine-readable description, and \`neuronix endpoints\` for unit prices.
  Use --dry-run to see a request's cost and --max-units to cap it.`;

function exitCodeHelp(): string {
  return "\nExit codes:\n" + EXIT_CODE_DOCS.map((d) => `  ${String(d.code).padStart(2)}  ${d.name.padEnd(14)}${d.meaning}`).join("\n");
}

function styleHelp(ui: Ui) {
  const { c } = ui;
  return {
    styleTitle: (s: string) => c.bold(c.magenta(s)),
    styleCommandText: (s: string) => c.bold(s),
    styleSubcommandText: (s: string) => c.cyan(s),
    styleOptionText: (s: string) => c.green(s),
    styleArgumentText: (s: string) => c.yellow(s),
    styleDescriptionText: (s: string) => s,
  };
}

export function buildProgram(ctx: Ctx, setExit: (code: number) => void): Command {
  const { ui } = ctx;
  const program = new Command("neuronix");
  const run =
    <A extends unknown[]>(fn: (...args: A) => Promise<number> | number) =>
    async (...args: A) => {
      setExit(await fn(...args));
    };
  const globals = (cmd: Command) => cmd.optsWithGlobals() as GlobalFlags;

  program
    .description("Neuronix Metrics in your terminal: quotes, fundamentals, forecasts and scores for stocks.")
    .version(VERSION, "-V, --version", "Show the version")
    .helpOption("-h, --help", "Show help")
    .helpCommand("help [command]", "Show help for a command")
    .configureHelp({
      ...styleHelp(ui),
      sortSubcommands: false,
      showGlobalOptions: true,
      // Name and aliases only: the arguments are the same for every data command.
      subcommandTerm: (cmd) => [cmd.name(), ...cmd.aliases()].join(", "),
    })
    .configureOutput({
      writeOut: (s) => void ui.stdout.write(s),
      writeErr: (s) => void ui.stderr.write(s),
      outputError: () => {},
    })
    .exitOverride()
    .showSuggestionAfterError(true)
    .optionsGroup("Output:")
    .option("--json", "Print JSON (same as -o json)")
    .addOption(new Option("-o, --output <format>", "Output format (default: table at a terminal, json when piped)").choices(["auto", "table", "json", "jsonl", "csv"]))
    .option("-q, --quiet", "No progress or usage lines")
    .option("--no-color", "Turn colour off (NO_COLOR works too)")
    .option("--no-animation", "Turn spinners and the logo animation off")
    .optionsGroup("Connection:")
    .option("--api-key <key>", "API key; prefer NEURONIX_API_KEY or `neuronix auth login`")
    .option("--api-url <url>", "API base address (default: the public API v1; env NEURONIX_API_URL)")
    .option("--timeout <seconds>", "Seconds to wait for each answer; timed-out requests are not retried", "180")
    .option("--retries <n>", "Retries on rate limits, server and connection errors (never after a timeout)", "3")
    .option("--concurrency <n>", "Tickers fetched at the same time", "4")
    .optionsGroup("Units:")
    .option("--max-units <n>", "Refuse to run when the request could cost more than n units")
    .option("--dry-run", "Show the requests and their unit cost without sending anything");
  program.optionsGroup("Options:");

  for (const ep of ENDPOINTS) {
    program.commandsGroup(`${ep.group}:`);
    const cmd = program
      .command(`${ep.id}`)
      .argument("<tickers...>", "One or more stock tickers, such as AAPL MSFT (commas work too)")
      .description(`${ep.summary} ${ui.c.dim(`· ${ep.units} unit${ep.units === 1 ? "" : "s"}/ticker`)}`);
    if (ep.aliases?.length) cmd.aliases(ep.aliases);
    if (ep.range) {
      const [a, b] = ep.range.defaultDays;
      const rel = (n: number) => (n === 0 ? "today" : `${n > 0 ? "+" : ""}${n}d`);
      cmd.option("--start <date>", `First day of ${ep.range.meaning}: YYYY-MM-DD, today, or an offset like -30d, -6m, -1y (default: ${rel(a)})`);
      cmd.option("--end <date>", `Last day of ${ep.range.meaning}, same formats (default: ${rel(b)})`);
    }
    for (const p of ep.params ?? []) {
      const opt = new Option(`--${p.name} <${p.int ? "n" : "value"}>`, p.description);
      if (p.choices) opt.choices([...p.choices]);
      cmd.addOption(opt);
    }
    if (ep.id === "financials") cmd.option("--period <period>", "annual, quarterly or all (tables default to annual)");
    cmd.option("-n, --limit <n>", "Rows to show in tables and CSV views");
    cmd.addHelpText("after", `\nExamples:\n${(EXAMPLES[ep.id] ?? []).map((e) => `  $ ${e}`).join("\n")}\n`);
    cmd.action(run((tickers: string[], opts: DataOptions, command: Command) => runEndpoint(ctx, ep, tickers, opts, globals(command))));
  }

  program.commandsGroup("Account and tools:");
  const authCmd = program.command("auth").description("Save, check or remove your API key");
  authCmd
    .command("login")
    .description("Save an API key to your home directory (checks it first: 1 unit)")
    .option("--key-stdin", "Read the key from stdin instead of prompting")
    .option("--no-verify", "Save without checking the key against the API")
    .action(run((opts: { keyStdin?: boolean; verify?: boolean }, command: Command) => auth.login(ctx, opts, globals(command))));
  authCmd
    .command("status")
    .description("Show which key and API address are in use")
    .option("--check", "Also test the key and show units left (1 unit)")
    .action(run((opts: { check?: boolean }, command: Command) => auth.status(ctx, opts, globals(command))));
  authCmd
    .command("logout")
    .description("Remove the saved API key")
    .action(run((_opts: unknown, command: Command) => auth.logout(ctx, globals(command))));

  const hold = program.command("holdings").description("Check a portfolio file; upload for analysis is coming soon");
  hold
    .command("check")
    .argument("<file>", "CSV or JSON file with ticker and shares columns, or - for stdin")
    .description("Read and check a holdings file locally; nothing is sent")
    .action(run((file: string) => holdings.check(ctx, file)));
  hold
    .command("upload")
    .argument("<file>", "CSV or JSON file with ticker and shares columns, or - for stdin")
    .description("Upload holdings for analysis (not in the API yet: checks the file and exits 11)")
    .action(run((file: string, _opts: unknown, command: Command) => holdings.upload(ctx, file, globals(command))));
  hold
    .command("template")
    .description("Print an example holdings CSV")
    .action(run(() => holdings.template(ctx)));

  program
    .command("endpoints")
    .alias("units")
    .description("List the API endpoints and what each costs")
    .action(run(() => endpoints(ctx)));
  program
    .command("api")
    .argument("<path>", "Path under the API base, such as /companies/AAPL/")
    .description("GET any API v1 path and print the answer (for endpoints not wrapped yet)")
    .action(run((path: string, _opts: unknown, command: Command) => api(ctx, path, globals(command))));
  program
    .command("mcp")
    .description("Run an MCP server over stdio so AI agents can use Neuronix as tools")
    .option("--max-units-per-call <n>", "Most units one tool call may cost", "100")
    .option("--budget <n>", "Most units the whole session may spend (default: no limit)")
    .addHelpText(
      "after",
      `\nAdd it to Claude Code:\n  $ claude mcp add neuronix --env NEURONIX_API_KEY=nmx_... -- npx -y neuronix mcp\n`,
    )
    .action(run((opts: McpOptions, command: Command) => startMcp(ctx, globals(command), opts)));
  program
    .command("schema")
    .description("Print a JSON description of every command, option, output and exit code")
    .action(run(() => schema(ctx, program)));

  program.addHelpText("after", AGENT_HELP + "\n" + exitCodeHelp() + "\n");
  return program;
}

function printError(ctx: Ctx, err: CliError, command: string): void {
  if (ctx.ui.format === "table") printErrorHuman(ctx, err);
  else writeJson(ctx, { ok: false, schema_version: 1, command, error: err.toJSON() });
}

/** The command name for error replies: the words before the first option. */
function commandName(argv: string[]): string {
  const words: string[] = [];
  for (const a of argv) {
    if (a.startsWith("-")) break;
    words.push(a);
    if (words.length === 2 || !["auth", "holdings"].includes(words[0]!)) break;
  }
  return words.join(" ") || "neuronix";
}

export interface MainDeps {
  stdout?: WritableLike;
  stderr?: WritableLike;
  stdin?: Ctx["stdin"];
  env?: Record<string, string | undefined>;
  now?: () => Date;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

export async function main(argv: string[], deps: MainDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const streams = { stdout: deps.stdout ?? process.stdout, stderr: deps.stderr ?? process.stderr };
  const ui = createUi(sniffFlags(argv), streams, env);
  const ctx: Ctx = {
    ui,
    env,
    now: deps.now ?? (() => new Date()),
    stdin: deps.stdin ?? process.stdin,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  };
  let exit: number = EXIT.OK;
  const program = buildProgram(ctx, (code) => (exit = code));

  // A bare `neuronix`, perhaps with output flags such as --no-animation, shows the logo.
  const bare = argv.every((a) => a.startsWith("-") && !["-h", "--help", "-V", "--version"].includes(a));
  if (bare && !argv.some((a) => ["-o", "--output", "--api-key", "--api-url", "--timeout", "--retries", "--concurrency", "--max-units"].includes(a.split("=")[0]!))) {
    if (ui.format === "table") {
      await showBanner(ui, VERSION);
      ui.out(`  ${ui.c.bold("Get started")}`);
      ui.out(`    ${gradient(ui, "$")} neuronix auth login        ${ui.c.dim("save your API key")}`);
      ui.out(`    ${gradient(ui, "$")} neuronix quote AAPL MSFT   ${ui.c.dim("latest prices")}`);
      ui.out(`    ${gradient(ui, "$")} neuronix history NVDA      ${ui.c.dim("a year of prices, charted")}`);
      ui.out(`    ${gradient(ui, "$")} neuronix --help            ${ui.c.dim("every command")}`);
      ui.out("");
      return EXIT.OK;
    }
    program.outputHelp();
    return EXIT.OK;
  }

  try {
    await program.parseAsync(argv, { from: "user" });
    return exit;
  } catch (err) {
    if (err instanceof CommanderError) {
      if (err.code === "commander.helpDisplayed" || err.code === "commander.version") return EXIT.OK;
      if (err.code === "commander.help") return err.exitCode === 0 ? EXIT.OK : EXIT.USAGE;
      const message = err.message.replace(/^error:\s*/i, "");
      const usage = new CliError("usage", message.charAt(0).toUpperCase() + message.slice(1), {
        code: err.code.replace(/^commander\./, "").replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase(),
        hint: "Run `neuronix --help`, or `neuronix <command> --help`.",
      });
      printError(ctx, usage, commandName(argv));
      return EXIT.USAGE;
    }
    const e = toCliError(err);
    printError(ctx, e, commandName(argv));
    return e.exitCode;
  }
}
