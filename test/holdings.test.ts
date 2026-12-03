import { describe, expect, it } from "vitest";
import { parseCsv, parseHoldings, TEMPLATE_CSV } from "../src/holdings.js";

describe("parseCsv", () => {
  it("handles quotes, doubled quotes, CRLF and other delimiters", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("parseHoldings", () => {
  it("reads the template", () => {
    const h = parseHoldings(TEMPLATE_CSV, "t.csv");
    expect(h.positions).toHaveLength(3);
    expect(h.positions[0]).toEqual({ ticker: "AAPL", shares: 25, cost_basis: 182.4, currency: "USD" });
  });

  it("recognises other column names, thousands separators and decimal commas", () => {
    const h = parseHoldings('Symbol;Quantity;Avg Cost\nmsft;"1,200";"401,15"\n', "x.csv");
    expect(h.positions).toEqual([{ ticker: "MSFT", shares: 1200, cost_basis: 401.15 }]);
  });

  it("merges duplicate tickers with a weighted average cost", () => {
    const h = parseHoldings("ticker,shares,cost_basis\nAAPL,10,100\nAAPL,30,200\n", "x.csv");
    expect(h.merged).toBe(1);
    expect(h.positions).toEqual([{ ticker: "AAPL", shares: 40, cost_basis: 175 }]);
  });

  it("skips bad rows with a warning", () => {
    const h = parseHoldings("ticker,shares\nAAPL,1\nBAD TICKER,2\nMSFT,\n", "x.csv");
    expect(h.positions.map((p) => p.ticker)).toEqual(["AAPL"]);
    expect(h.warnings).toHaveLength(2);
  });

  it("reads JSON lists and {holdings: [...]}", () => {
    expect(parseHoldings('[{"ticker":"aapl","shares":2}]', "x.json").positions).toEqual([{ ticker: "AAPL", shares: 2 }]);
    expect(parseHoldings('{"holdings":[{"symbol":"NVDA","quantity":"3"}]}', "x.json").positions).toEqual([{ ticker: "NVDA", shares: 3 }]);
  });

  it("explains what is missing", () => {
    expect(() => parseHoldings("name,amount\nx,1\n", "x.csv")).toThrow(/ticker column and a shares column/);
    expect(() => parseHoldings("", "x.csv")).toThrow(/empty/);
    expect(() => parseHoldings("{bad", "x.json")).toThrow(/not valid JSON/);
  });
});
