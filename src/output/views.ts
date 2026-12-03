/**
 * Views for the score and forecast answers, whose useful parts sit in nested
 * lists (score sections; forecast model points), not at the top level.
 */
import { areaChart, gauge } from "./charts.js";
import { renderTable, type Cell } from "./table.js";
import { gradient, type Ui } from "./ui.js";
import { cellFor, Formatted, formatNumber, isObject, type Row } from "./values.js";

type Obj = Record<string, unknown>;

const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObject) : []);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function heading(ui: Ui, ticker: string, what: string, extra = ""): string {
  return `${gradient(ui, "◆")} ${ui.c.bold(ticker)} ${ui.c.dim("·")} ${what}${extra ? ui.c.dim("  " + extra) : ""}`;
}

/** Scores may be 0–1 or 0–100; pick the gauge scale from the values seen. */
function scoreScale(values: number[]): number {
  return values.some((v) => v > 1) ? 100 : 1;
}

// ---- score ----

export function scoreView(ui: Ui, ticker: string, data: unknown): string[] {
  if (!isObject(data)) return [heading(ui, ticker, "Neuronix score"), ui.c.dim("  No score in the answer.")];
  const sections = objects(data.sections);
  const overall = num(data.score);
  const scale = scoreScale([overall ?? 0, ...sections.map((s) => num(s.score) ?? 0)]);
  const out: string[] = [];
  const facts = [str(data.status), num(data.confidence) !== undefined ? `confidence ${formatNumber(num(data.confidence)!)}` : undefined, num(data.coverage) !== undefined ? `coverage ${formatNumber(num(data.coverage)!)}` : undefined]
    .filter(Boolean)
    .join(" · ");
  out.push(heading(ui, ticker, "Neuronix score", facts));
  if (overall !== undefined) {
    out.push(`  ${ui.c.bold(formatNumber(overall).padStart(6))} ${gauge(ui, overall, 0, scale, 30)} ${str(data.label) ? ui.c.bold(str(data.label)!) : ""}`);
  } else {
    out.push(`  ${ui.c.yellow("No overall score")}${str(data.status) ? ui.c.dim(` (${str(data.status)})`) : ""}`);
  }
  if (sections.length) {
    out.push(
      renderTable(ui, {
        columns: [
          { header: "Section", min: 12 },
          { header: "Score", align: "right" },
          { header: "", min: 12 },
          { header: "Label" },
          { header: "Weight", align: "right" },
          { header: "Contribution", align: "right" },
          { header: "Status" },
        ],
        rows: sections.map((s): Cell[] => {
          const score = num(s.score);
          return [
            { text: str(s.label) ?? str(s.section) ?? "—" },
            score !== undefined ? { text: formatNumber(score), align: "right" } : cellFor(ui, "", null),
            { text: score !== undefined ? gaugeText(score, scale, 12) : "", style: score === undefined ? undefined : score / scale >= 0.5 ? ui.c.green : ui.c.red },
            cellFor(ui, "label", s.score_label),
            cellFor(ui, "weight", num(s.effective_weight) ?? num(s.weight)),
            cellFor(ui, "contribution", s.contribution),
            { text: str(s.status) ?? "", style: s.status === "ok" || s.status === "available" ? ui.c.dim : ui.c.yellow },
          ];
        }),
      }),
    );
  }
  const missing = Array.isArray(data.unavailable_sections) ? data.unavailable_sections.filter((x) => typeof x === "string") : [];
  if (missing.length) out.push(ui.c.dim(`  Not available: ${missing.join(", ")}`));
  out.push(ui.c.dim("  Each section's components (metrics, benchmarks, impact) are in --json."));
  return out;
}

function gaugeText(value: number, scale: number, width: number): string {
  const filled = Math.round(Math.max(0, Math.min(1, value / scale)) * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

/** CSV: one row for the overall score, then one per section. */
export function scoreRows(data: unknown): Row[] {
  if (!isObject(data)) return [];
  const rows: Row[] = [
    new Map<string, unknown>([
      ["section", "overall"],
      ["label", "Overall"],
      ["score", data.score],
      ["score_label", data.label],
      ["status", data.status],
      ["confidence", data.confidence],
      ["coverage", data.coverage],
      ["weight", null],
      ["effective_weight", null],
      ["contribution", null],
    ]),
  ];
  for (const s of objects(data.sections)) {
    rows.push(
      new Map<string, unknown>([
        ["section", s.section],
        ["label", s.label],
        ["score", s.score],
        ["score_label", s.score_label],
        ["status", s.status],
        ["confidence", s.confidence],
        ["coverage", s.coverage],
        ["weight", s.weight],
        ["effective_weight", s.effective_weight],
        ["contribution", s.contribution],
      ]),
    );
  }
  return rows;
}

// ---- forecast ----

interface Series {
  name: string;
  points: Map<string, number>;
}

function pointsOf(list: unknown, key = "value"): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of objects(list)) {
    const v = num(p[key]);
    if (typeof p.date === "string" && v !== undefined) m.set(p.date, v);
  }
  return m;
}

