// Bundles the CLI into one file, dist/neuronix.js, with no runtime dependencies.
import { build } from "esbuild";
import { chmodSync, readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

await build({
  entryPoints: ["src/bin.ts"],
  outfile: "dist/neuronix.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  minify: false,
  legalComments: "none",
  banner: { js: "#!/usr/bin/env node" },
  define: { __NEURONIX_VERSION__: JSON.stringify(pkg.version) },
  logLevel: "warning",
});
chmodSync("dist/neuronix.js", 0o755);
console.log(`Built dist/neuronix.js (v${pkg.version})`);
