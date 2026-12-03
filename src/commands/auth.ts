/** `neuronix auth login | status | logout`: keeping the API key in the home directory. */
import { CliError, EXIT, toCliError, type ExitCode } from "../api/errors.js";
import { CONNECTION_CHECK_PATH } from "../api/endpoints.js";
import {
  looksLikeKey,
  maskKey,
  missingKeyError,
  readConfigFile,
  removeConfigKey,
  writeConfigFile,
} from "../config.js";
import { makeClient, settings, writeJson, type Ctx, type GlobalFlags } from "../context.js";
import { Spinner } from "../output/spinner.js";
import { usageLine } from "../output/render.js";
import { gradient } from "../output/ui.js";

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

/** Asks for the key without echoing it, showing a dot per character. */
function promptHidden(ctx: Ctx, question: string): Promise<string> {
  const { stdin, ui } = ctx;
  return new Promise((resolve, reject) => {
    ui.stderr.write(question);
    let value = "";
    stdin.setRawMode?.(true);
    stdin.resume();
    (stdin as NodeJS.ReadStream).setEncoding?.("utf8");
    const done = (err?: Error) => {
      stdin.setRawMode?.(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      ui.stderr.write("\n");
      if (err) reject(err);
      else resolve(value.trim());
    };
    const onData = (chunk: string | Buffer) => {
      for (const ch of String(chunk)) {
        if (ch === "\r" || ch === "\n") return done();
        if (ch === "\u0003") return done(new CliError("usage", "Cancelled.", { code: "CANCELLED" }));
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            ui.stderr.write("\b \b");
          }
        } else if (ch >= " ") {
          value += ch;
          ui.stderr.write(ui.c.cyan("•"));
        }
      }
    };
    stdin.on("data", onData);
  });
}

export async function login(ctx: Ctx, opts: { keyStdin?: boolean; verify?: boolean }, flags: GlobalFlags): Promise<ExitCode> {
  const { ui } = ctx;
  const cfg = settings(ctx, flags);
  let key = flags.apiKey?.trim() ?? "";
  if (!key) {
    if (opts.keyStdin || !ctx.stdin.isTTY) key = (await readAll(ctx.stdin)).trim();
    else {
      if (ui.format === "table") {
        ui.err(`${gradient(ui, "◆")} ${ui.c.bold("Connect Neuronix Metrics")}`);
        ui.err(ui.c.dim("  Paste your API key (nmx_…). It is stored in your home directory, readable only by you."));
      }
      key = await promptHidden(ctx, "  API key: ");
    }
  }
  if (!key) throw missingKeyError();
  if (!looksLikeKey(key)) {
    throw new CliError("usage", "That does not look like a Neuronix API key.", {
      code: "API_KEY_FORMAT",
      hint: "Keys look like nmx_<12 hex characters>_<secret>.",
    });
  }

  let quota: { units_charged: number; quota_remaining?: number; quota_reset?: string } | undefined;
  if (opts.verify !== false) {
    const spinner = new Spinner(ui).start(`Checking the key ${ui.c.dim("· 1 unit")}`);
    try {
      const client = makeClient(ctx, { ...flags, apiKey: key });
      const res = await client.get(CONNECTION_CHECK_PATH);
      quota = { units_charged: res.usage.unitsCharged ?? 1 };
      if (res.usage.quotaRemaining !== undefined) quota.quota_remaining = res.usage.quotaRemaining;
      if (res.usage.quotaReset) quota.quota_reset = res.usage.quotaReset;
      spinner.succeed("Key accepted");
    } catch (err) {
      spinner.stop();
      throw toCliError(err);
    }
  }

  const file = readConfigFile(cfg.configPath);
  writeConfigFile(cfg.configPath, { ...file, api_key: key });

  if (ui.format === "table") {
    ui.out(`${ui.c.green("✔")} Saved ${ui.c.bold(maskKey(key))} to ${ui.c.dim(cfg.configPath)}`);
    if (ctx.env.NEURONIX_API_KEY) ui.out(ui.c.yellow("  Note: NEURONIX_API_KEY is set and takes precedence over the saved key."));
    if (quota && !ui.quiet) ui.out(usageLine(ui, quota));
  } else {
    writeJson(ctx, {
      ok: true,
      schema_version: 1,
      command: "auth login",
      key: maskKey(key),
      config_path: cfg.configPath,
      verified: opts.verify !== false,
      ...(quota ? { usage: quota } : {}),
    });
  }
  return EXIT.OK;
}

