import { describe, expect, it } from "vitest";
import { areaChart, gauge, resample, sparkline } from "../src/output/charts.js";
import { fitWidths, renderTable } from "../src/output/table.js";
import { createUi, pickFormat, sniffFlags, visibleWidth } from "../src/output/ui.js";
import { cellFor, flatten, formatNumber, toCsv } from "../src/output/values.js";
import { capture } from "./helpers/fake-api.js";

const ui = (width = 60, env: Record<string, string> = { NO_COLOR: "1" }) =>
  createUi({}, { stdout: capture(true, width).stream, stderr: capture(false).stream }, env);

describe("output mode", () => {
  it("is a table at a terminal and JSON in a pipe", () => {
    expect(pickFormat({}, true, {})).toBe("table");
    expect(pickFormat({}, false, {})).toBe("json");
    expect(pickFormat({ json: true }, true, {})).toBe("json");
    expect(pickFormat({ output: "csv" }, false, {})).toBe("csv");
    expect(pickFormat({}, true, { NEURONIX_OUTPUT: "jsonl" })).toBe("jsonl");
  });

  it("never animates in CI, in a pipe, or when asked not to", () => {
    const tty = { stdout: capture(true).stream, stderr: capture(true).stream };
    expect(createUi({}, tty, {}).animate).toBe(true);
    expect(createUi({}, tty, { CI: "true" }).animate).toBe(false);
    expect(createUi({ animation: false }, tty, {}).animate).toBe(false);
    expect(createUi({ json: true }, tty, {}).animate).toBe(false);
    expect(createUi({}, { stdout: capture(true).stream, stderr: capture(false).stream }, {}).animate).toBe(false);
  });

  it("reads output flags before parsing", () => {
    expect(sniffFlags(["quote", "--json", "-o", "csv", "--no-color"])).toEqual({ json: true, output: "csv", color: false });
    expect(sniffFlags(["--output=jsonl"])).toEqual({ output: "jsonl" });
  });
});

describe("tables", () => {
  it("fit the terminal width", () => {
    const u = ui(40);
    const text = renderTable(u, {
      columns: [{ header: "A" }, { header: "B" }],
      rows: [[{ text: "x".repeat(50) }, { text: "y".repeat(50) }]],
    });
    for (const line of text.split("\n")) expect(visibleWidth(line)).toBeLessThanOrEqual(40);
    expect(text).toContain("…");
  });

  it("shrink the widest columns first", () => {
    expect(fitWidths([30, 5, 10], [4, 4, 4], 30)).toEqual([15, 5, 10]);
  });
});

describe("values", () => {
  it("formats numbers for reading", () => {
    expect(formatNumber(3_472_500_000_000, "market_cap")).toBe("3.47T");
    expect(formatNumber(1234.5)).toBe("1,234.50");
    expect(formatNumber(18)).toBe("18");
    expect(formatNumber(0.04621)).toBe("0.04621");
    expect(formatNumber(2025, "fiscal_year")).toBe("2025");
  });

  it("marks moves up and down, but not levels like return on equity", () => {
    const u = ui();
    expect(cellFor(u, "change", 1.5).text).toBe("▲ 1.50");
    expect(cellFor(u, "change_percent", -2).text).toBe("▼ 2");
    expect(cellFor(u, "return_on_equity", 1.57).text).toBe("1.57");
    expect(cellFor(u, "x", null).text).toBe("—");
  });

  it("flattens nested objects and writes CSV", () => {
    const row = flatten({ a: 1, b: { c: "x,y" }, list: [{ skip: true }], tags: ["p", "q"] });
    expect([...row.keys()]).toEqual(["a", "b.c", "tags"]);
    expect(toCsv([row])).toBe('a,b.c,tags\n1,"x,y","[""p"",""q""]"');
  });
});

describe("charts", () => {
  it("draws sparklines and area charts", () => {
    expect(sparkline([1, 2, 3, 4, 5, 6, 7, 8])).toBe("▁▂▃▄▅▆▇█");
    expect(resample([1, 1, 3, 3], 2)).toEqual([1, 3]);
    const lines = areaChart(ui(), [1, 2, 3, 4, 5], { height: 4, width: 40 });
    expect(lines).toHaveLength(4);
    expect(lines[3]).toContain("█");
    expect(gauge(ui(), 1, -1, 1, 10)).toContain("██████████");
  });
});
