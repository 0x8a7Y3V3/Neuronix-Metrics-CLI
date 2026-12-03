/** Terminal charts: sparklines, an area chart and a gauge. */
import { padTo, type Ui } from "./ui.js";

const BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
const EIGHTHS = [" ", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

/** Averages values into at most `width` buckets. */
export function resample(values: number[], width: number): number[] {
  if (values.length <= width) return values;
  const out: number[] = [];
  for (let i = 0; i < width; i++) {
    const from = Math.floor((i * values.length) / width);
    const to = Math.max(from + 1, Math.floor(((i + 1) * values.length) / width));
    const slice = values.slice(from, to);
    out.push(slice.reduce((a, b) => a + b, 0) / slice.length);
  }
  return out;
}

export function sparkline(values: number[], width = 30): string {
  const v = resample(values.filter(Number.isFinite), width);
  if (v.length === 0) return "";
  const min = Math.min(...v);
  const max = Math.max(...v);
  const span = max - min || 1;
  return v.map((x) => BLOCKS[Math.min(7, Math.floor(((x - min) / span) * 7.999))]!).join("");
}

/**
 * A filled area chart with a price axis on the left, drawn with eighth
 * blocks so the line looks smooth at small heights.
 */
export function areaChart(
  ui: Ui,
  values: number[],
  opts: { height?: number; width?: number; format?: (n: number) => string } = {},
): string[] {
  const height = opts.height ?? 8;
  const fmt = opts.format ?? ((n: number) => n.toFixed(2));
  const clean = values.filter(Number.isFinite);
  if (clean.length < 2) return [];
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const labelW = Math.max(fmt(min).length, fmt(max).length);
  const width = Math.max(10, (opts.width ?? ui.width) - labelW - 3);
  // Short series are stretched so the chart is not a thin strip.
  const stretch = Math.max(1, Math.min(6, Math.floor(width / clean.length)));
  const v = stretch > 1 ? clean.flatMap((x) => Array<number>(stretch).fill(x)) : resample(clean, width);
  const span = max - min || 1;
  const up = clean[clean.length - 1]! >= clean[0]!;
  const paint = up ? ui.c.green : ui.c.red;
  // Height of each column in eighths of a row; at least one eighth so the floor is visible.
  const levels = v.map((x) => Math.max(1, Math.round(((x - min) / span) * (height * 8 - 1)) + 1));
  const lines: string[] = [];
  for (let row = height - 1; row >= 0; row--) {
    const label = row === height - 1 ? fmt(max) : row === 0 ? fmt(min) : "";
    const cells = levels
      .map((lv) => {
        const fill = Math.max(0, Math.min(8, lv - row * 8));
        return EIGHTHS[fill]!;
      })
      .join("");
    lines.push(`${ui.c.dim(padTo(label, labelW, "right"))} ${ui.c.dim("┤")}${paint(cells)}`);
  }
  return lines;
}

/** A horizontal gauge for a value between lo and hi, such as a sentiment score. */
export function gauge(ui: Ui, value: number, lo = -1, hi = 1, width = 20): string {
  const t = Math.max(0, Math.min(1, (value - lo) / (hi - lo || 1)));
  const filled = Math.round(t * width);
  const mid = (lo + hi) / 2;
  const paint = value > mid ? ui.c.green : value < mid ? ui.c.red : ui.c.yellow;
  return ui.c.dim("▕") + paint("█".repeat(filled)) + ui.c.dim("░".repeat(width - filled)) + ui.c.dim("▏");
}
