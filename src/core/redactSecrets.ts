import { ScrubVault } from 'otel-scrub';

/** High-confidence credential formats found in tool text before model egress. */
const patterns: RegExp[] = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|tvly-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{15,}|AIza[A-Za-z0-9_-]{35})(?![A-Za-z0-9_-])/g,
  /(?<=(?:AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|GITHUB_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY)["']?\s*[:=]\s*["']?)[A-Za-z0-9+/=_-]{16,}/gi,
];

/** What the model sees in place of a credential. */
export const REDACTION_PLACEHOLDER = '[redacted credential]';

const OTEL_SECRET_TOKEN = /<<SECRET:[A-Z0-9_]+>>/g;

export function redactToolText(value: string): { text: string; count: number } {
  let count = 0;
  for (const pattern of patterns) {
    value = value.replace(pattern, () => {
      count++;
      return REDACTION_PLACEHOLDER;
    });
  }
  const vault = new ScrubVault();
  const scrubbed = vault.scrubText(value).replace(OTEL_SECRET_TOKEN, () => {
    count++;
    return REDACTION_PLACEHOLDER;
  });
  return { text: vault.rehydrateText(scrubbed), count };
}

/** A key block whose first line was cut off, as the end of a long output can be. */
const headlessKey = /(?:^[ \t]*[A-Za-z0-9+/=]{16,}[ \t]*\r?\n)+[ \t]*-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/gm;
const SENSITIVE_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|API_?KEY|ACCESS_?KEY|SIGNING_?KEY|(?:^|_)(?:PAT|AUTH)$/i;

/**
 * For program output shown to people. A program inherits this environment, so
 * the values it could have printed are known exactly, whatever format they
 * have; the patterns above then catch what came from anywhere else.
 */
export function redactCredentials(value: string, env: NodeJS.ProcessEnv = process.env): string {
  const secrets = Object.entries(env)
    .filter(([name, secret]) => SENSITIVE_NAME.test(name) && (secret ?? '').trim().length >= 8)
    .map(([, secret]) => secret!.trim())
    // Longest first, so one that contains another is replaced whole.
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) value = value.split(secret).join(REDACTION_PLACEHOLDER);
  return redactToolText(value).text.replace(headlessKey, REDACTION_PLACEHOLDER);
}

/**
 * Refuse a write that would add redaction placeholders to a file. The model
 * only ever saw the placeholder, so writing it back (a whole-file rewrite of a
 * config it read, say) would replace a real secret with this text. Counting,
 * rather than refusing any occurrence, still allows edits to files that
 * already contain the literal text.
 */
export function assertNoRedactionWriteBack(before: string, after: string, filePath: string): void {
  if (occurrences(after) > occurrences(before)) {
    throw new Error(
      `Refusing to write ${filePath}: the new content adds "${REDACTION_PLACEHOLDER}", which stands in for a secret you were not shown. Writing it would replace the real value. Edit around the secret instead, or ask the user to change it.`,
    );
  }
}

function occurrences(text: string): number {
  return text.split(REDACTION_PLACEHOLDER).length - 1;
}
