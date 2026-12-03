import { describe, expect, it } from "vitest";
import { checkAuthorEmail, scanText } from "../scripts/lib/leaks.mjs";

// Samples are assembled at run time so this file never contains the very
// strings the leak check exists to catch.
const privateIp = ["10", "77", "0", "21"].join(".");
const internalHost = ["db", "internal"].join(".");
const envWord = "stag" + "ing";
const personalEmail = "someone" + "@" + "gmail.com";
const realKey = "nmx_" + "0a1b2c3d4e5f" + "_" + "Q".repeat(24);
const loopback = "local" + "host:8000";

const rules = (text: string) => scanText(text, "sample.txt").map((f: { rule: string }) => f.rule);

describe("leak check", () => {
  it("passes ordinary code and made-up keys", () => {
    expect(rules("const base = 'https://api.example.com/api/v1';")).toEqual([]);
    expect(rules("nmx_0123456789ab_testsecretvalue")).toEqual([]);
    expect(rules("export NEURONIX_API_KEY=nmx_xxxxxxxxxxxx_xxxxxxxxxxxxxxxx")).toEqual([]);
  });

  it("flags what must not be published", () => {
    expect(rules(`http://${privateIp}/`)).toContain("private-ip");
    expect(rules(internalHost)).toContain("internal-hostname");
    expect(rules(`the ${envWord} site`)).toContain("environment-name");
    expect(rules(personalEmail)).toContain("email-address");
    expect(rules(realKey)).toContain("neuronix-key");
    expect(rules(loopback)).toContain("local-host");
  });

  it("requires a no-reply commit identity", () => {
    expect(checkAuthorEmail("1+someone@users.noreply.github.com", "a")).toEqual([]);
    expect(checkAuthorEmail(personalEmail, "a")).toHaveLength(1);
  });
});
