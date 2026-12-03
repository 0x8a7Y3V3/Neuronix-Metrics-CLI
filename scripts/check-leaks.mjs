#!/usr/bin/env node
// Fails when a file, a commit message or a commit identity contains something
// that must not reach a public repository.
//
//   node scripts/check-leaks.mjs                    scan the working tree
//   node scripts/check-leaks.mjs --staged           scan what is staged
//   node scripts/check-leaks.mjs --message-file f   scan one commit message
//   node scripts/check-leaks.mjs --range a..b       also scan commits in a range
//
// Only generic rules live in the repository. Project-specific strings go in
// .leakcheck.local.json ({"forbiddenStrings": [...]}), which is gitignored.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { checkAuthorEmail, formatFinding, gitignoreMatcher, localRules, scanText, shouldSkipFile } from "./lib/leaks.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

function insideGitRepo() {
  try {
    return git("rev-parse", "--is-inside-work-tree").trim() === "true";
  } catch {
    return false;
  }
}

/** Every file under the current folder that .gitignore does not exclude, for checkouts without git. */
function walkFiles() {
  const ignored = gitignoreMatcher(existsSync(".gitignore") ? readFileSync(".gitignore", "utf8") : "");
  const out = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir || ".", { withFileTypes: true })) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.name === ".git" || ignored(rel, entry.isDirectory())) continue;
      if (entry.isDirectory()) visit(rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  visit("");
  return out;
}

let config = null;
if (existsSync(".leakcheck.local.json")) {
  try {
    config = JSON.parse(readFileSync(".leakcheck.local.json", "utf8"));
  } catch {
    console.error("Could not read .leakcheck.local.json; the local forbidden-strings check is skipped.");
  }
}
const extra = localRules(config);
const findings = [];

const messageFile = value("--message-file");
if (messageFile) {
  findings.push(...scanText(readFileSync(messageFile, "utf8"), "commit message", extra));
} else if (flag("--staged")) {
  const names = git("diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR").split("\0").filter(Boolean);
  for (const name of names) {
    if (shouldSkipFile(name)) continue;
    findings.push(...scanText(git("show", `:${name}`), name, extra));
  }
  findings.push(...checkAuthorEmail(git("config", "user.email").trim(), "git config user.email"));
} else {
  // A zip download has no .git folder; read the files directly then.
  const names = insideGitRepo()
    ? git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean)
    : walkFiles();
  for (const name of names) {
    if (shouldSkipFile(name) || !existsSync(name)) continue;
    findings.push(...scanText(readFileSync(name, "utf8"), name, extra));
  }
}

const range = value("--range");
if (range) {
  const log = git("log", "--format=%H%x1f%ae%x1f%ce%x1f%B%x1e", range).split("\x1e");
  for (const entry of log) {
    if (!entry.trim()) continue;
    const [hash, authorEmail, committerEmail, body] = entry.trim().split("\x1f");
    const short = (hash ?? "").slice(0, 7);
    findings.push(...checkAuthorEmail(authorEmail ?? "", `commit ${short} author`));
    findings.push(...checkAuthorEmail(committerEmail ?? "", `commit ${short} committer`));
    findings.push(...scanText(body ?? "", `commit ${short} message`, extra));
  }
}

if (findings.length > 0) {
  console.error("Leak check failed. Remove or replace the flagged content:\n");
  for (const f of findings) console.error("  " + formatFinding(f));
  console.error(`\n${findings.length} finding(s). Matched text is not printed on purpose.`);
  process.exit(1);
}
console.log("Leak check passed.");
