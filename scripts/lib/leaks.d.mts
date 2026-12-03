export interface Finding {
  file: string;
  line: number;
  rule: string;
  description: string;
}
export function scanText(text: string, file: string, extraRules?: unknown[]): Finding[];
export function checkAuthorEmail(email: string, label: string): Finding[];
export function localRules(config: unknown): unknown[];
export function shouldSkipFile(file: string): boolean;
export function formatFinding(f: Finding): string;
export function gitignoreMatcher(text: string): (path: string, isDir?: boolean) => boolean;
