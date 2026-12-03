/** The logo shown by a bare `neuronix` at a terminal, with a short sweep-in animation. */
import { sleep } from "./spinner.js";
import { gradient, type Ui } from "./ui.js";

const LETTERS: Record<string, string[]> = {
  N: ["███╗   ██╗", "████╗  ██║", "██╔██╗ ██║", "██║╚██╗██║", "██║ ╚████║", "╚═╝  ╚═══╝"],
  E: ["███████╗", "██╔════╝", "█████╗  ", "██╔══╝  ", "███████╗", "╚══════╝"],
  U: ["██╗   ██╗", "██║   ██║", "██║   ██║", "██║   ██║", "╚██████╔╝", " ╚═════╝ "],
  R: ["██████╗ ", "██╔══██╗", "██████╔╝", "██╔══██╗", "██║  ██║", "╚═╝  ╚═╝"],
  O: [" ██████╗ ", "██╔═══██╗", "██║   ██║", "██║   ██║", "╚██████╔╝", " ╚═════╝ "],
  I: ["██╗", "██║", "██║", "██║", "██║", "╚═╝"],
  X: ["██╗  ██╗", "╚██╗██╔╝", " ╚███╔╝ ", " ██╔██╗ ", "██╔╝ ██╗", "╚═╝  ╚═╝"],
};

export function logoLines(word = "NEURONIX"): string[] {
  const rows: string[] = ["", "", "", "", "", ""];
  for (const ch of word) {
    const glyph = LETTERS[ch];
    if (!glyph) continue;
    glyph.forEach((part, i) => (rows[i] += part));
  }
  return rows;
}

const TAGLINE = "M E T R I C S  ·  stock intelligence in your terminal";

export async function showBanner(ui: Ui, version: string): Promise<void> {
  const rows = logoLines();
  const wide = ui.width >= rows[0]!.length + 4;
  if (!wide) {
    ui.out("");
    ui.out("  " + gradient(ui, "◆ NEURONIX METRICS") + ui.c.dim(`  v${version}`));
    ui.out("");
    return;
  }
  const width = [...rows[0]!].length;
  if (ui.animate) {
    // Sweep the logo in from the left, then let the gradient settle.
    const steps = 14;
    ui.stderr.write("\x1b[?25l");
    for (let s = 1; s <= steps; s++) {
      const cut = Math.round((s / steps) * width);
      const frame = rows.map((r) => "  " + gradient(ui, [...r].slice(0, cut).join(""), (steps - s) / steps / 3));
      ui.stdout.write((s > 1 ? `\x1b[${rows.length}A` : "") + frame.map((l) => `\x1b[2K${l}`).join("\n") + "\n");
      await sleep(22);
    }
    ui.stderr.write("\x1b[?25h");
  } else {
    for (const r of rows) ui.out("  " + gradient(ui, r));
  }
  ui.out("  " + ui.c.dim(TAGLINE) + ui.c.dim(`  ·  v${version}`));
  ui.out("");
}
