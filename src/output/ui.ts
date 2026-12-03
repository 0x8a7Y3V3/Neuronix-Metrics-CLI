/**
 * Output mode. People at a terminal get colour, spinners and tables; pipes,
 * scripts and AI agents get plain JSON with no animation and no colour.
 */
import pc from "picocolors";

export type Format = "table" | "json" | "jsonl" | "csv";
export const FORMATS: readonly Format[] = ["table", "json", "jsonl", "csv"];

export type Colors = ReturnType<typeof pc.createColors>;

export interface WritableLike {
  write(chunk: string): unknown;
  isTTY?: boolean;
  columns?: number;
}

export interface Ui {
  format: Format;
  c: Colors;
  color: boolean;
  /** 24-bit colour is safe to use. */
  truecolor: boolean;
  /** Spinners and the banner animation may run (on stderr). */
  animate: boolean;
  quiet: boolean;
  width: number;
  stdout: WritableLike;
  stderr: WritableLike;
  out(line?: string): void;
  err(line?: string): void;
}

export interface UiFlags {
  json?: boolean;
  output?: string;
  color?: boolean;
  animation?: boolean;
  quiet?: boolean;
}

type Env = Record<string, string | undefined>;

export function pickFormat(flags: UiFlags, stdoutTTY: boolean, env: Env): Format {
  if (flags.json) return "json";
  const wanted = (flags.output ?? env.NEURONIX_OUTPUT ?? "auto").toLowerCase();
  if (wanted === "auto") return stdoutTTY ? "table" : "json";
  if ((FORMATS as readonly string[]).includes(wanted)) return wanted as Format;
  return stdoutTTY ? "table" : "json";
}

export function createUi(
  flags: UiFlags,
  streams: { stdout: WritableLike; stderr: WritableLike } = { stdout: process.stdout, stderr: process.stderr },
  env: Env = process.env,
): Ui {
  const stdoutTTY = !!streams.stdout.isTTY;
  const stderrTTY = !!streams.stderr.isTTY;
  const format = pickFormat(flags, stdoutTTY, env);
  const dumb = env.TERM === "dumb";
  const forced = env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0";
  const color =
    format === "table" && flags.color !== false && !("NO_COLOR" in env && env.NO_COLOR !== "") && !dumb && (forced || stdoutTTY);
  const animate =
    format === "table" &&
    flags.animation !== false &&
    !flags.quiet &&
    stderrTTY &&
    !dumb &&
    !env.CI &&
    env.NEURONIX_NO_ANIMATION === undefined;
  const truecolor = color && /truecolor|24bit/i.test(env.COLORTERM ?? "");
  const width = Math.max(40, Math.min(streams.stdout.columns ?? Number(env.COLUMNS) ?? 100, 200) || 100);

  return {
    format,
    c: pc.createColors(color),
    color,
    truecolor,
    animate,
    quiet: !!flags.quiet,
    width,
    stdout: streams.stdout,
    stderr: streams.stderr,
    out: (line = "") => void streams.stdout.write(line + "\n"),
    err: (line = "") => void streams.stderr.write(line + "\n"),
  };
}

/** Reads the output flags from raw argv, before the command line is parsed, so early errors use the right format. */
export function sniffFlags(argv: string[]): UiFlags {
  const flags: UiFlags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") break;
    if (a === "--json") flags.json = true;
    else if (a === "--no-color") flags.color = false;
    else if (a === "--no-animation") flags.animation = false;
    else if (a === "-q" || a === "--quiet") flags.quiet = true;
    else if (a === "-o" || a === "--output") flags.output = argv[i + 1];
    else if (a.startsWith("--output=")) flags.output = a.slice("--output=".length);
  }
  return flags;
}

// ---- text helpers ----

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, "");
}

/** Display width; counts code points, which is right for the characters the CLI prints. */
export function visibleWidth(s: string): number {
  return [...stripAnsi(s)].length;
}

export function truncate(s: string, max: number): string {
  const chars = [...s];
  if (chars.length <= max) return s;
  if (max <= 1) return chars.slice(0, max).join("");
  return chars.slice(0, max - 1).join("") + "…";
}

export function padTo(s: string, width: number, align: "left" | "right" = "left"): string {
  const gap = Math.max(0, width - visibleWidth(s));
  return align === "right" ? " ".repeat(gap) + s : s + " ".repeat(gap);
}

// ---- brand colours ----

export type Rgb = [number, number, number];
export const BRAND: Rgb[] = [
  [34, 211, 238], // cyan
  [129, 140, 248], // indigo
  [192, 132, 252], // violet
  [244, 114, 182], // pink
];

export function mix(stops: Rgb[], t: number): Rgb {
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(Math.floor(x), stops.length - 2);
  const f = x - i;
  const a = stops[i]!;
  const b = stops[i + 1]!;
  return [0, 1, 2].map((k) => Math.round(a[k]! + (b[k]! - a[k]!) * f)) as Rgb;
}

/** Colours text along the brand gradient; falls back to plain colours without 24-bit support. */
export function gradient(ui: Ui, text: string, offset = 0): string {
  if (!ui.color) return text;
  const chars = [...text];
  if (!ui.truecolor) {
    const third = chars.length / 3;
    return chars.map((ch, i) => (i < third ? ui.c.cyan(ch) : i < 2 * third ? ui.c.blue(ch) : ui.c.magenta(ch))).join("");
  }
  const n = Math.max(1, chars.length - 1);
  return (
    chars
      .map((ch, i) => {
        if (ch === " ") return ch;
        const [r, g, b] = mix(BRAND, ((i / n + offset) % 1 + 1) % 1);
        return `\x1b[38;2;${r};${g};${b}m${ch}`;
      })
      .join("") + "\x1b[39m"
  );
}

export function rgb(ui: Ui, color: Rgb, text: string): string {
  if (!ui.color) return text;
  if (!ui.truecolor) return ui.c.cyan(text);
  return `\x1b[38;2;${color[0]};${color[1]};${color[2]}m${text}\x1b[39m`;
}