/** Every dated series in a forecast answer: each model, the band, then the risk lists. */
export function forecastSeries(data: unknown): { models: Series[]; unavailable: { key: string; error?: string }[]; extra: Series[] } {
  const models: Series[] = [];
  const unavailable: { key: string; error?: string }[] = [];
  const extra: Series[] = [];
  if (!isObject(data)) return { models, unavailable, extra };
  for (const m of objects(data.models)) {
    const key = str(m.key) ?? "model";
    const points = pointsOf(m.points);
    if (m.available === false || points.size === 0) {
      const u: { key: string; error?: string } = { key };
      if (str(m.error)) u.error = str(m.error)!;
      unavailable.push(u);
    } else models.push({ name: key, points });
  }
  const band = objects(data.monte_carlo_band);
  if (band.length) {
    extra.push({ name: "band_lower", points: pointsOf(band, "lower") });
    extra.push({ name: "band_upper", points: pointsOf(band, "upper") });
  }
  for (const [k, v] of Object.entries(data)) {
    if (k === "models" || k === "monte_carlo_band" || k === "risk_metrics" || !Array.isArray(v)) continue;
    const points = pointsOf(v);
    if (points.size) extra.push({ name: k, points });
  }
  return { models, unavailable, extra };
}

export function forecastView(ui: Ui, ticker: string, data: unknown, limit = 15): string[] {
  const out: string[] = [];
  const d = isObject(data) ? data : {};
  const span = [str(d.requested_start), str(d.requested_end)].every(Boolean) ? `history ${d.requested_start} → ${d.requested_end}` : "";
  const horizon = num(d.horizon_days) !== undefined ? `${d.horizon_days} days ahead` : "";
  out.push(heading(ui, ticker, "price forecast", [span, horizon].filter(Boolean).join(" · ")));
  const { models, unavailable, extra } = forecastSeries(data);
  if (models.length === 0) out.push(ui.c.yellow("  No model produced a forecast."));
  else {
    const first = models[0]!;
    const dates = [...first.points.keys()].sort();
    out.push(...areaChart(ui, dates.map((dt) => first.points.get(dt)!), { height: 6, width: Math.min(ui.width, 100) - 2 }).map((l) => "  " + l));
    out.push(ui.c.dim(`  chart: ${first.name}`));
    const lower = extra.find((s) => s.name === "band_lower");
    const upper = extra.find((s) => s.name === "band_upper");
    const allDates = [...new Set(models.flatMap((m) => [...m.points.keys()]))].sort();
    const shown = allDates.slice(0, limit);
    const cols = [...models, ...(lower && upper ? [lower, upper] : [])];
    out.push(
      renderTable(ui, {
        columns: [{ header: "date" }, ...cols.map((s) => ({ header: s.name, align: "right" as const, min: 8 }))],
        rows: shown.map((dt) => [{ text: dt }, ...cols.map((s) => cellFor(ui, "value", s.points.get(dt) ?? null))]),
      }),
    );
    if (allDates.length > shown.length) out.push(ui.c.dim(`  … ${allDates.length - shown.length} more days · use --limit, --json or -o csv`));
  }
  for (const u of unavailable) out.push(`  ${ui.c.yellow("✗")} ${u.key}${u.error ? ui.c.dim(`  ${u.error}`) : ui.c.dim("  not available")}`);
  const risks = objects(d.risk_metrics);
  if (risks.length) {
    out.push(
      renderTable(ui, {
        title: ui.c.bold("Risk"),
        columns: [{ header: "Metric", min: 12 }, { header: "Value", align: "right" }],
        rows: risks.map((r) => [{ text: str(r.key) ?? "—", style: ui.c.dim }, { text: formatValue(r.value, str(r.format)), align: "right" }]),
      }),
    );
  }
  return out;
}

/** CSV: long format, one row per series and date. */
export function forecastRows(data: unknown, limit?: number): Row[] {
  const { models, extra } = forecastSeries(data);
  const rows: Row[] = [];
  for (const s of [...models, ...extra]) {
    const dates = [...s.points.keys()].sort();
    for (const dt of limit ? dates.slice(0, limit) : dates) {
      rows.push(new Map<string, unknown>([["series", s.name], ["date", dt], ["value", s.points.get(dt)]]));
    }
  }
  return rows;
}

/** Formats a value by the API's format hint (see Formatted). */
export function formatValue(value: unknown, format?: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return value === null || value === undefined ? "—" : String(value);
  return format ? new Formatted(value, format).display() : formatNumber(value);
}
