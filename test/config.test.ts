import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkApiUrl, configPath, DEFAULT_API_URL, looksLikeKey, maskKey, readConfigFile, removeConfigKey, resolveConfig, writeConfigFile } from "../src/config.js";

const KEY = "nmx_0123456789ab_testsecretvalue";

describe("config", () => {
  it("puts the config file in the user's config directory", () => {
    expect(configPath({}, "linux", "/h")).toBe(join("/h", ".config", "neuronix", "config.json"));
    expect(configPath({ XDG_CONFIG_HOME: "/x" }, "linux", "/h")).toBe(join("/x", "neuronix", "config.json"));
    expect(configPath({ APPDATA: "C:\\AppData" }, "win32", "/h")).toBe(join("C:\\AppData", "neuronix", "config.json"));
    expect(configPath({ NEURONIX_CONFIG: "/c.json" }, "linux", "/h")).toBe("/c.json");
  });

  it("takes the key from the flag, then the environment, then the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "nmx-"));
    const file = join(dir, "config.json");
    writeConfigFile(file, { api_key: "from-file" });
    const env = { NEURONIX_CONFIG: file };
    expect(resolveConfig({}, env)).toMatchObject({ apiKey: "from-file", keySource: "config", apiUrl: DEFAULT_API_URL });
    expect(resolveConfig({}, { ...env, NEURONIX_API_KEY: "from-env" })).toMatchObject({ apiKey: "from-env", keySource: "env" });
    expect(resolveConfig({ apiKey: "from-flag" }, { ...env, NEURONIX_API_KEY: "from-env" })).toMatchObject({ apiKey: "from-flag", keySource: "flag" });
  });

  it("writes the file readable by the owner only, and removes the key on logout", () => {
    const dir = mkdtempSync(join(tmpdir(), "nmx-"));
    const file = join(dir, "sub", "config.json");
    writeConfigFile(file, { api_key: KEY });
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ api_key: KEY });
    expect(removeConfigKey(file)).toBe(true);
    expect(readConfigFile(file)).toEqual({});
    expect(removeConfigKey(file)).toBe(false);
  });

  it("refuses to send the key over plain http, except to this machine", () => {
    expect(() => checkApiUrl("http://api.example.com/api/v1")).toThrow(/https/);
    expect(checkApiUrl("https://api.example.com/api/v1/")).toBe("https://api.example.com/api/v1");
    expect(checkApiUrl(`http://${["127", "0", "0", "1"].join(".")}:8000/api/v1`)).toContain(":8000");
  });

  it("checks and masks keys", () => {
    expect(looksLikeKey(KEY)).toBe(true);
    expect(looksLikeKey("sk-something")).toBe(false);
    expect(maskKey(KEY)).toBe("nmx_0123456789ab_••••");
    expect(maskKey("whatever")).toBe("••••");
  });
});
