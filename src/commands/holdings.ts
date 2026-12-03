/**
 * `neuronix holdings`: check a portfolio file now; upload it for analysis once
 * the Neuronix API supports it. Nothing is sent anywhere today.
 */
import { readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { CliError, EXIT, type ExitCode } from "../api/errors.js";
import { writeJson, type Ctx, type GlobalFlags } from "../context.js";
import { parseHoldings, TEMPLATE_CSV, MAX_BYTES, type Holdings } from "../holdings.js";
import { renderTable } from "../output/table.js";
import { gradient } from "../output/ui.js";
import { cellFor, formatNumber } from "../output/values.js";

async function readInput(ctx: Ctx, file: string): Promise<{ text: string; source: string; kind?: "csv" | "json" }> {
  if (file === "-") {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of ctx.stdin) {
      const b = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
      size += b.length;
      if (size > MAX_BYTES) throw new CliError("usage", "The holdings on stdin are too large.", { code: "HOLDINGS_TOO_LARGE" });
      chunks.push(b);
    }
    return { text: Buffer.concat(chunks).toString("utf8"), source: "stdin" };
  }
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    throw new CliError("usage", `Cannot read ${file}.`, { code: "FILE_NOT_FOUND" });
  }
  if (size > MAX_BYTES) throw new CliError("usage", `${file} is larger than ${MAX_BYTES / 1024 / 1024} MB.`, { code: "HOLDINGS_TOO_LARGE" });
  const ext = extname(file).toLowerCase();
  const kind = ext === ".json" ? "json" : ext === ".csv" || ext === ".tsv" || ext === ".txt" ? "csv" : undefined;
  return { text: readFileSync(file, "utf8"), source: file, ...(kind ? { kind } : {}) };
}

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function summary(h: Holdings) {
  const costed = h.positions.filter((p) => p.cost_basis !== undefined);
  const invested = costed.reduce((sum, p) => sum + p.shares * p.cost_basis!, 0);
  return { positions: h.positions.length, merged_rows: h.merged, invested: costed.length ? invested : null };
}

function showHuman(ctx: Ctx, h: Holdings): void {
  const { ui } = ctx;
  const s = summary(h);
  ui.out(`${gradient(ui, "◆")} ${ui.c.bold("Holdings")} ${ui.c.dim(`· ${s.positions} positions${s.merged_rows ? ` · ${s.merged_rows} duplicate row${s.merged_rows === 1 ? "" : "s"} merged` : ""}`)}`);
  const total = s.invested ?? 0;
  ui.out(
    renderTable(ui, {
      columns: [
        { header: "Ticker" },
        { header: "Shares", align: "right" },
        { header: "Avg cost", align: "right" },
        { header: "Cost value", align: "right" },
        { header: "Weight", align: "right" },
        { header: "", min: 10 },
      ],
      rows: h.positions.map((p) => {
        const value = p.cost_basis !== undefined ? p.shares * p.cost_basis : undefined;
        const weight = value !== undefined && total > 0 ? value / total : undefined;
        const bar = weight !== undefined && weight > 0 ? "█".repeat(Math.max(1, Math.round(weight * 10))) : "";
        return [
          { text: p.ticker, style: ui.c.bold },
          cellFor(ui, "shares", p.shares),
          p.cost_basis !== undefined ? { text: `${formatNumber(p.cost_basis)}${p.currency ? ` ${p.currency}` : ""}`, align: "right" } : cellFor(ui, "", null),
          value !== undefined ? { text: money(value), align: "right" } : cellFor(ui, "", null),
          weight !== undefined ? { text: `${(weight * 100).toFixed(1)}%`, align: "right" } : cellFor(ui, "", null),
          { text: bar, style: ui.c.cyan },
        ];
      }),
    }),
  );
  if (s.invested !== null) ui.out(ui.c.dim(`  Invested at cost: ${money(s.invested)}`));
  for (const w of h.warnings.slice(0, 20)) ui.err(ui.c.yellow(`  ▲ ${w}`));
  if (h.warnings.length > 20) ui.err(ui.c.yellow(`  ▲ … ${h.warnings.length - 20} more warnings`));
}

export async function check(ctx: Ctx, file: string): Promise<ExitCode> {
  const input = await readInput(ctx, file);
  const h = parseHoldings(input.text, input.source, input.kind);
  if (ctx.ui.format === "table") {
    showHuman(ctx, h);
    ctx.ui.out(`${ctx.ui.c.green("✔")} The file is valid.`);
  } else {
    writeJson(ctx, { ok: true, schema_version: 1, command: "holdings check", holdings: h.positions, summary: summary(h), warnings: h.warnings });
  }
  return EXIT.OK;
}

const NOT_YET = new CliError("not-available", "Holdings analysis is not in the Neuronix Metrics API yet. Nothing was uploaded.", {
  code: "FEATURE_NOT_AVAILABLE",
  hint: "Your file was checked and is ready. This command will upload it once the API supports holdings.",
});

export async function upload(ctx: Ctx, file: string, flags: GlobalFlags): Promise<ExitCode> {
  const input = await readInput(ctx, file);
  const h = parseHoldings(input.text, input.source, input.kind);
  const { ui } = ctx;
  if (ui.format === "table") {
    showHuman(ctx, h);
    ui.out("");
    if (flags.dryRun) ui.out(`${ui.c.cyan("◇")} Dry run: the file is valid; nothing would be sent.`);
    else {
      ui.err(`${ui.c.yellow("◇")} ${ui.c.bold(NOT_YET.message)}`);
      ui.err(`  ${ui.c.dim(NOT_YET.opts.hint!)}`);
    }
  } else {
    writeJson(ctx, {
      ok: !!flags.dryRun,
      schema_version: 1,
      command: "holdings upload",
      dry_run: !!flags.dryRun,
      holdings: h.positions,
      summary: summary(h),
      warnings: h.warnings,
      ...(flags.dryRun ? {} : { error: NOT_YET.toJSON() }),
    });
  }
  return flags.dryRun ? EXIT.OK : EXIT.NOT_AVAILABLE;
}

export function template(ctx: Ctx): ExitCode {
  ctx.ui.stdout.write(TEMPLATE_CSV);
  return EXIT.OK;
}
