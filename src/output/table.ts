/**
 * Rounded box tables that fit the terminal width. Cells carry plain text and
 * an optional style, so long values are cut before colour is added.
 */
import { padTo, truncate, visibleWidth, type Ui } from "./ui.js";

export interface Cell {
  text: string;
  style?: (s: string) => string;
  align?: "left" | "right";
}

export interface Column {
  header: string;
  align?: "left" | "right";
  /** Never narrower than this when the table has to shrink. */
  min?: number;
}

export interface TableSpec {
  columns: Column[];
  rows: Cell[][];
  title?: string;
}

const MIN_COL = 4;

/** Shrinks the widest columns until the table fits. */
export function fitWidths(natural: number[], mins: number[], available: number): number[] {
  const widths = [...natural];
  let total = widths.reduce((a, b) => a + b, 0);
  while (total > available) {
    let widest = -1;
    for (let i = 0; i < widths.length; i++) {
      if (widths[i]! > (mins[i] ?? MIN_COL) && (widest < 0 || widths[i]! > widths[widest]!)) widest = i;
    }
    if (widest < 0) break;
    widths[widest]!--;
    total--;
  }
  return widths;
}

export function renderTable(ui: Ui, spec: TableSpec): string {
  const { c } = ui;
  const cols = spec.columns;
  const border = (s: string) => c.dim(s);
  const natural = cols.map((col, i) =>
    Math.max(visibleWidth(col.header), ...spec.rows.map((r) => visibleWidth(r[i]?.text ?? ""))),
  );
  // Each column has one space of padding on both sides plus one border.
  const overhead = cols.length * 3 + 1;
  const widths = fitWidths(
    natural,
    cols.map((col, i) => Math.min(col.min ?? Math.min(visibleWidth(col.header), 12), natural[i]!)),
    ui.width - overhead,
  );

  const line = (l: string, m: string, r: string) => border(l + widths.map((w) => "─".repeat(w + 2)).join(m) + r);
  const row = (cells: string[]) => border("│") + cells.map((s) => ` ${s} `).join(border("│")) + border("│");

  const out: string[] = [];
  if (spec.title) out.push(" " + spec.title);
  out.push(line("╭", "┬", "╮"));
  out.push(row(cols.map((col, i) => padTo(c.bold(c.cyan(truncate(col.header, widths[i]!))), widths[i]!, col.align))));
  out.push(line("├", "┼", "┤"));
  for (const r of spec.rows) {
    out.push(
      row(
        cols.map((col, i) => {
          const cell = r[i] ?? { text: "" };
          const text = truncate(cell.text, widths[i]!);
          return padTo(cell.style ? cell.style(text) : text, widths[i]!, cell.align ?? col.align);
        }),
      ),
    );
  }
  out.push(line("╰", "┴", "╯"));
  return out.join("\n");
}

/** A two-column field/value card. */
export function renderCard(ui: Ui, title: string | undefined, entries: [string, Cell][]): string {
  return renderTable(ui, {
    title,
    columns: [{ header: "Field", min: 10 }, { header: "Value", min: 12 }],
    rows: entries.map(([k, v]) => [{ text: k, style: ui.c.dim }, v]),
  });
}
