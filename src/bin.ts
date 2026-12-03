import { main } from "./cli.js";

// Piping into `head` closes stdout early; that is not an error.
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EPIPE") process.exit(0);
  throw err;
});

process.on("SIGINT", () => {
  process.stderr.write("\x1b[?25h");
  process.exit(130);
});

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`neuronix: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
