/**
 * Errors and exit codes. The exit codes are a public contract: scripts and AI
 * agents branch on them, so a code never changes meaning once released.
 */

export const EXIT = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  AUTH: 3,
  SUBSCRIPTION: 4,
  QUOTA: 5,
  RATE_LIMITED: 6,
  NOT_FOUND: 7,
  NETWORK: 8,
  SERVER: 9,
  PARTIAL: 10,
  NOT_AVAILABLE: 11,
  OVER_BUDGET: 12,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export const EXIT_CODE_DOCS: { code: ExitCode; name: keyof typeof EXIT; meaning: string }[] = [
  { code: EXIT.OK, name: "OK", meaning: "Success. Every requested ticker was answered." },
  { code: EXIT.ERROR, name: "ERROR", meaning: "Unexpected error, or an answer the CLI could not read." },
  { code: EXIT.USAGE, name: "USAGE", meaning: "Bad command line: unknown option, bad ticker, bad date or file." },
  { code: EXIT.AUTH, name: "AUTH", meaning: "No API key, or the key was not accepted (401/403)." },
  { code: EXIT.SUBSCRIPTION, name: "SUBSCRIPTION", meaning: "The key's account has no plan with API access (403 SUBSCRIPTION_REQUIRED)." },
  { code: EXIT.QUOTA, name: "QUOTA", meaning: "This month's API units are used up (429 API_QUOTA_EXHAUSTED). Do not retry." },
  { code: EXIT.RATE_LIMITED, name: "RATE_LIMITED", meaning: "Still rate limited after retries (429 API_RATE_LIMITED). Retry later." },
  { code: EXIT.NOT_FOUND, name: "NOT_FOUND", meaning: "The ticker or data does not exist (404)." },
  { code: EXIT.NETWORK, name: "NETWORK", meaning: "Could not reach the API, or it timed out." },
  { code: EXIT.SERVER, name: "SERVER", meaning: "The API had a problem (5xx) after retries." },
  { code: EXIT.PARTIAL, name: "PARTIAL", meaning: "Some tickers were answered and some failed. Read each result's ok field." },
  { code: EXIT.NOT_AVAILABLE, name: "NOT_AVAILABLE", meaning: "The feature is not available in the API yet (holdings upload)." },
  { code: EXIT.OVER_BUDGET, name: "OVER_BUDGET", meaning: "The request would cost more units than --max-units allows. Nothing was sent." },
];

export type ErrorKind =
  | "usage"
  | "auth"
  | "subscription"
  | "quota"
  | "rate-limit"
  | "not-found"
  | "bad-request"
  | "server"
  | "network"
  | "timeout"
  | "invalid-response"
  | "not-available"
  | "over-budget"
  | "internal";

const EXIT_BY_KIND: Record<ErrorKind, ExitCode> = {
  usage: EXIT.USAGE,
  auth: EXIT.AUTH,
  subscription: EXIT.SUBSCRIPTION,
  quota: EXIT.QUOTA,
  "rate-limit": EXIT.RATE_LIMITED,
  "not-found": EXIT.NOT_FOUND,
  "bad-request": EXIT.USAGE,
  server: EXIT.SERVER,
  network: EXIT.NETWORK,
  timeout: EXIT.NETWORK,
  "invalid-response": EXIT.ERROR,
  "not-available": EXIT.NOT_AVAILABLE,
  "over-budget": EXIT.OVER_BUDGET,
  internal: EXIT.ERROR,
};

/** Errors that stop a multi-ticker run: retrying other tickers cannot help. */
const FATAL: ReadonlySet<ErrorKind> = new Set(["auth", "subscription", "quota"]);

export interface ErrorJson {
  kind: ErrorKind;
  code: string;
  message: string;
  hint?: string;
  status?: number;
  retryable: boolean;
  retry_after_seconds?: number;
  exit_code: ExitCode;
}

export class CliError extends Error {
  readonly exitCode: ExitCode;
  readonly fatal: boolean;

  constructor(
    readonly kind: ErrorKind,
    message: string,
    readonly opts: {
      code?: string;
      hint?: string;
      status?: number;
      retryable?: boolean;
      retryAfterMs?: number;
    } = {},
  ) {
    super(message);
    this.name = "CliError";
    this.exitCode = EXIT_BY_KIND[kind];
    this.fatal = FATAL.has(kind);
  }

  get code(): string {
    return this.opts.code ?? this.kind.toUpperCase().replace(/-/g, "_");
  }

  get retryable(): boolean {
    return this.opts.retryable ?? false;
  }

  toJSON(): ErrorJson {
    const out: ErrorJson = {
      kind: this.kind,
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      exit_code: this.exitCode,
    };
    if (this.opts.hint) out.hint = this.opts.hint;
    if (this.opts.status !== undefined) out.status = this.opts.status;
    if (this.opts.retryAfterMs !== undefined) out.retry_after_seconds = Math.ceil(this.opts.retryAfterMs / 1000);
    return out;
  }
}

export function toCliError(err: unknown): CliError {
  if (err instanceof CliError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new CliError("internal", message || "Unexpected error.");
}

/** The exit code for a finished run, from its per-ticker outcomes. */
export function exitCodeFor(outcomes: { ok: boolean; error?: CliError }[], fatal?: CliError): ExitCode {
  if (fatal) return fatal.exitCode;
  const failed = outcomes.filter((o) => !o.ok);
  if (failed.length === 0) return EXIT.OK;
  if (failed.length < outcomes.length) return EXIT.PARTIAL;
  const codes = new Set(failed.map((o) => o.error?.exitCode ?? EXIT.ERROR));
  return codes.size === 1 ? [...codes][0]! : EXIT.ERROR;
}
