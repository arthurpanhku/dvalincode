import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Command } from 'commander';
import { buildProgram } from '../src/cli.js';

/**
 * The GitHub Action drives the CLI through a shell script embedded in YAML, so
 * nothing typechecks the command names it uses. A wrong subcommand path was
 * shipped once and only surfaced by running the action: the scan looked fine
 * and the fix-record step failed with `unknown option '--json'`.
 *
 * These assert that every CLI path action.yml invokes actually exists.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// A Windows checkout with core.autocrlf rewrites line endings to CRLF.
const actionYaml = readFileSync(path.join(repoRoot, 'action.yml'), 'utf8').replace(/\r\n/g, '\n');

/** Resolves by name or alias: the Action calls `dvalin`, which is an alias of `remediate`. */
function resolvePath(program: Command, names: string[]): Command | undefined {
  let current: Command | undefined = program;
  for (const name of names) {
    current = current?.commands.find(
      command => command.name() === name || command.aliases().includes(name),
    );
    if (!current) return undefined;
  }
  return current;
}

function optionNames(command: Command): string[] {
  return command.options.flatMap(option => [option.long, option.short].filter(Boolean) as string[]);
}

describe('the CLI contract action.yml depends on', () => {
  it('invokes command paths that exist on the dvalincode binary', () => {
    const program = buildProgram();

    // The action always builds `cli=(node dist/index.js)` or
    // `cli=(npx dvalincode@version)`, so every invocation is on this binary.
    for (const names of [['dvalin'], ['security', 'verify-fix'], ['security', 'reverify'], ['security', 'referee']]) {
      expect(resolvePath(program, names), `action.yml calls "${names.join(' ')}"`).toBeDefined();
    }

    // One compiled binary ships and both of its names run this program, so the
    // scan-and-fix command has to answer to `remediate` as well — that is the
    // name the focused binary and the Homebrew formula's test use.
    expect(resolvePath(program, ['remediate'])).toBeDefined();
    expect(resolvePath(program, ['dvalin'])).toBe(resolvePath(program, ['remediate']));
  });

  it('passes only flags those commands accept', () => {
    const program = buildProgram();

    const scan = resolvePath(program, ['dvalin'])!;
    for (const flag of ['--scanners', '--timeout', '--fail-on', '--sarif', '--diff', '--json']) {
      expect(optionNames(scan), `dvalin accepts ${flag}`).toContain(flag);
    }

    const verifyFix = resolvePath(program, ['security', 'verify-fix'])!;
    expect(optionNames(verifyFix)).toContain('--json');

    const reverify = resolvePath(program, ['security', 'reverify'])!;
    for (const flag of ['--base', '--timeout', '--record', '--json']) {
      expect(optionNames(reverify), `security reverify accepts ${flag}`).toContain(flag);
    }

    const referee = resolvePath(program, ['security', 'referee'])!;
    for (const flag of ['--base', '--executor', '--timeout', '--record', '--claims-from', '--declare', '--scanners', '--trailers-only', '--json']) {
      expect(optionNames(referee), `security referee accepts ${flag}`).toContain(flag);
    }
  });

  it('still spells those invocations the same way in action.yml', () => {
    // Guards the other direction: renaming a command here without updating the
    // action would leave these assertions passing against a stale expectation.
    expect(actionYaml).toContain('"${cli[@]}" dvalin "${DVALIN_PATH}"');
    expect(actionYaml).toContain('"${cli[@]}" security verify-fix "${DVALIN_FIX_RECORD}" --json');
    expect(actionYaml).toContain('"${cli[@]}" security reverify "${DVALIN_FIX_RECORD}" "${DVALIN_PATH}"');
    expect(actionYaml).toContain('"${cli[@]}" security referee "${DVALIN_PATH}"');
  });

  it('passes --trailers-only only for the literal string true', () => {
    // A ${VAR:+--flag} expansion would pass the flag for "false" as readily as
    // "true", which would silently stop reading a bot's body. The array form
    // also expands to nothing at all rather than an empty argument.
    expect(actionYaml).toContain('if [ "${DVALIN_REFEREE_TRAILERS_ONLY}" = "true" ]; then trailers=(--trailers-only); fi');
    expect(actionYaml).toContain('"${trailers[@]+"${trailers[@]}"}"');
    expect(actionYaml).toContain('DVALIN_REFEREE_TRAILERS_ONLY: ${{ inputs.referee-trailers-only }}');
  });

  it('forwards referee-scanners, and only when the workflow set it', () => {
    // The action carried a `scanners` input that the referee invocation never
    // read, while an example in the docs told people to pair the two. A
    // referee run therefore always used the base policy's engines, so a
    // declared advisory could not be matched at all without a committed
    // policy. The empty default still leaves the choice to the base policy: a
    // pull request must not get to pick the engines that judge it.
    expect(actionYaml).toContain('${DVALIN_REFEREE_SCANNERS:+--scanners "${DVALIN_REFEREE_SCANNERS}"}');
    expect(actionYaml).toContain('DVALIN_REFEREE_SCANNERS: ${{ inputs.referee-scanners }}');
    // Matched as text, not parsed: this repository keeps no YAML dependency.
    const block = /\n  referee-scanners:\n([\s\S]*?)(?=\n  [a-z])/.exec(actionYaml)?.[1] ?? '';
    expect(block, 'referee-scanners is declared').not.toBe('');
    expect(block).toMatch(/^ {4}default: ''$/m);
  });

  it('declares every output the steps actually write', () => {
    // GITHUB_OUTPUT keys set by the scan step, and the `outputs:` block that
    // exposes them. A key written but never declared is invisible to callers.
    for (const key of ['score', 'grade', 'findings', 'coverage', 'fix-record-verified', 'fix-record-hash', 'fix-record-reverified', 'reverified-record-hash']) {
      expect(actionYaml, `output "${key}" is declared`).toContain(`  ${key}:\n    description:`);
      expect(actionYaml, `output "${key}" is wired to the scan step`).toContain(`steps.scan.outputs.${key} }}`);
    }
  });
});
