import { stripVTControlCharacters } from 'node:util';
import { redactCredentials } from '../core/redactSecrets.js';

/**
 * What a check printed when it failed, for whoever is watching the run.
 *
 * "test: npm run test (exit 1)" says that a verdict was lost and nothing about
 * why, so the only way to find out was to run the check again by hand. This
 * goes to stderr and nowhere else. It is never part of a report, a fix record
 * or a comment: check output can carry whatever the project prints (FV-15), and
 * keeping it out of those types is what guarantees it stays out of them.
 */
export type FailedCheckOutput = { command: string; exitCode: number | null; output: string };

const MAX_LINE = 500;

export function renderFailedCheck(failed: FailedCheckOutput): string {
  // Redacted again here, with the environment as it is now: the scanners'
  // credentials are withheld while the checks run and restored after.
  const lines = redactCredentials(stripVTControlCharacters(failed.output)).trimEnd().split(/\r\n|\r|\n/).map(inert);
  const body = failed.output.trim() ? lines : ['(it printed nothing)'];
  const exit = failed.exitCode === null ? 'no exit code' : `exit ${failed.exitCode}`;
  return [
    `Failed check: ${inert(failed.command)} (${exit}). The end of its output:`,
    ...body.map(line => `  | ${line}`),
    '',
  ].join('\n');
}

export function printFailedCheck(failed: FailedCheckOutput): void {
  process.stderr.write(`${renderFailedCheck(failed)}\n`);
}

/**
 * One line of text that a terminal or a CI log can only display.
 *
 * The change under review decides what its tests print, and GitHub Actions
 * obeys commands found in a log. `::error::` counts only at the start of a
 * line, which the prefix above takes away; the older `##[error]` counts
 * anywhere in one, so it is broken up.
 */
function inert(text: string): string {
  const visible = text.replace(/\t/g, '  ').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').replace(/##\[/g, '## [');
  return visible.length > MAX_LINE ? `${visible.slice(0, MAX_LINE)}…` : visible;
}