export async function status(ctx: Ctx, opts: { check?: boolean }, flags: GlobalFlags): Promise<ExitCode> {
  const { ui } = ctx;
  const cfg = settings(ctx, flags);
  const sourceText = { flag: "--api-key flag", env: "NEURONIX_API_KEY", config: "config file" } as const;
  let check: { ok: boolean; usage?: { units_charged: number; quota_remaining?: number; quota_reset?: string }; error?: CliError } | undefined;

  if (opts.check) {
    if (!cfg.apiKey) throw missingKeyError();
    const spinner = new Spinner(ui).start(`Checking the key ${ui.c.dim("· 1 unit")}`);
    try {
      const res = await makeClient(ctx, flags).get(CONNECTION_CHECK_PATH);
      const usage: { units_charged: number; quota_remaining?: number; quota_reset?: string } = { units_charged: res.usage.unitsCharged ?? 1 };
      if (res.usage.quotaRemaining !== undefined) usage.quota_remaining = res.usage.quotaRemaining;
      if (res.usage.quotaReset) usage.quota_reset = res.usage.quotaReset;
      check = { ok: true, usage };
      spinner.succeed("Key accepted");
    } catch (err) {
      spinner.stop();
      check = { ok: false, error: toCliError(err) };
    }
  }

  if (ui.format === "table") {
    const row = (k: string, v: string) => ui.out(`  ${ui.c.dim(k.padEnd(10))}${v}`);
    ui.out(`${gradient(ui, "◆")} ${ui.c.bold("Neuronix CLI auth")}`);
    row("key", cfg.apiKey ? `${ui.c.bold(maskKey(cfg.apiKey))} ${ui.c.dim(`from ${sourceText[cfg.keySource!]}`)}` : ui.c.yellow("none"));
    row("api", `${cfg.apiUrl}${cfg.apiUrlSource === "default" ? "" : ui.c.dim(` (from ${cfg.apiUrlSource})`)}`);
    row("config", ui.c.dim(cfg.configPath));
    if (check?.ok && check.usage) row("quota", check.usage.quota_remaining !== undefined ? `${check.usage.quota_remaining.toLocaleString("en-US")} units left${check.usage.quota_reset ? ui.c.dim(` · resets ${check.usage.quota_reset.slice(0, 10)}`) : ""}` : ui.c.dim("not reported"));
    if (check && !check.ok) row("check", ui.c.red(`✖ ${check.error!.message}`));
    if (!cfg.apiKey) ui.out(ui.c.dim("\n  Run `neuronix auth login`, or set NEURONIX_API_KEY."));
  } else {
    writeJson(ctx, {
      ok: !!cfg.apiKey && (check?.ok ?? true),
      schema_version: 1,
      command: "auth status",
      authenticated: !!cfg.apiKey,
      key: cfg.apiKey ? maskKey(cfg.apiKey) : null,
      key_source: cfg.keySource ?? null,
      api_url: cfg.apiUrl,
      config_path: cfg.configPath,
      ...(check ? { check: { ok: check.ok, ...(check.usage ? { usage: check.usage } : {}), ...(check.error ? { error: check.error.toJSON() } : {}) } } : {}),
    });
  }
  if (check && !check.ok) return check.error!.exitCode;
  return cfg.apiKey ? EXIT.OK : EXIT.AUTH;
}

export function logout(ctx: Ctx, flags: GlobalFlags): ExitCode {
  const { ui } = ctx;
  const cfg = settings(ctx, flags);
  const removed = removeConfigKey(cfg.configPath);
  if (ui.format === "table") {
    ui.out(removed ? `${ui.c.green("✔")} Removed the saved key from ${ui.c.dim(cfg.configPath)}` : ui.c.dim("No saved key to remove."));
    if (ctx.env.NEURONIX_API_KEY) ui.out(ui.c.yellow("  NEURONIX_API_KEY is still set in your environment."));
  } else {
    writeJson(ctx, { ok: true, schema_version: 1, command: "auth logout", removed, config_path: cfg.configPath });
  }
  return EXIT.OK;
}
