/**
 * A spinner on stderr that shimmers through the brand colours. It does
 * nothing when animation is off, so agents and pipes never see it.
 */
import { BRAND, mix, rgb, type Ui } from "./ui.js";

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const INTERVAL_MS = 80;
const HIDE = "\x1b[?25l";
const SHOW = "\x1b[?25h";
const CLEAR = "\r\x1b[2K";

export class Spinner {
  private timer: NodeJS.Timeout | undefined;
  private frame = 0;
  private text = "";
  private readonly restore = () => this.ui.stderr.write(SHOW);

  constructor(private readonly ui: Ui) {}

  get active(): boolean {
    return this.timer !== undefined;
  }

  start(text: string): this {
    this.text = text;
    if (!this.ui.animate || this.timer) return this;
    this.ui.stderr.write(HIDE);
    process.once("exit", this.restore);
    this.render();
    this.timer = setInterval(() => this.render(), INTERVAL_MS);
    this.timer.unref();
    return this;
  }

  update(text: string): void {
    this.text = text;
  }

  private render(): void {
    const glyph = rgb(this.ui, mix(BRAND, (this.frame % 30) / 29), FRAMES[this.frame % FRAMES.length]!);
    this.frame++;
    this.ui.stderr.write(`${CLEAR}${glyph} ${this.text}`);
  }

  /** Stops and leaves a final line, such as a check mark and a summary. */
  stop(final?: string): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.ui.stderr.write(CLEAR + SHOW);
      process.removeListener("exit", this.restore);
    }
    if (final && !this.ui.quiet && this.ui.format === "table") this.ui.err(final);
  }

  succeed(text: string): void {
    this.stop(`${this.ui.c.green("✔")} ${text}`);
  }

  fail(text: string): void {
    this.stop(`${this.ui.c.red("✖")} ${text}`);
  }

  /** Writes a line above the spinner without breaking it. */
  note(line: string): void {
    if (this.ui.format !== "table" || this.ui.quiet) return;
    if (this.timer) this.ui.stderr.write(CLEAR);
    this.ui.err(line);
  }
}

export function progressBar(ui: Ui, done: number, total: number, width = 12): string {
  const filled = total === 0 ? width : Math.round((done / total) * width);
  return ui.c.cyan("▰".repeat(filled)) + ui.c.dim("▱".repeat(width - filled));
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
