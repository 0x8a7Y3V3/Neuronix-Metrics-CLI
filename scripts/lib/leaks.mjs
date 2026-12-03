// Pure helpers for the leak check. They never touch files or git, so tests can
// call them directly. The built-in rules are generic on purpose: anything
// specific to a real deployment belongs in the gitignored .leakcheck.local.json.

const ALLOWED_EMAILS = [
  /@users\.noreply\.github\.com$/i,
  /^noreply@anthropic\.com$/i,
  /@(?:[a-z0-9-]+\.)*example\.(?:com|org|net)$/i,
  /@example\.test$/i,
];

/** @type {Array<{id: string, description: string, re: RegExp, allow?: (m: string) => boolean, skipFiles?: string[]}>} */
export const RULES = [
  {
    id: "private-ip",
    description: "private or link-local IPv4 address",
    re: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3})\b/g,
    skipFiles: ["package-lock.json"],
  },
  {
    id: "local-host",
    description: "loopback address or local host name",
    // Built from fragments so this file does not trip its own rule.
    re: new RegExp("\\b(?:local" + "host|127\\.0\\.0\\." + "1|0\\.0\\.0\\." + "0)\\b", "gi"),
  },
  {
    id: "internal-hostname",
    description: "internal-looking hostname",
    re: /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:local|lan|internal|corp|home|intranet)(?![\w-]|\.\w)/gi,
  },
  {
    id: "environment-name",
    description: "mention of a non-production environment",
    re: new RegExp("\\b(?:stag" + "ing|pre-?prod)\\b", "gi"),
  },
  {
    id: "private-key",
    description: "private key block",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  },
  {
    id: "secret-assignment",
    description: "secret-looking value assigned to a key, token or password",
    re: /(?:api[_-]?key|secret|token|passw(?:or)?d|authorization)["']?\s*[:=]\s*["'][A-Za-z0-9_\-./+=]{16,}["']/gi,
  },
  {
    id: "bearer-token",
    description: "bearer token",
    re: /\bBearer\s+[A-Za-z0-9._\-]{24,}/g,
  },
  {
    id: "neuronix-key",
    description: "Neuronix API key",
    re: /\bnmx_[0-9a-f]{12}_[A-Za-z0-9_\-]{8,}/g,
    // Made-up keys in tests and docs say so.
    allow: (m) => /test|example|x{6}/i.test(m),
  },
  {
    id: "cloud-token",
    description: "known token format",
    re: /\b(?:AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9]{20,})\b/g,
  },
  {
    id: "email-address",
    description: "email address that is not a no-reply or example address",
    re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
    allow: (m) => ALLOWED_EMAILS.some((re) => re.test(m)),
  },
  {
    id: "local-path",
    description: "absolute path from a developer or server machine",
    re: /(?:\/var\/www|\/Users\/[^/\s"']+|\/home\/[^/\s"']+|[A-Z]:\\Users\\)/g,
  },
];

const SKIPPED_EXTENSIONS = /\.(?:png|jpe?g|gif|ico|webp|woff2?|ttf|pdf|zip)$/i;

export function shouldSkipFile(file) {
  return (
    SKIPPED_EXTENSIONS.test(file) ||
    file.startsWith("node_modules/") ||
    file.startsWith("dist/") ||
    file.startsWith(".git/")
  );
}

/** Extra rules from the local, gitignored list of forbidden strings. */
export function localRules(config) {
  const strings = [];
  if (config && Array.isArray(config.forbiddenStrings)) {
    for (const s of config.forbiddenStrings) {
      if (typeof s === "string" && s.trim().length >= 3) strings.push(s.trim());
    }
  }
  return strings.map((s) => ({
    id: "forbidden-string",
    description: "string from the local forbidden list",
    re: new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
  }));
}

/**
 * Scans one text. Findings carry the rule and line number only, never the
 * matched text, so a log cannot become a second leak.
 */
export function scanText(text, file, extraRules = []) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (const rule of [...RULES, ...extraRules]) {
    if (rule.skipFiles && rule.skipFiles.includes(file)) continue;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(line)) !== null) {
        if (!rule.allow || !rule.allow(m[0])) {
          findings.push({ file, line: i + 1, rule: rule.id, description: rule.description });
          break;
        }
        if (m[0].length === 0) rule.re.lastIndex++;
      }
    }
  }
  return findings;
}

/** Checks one commit author or committer email. */
export function checkAuthorEmail(email, label) {
  if (ALLOWED_EMAILS.some((re) => re.test(email))) return [];
  return [{ file: label, line: 0, rule: "author-email", description: "commit identity is not a GitHub no-reply address" }];
}

export function formatFinding(f) {
  const where = f.line > 0 ? `${f.file}:${f.line}` : f.file;
  return `${where}  [${f.rule}] ${f.description}`;
}
