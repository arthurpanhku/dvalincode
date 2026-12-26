import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDvalinProgram } from '../src/dvalinCli.js';
import { renderReverification } from '../src/commands/security.js';
import { snapshotFinding, type SecurityFindingSnapshot } from '../src/security/contracts.js';
import { verifyFixRecord } from '../src/security/fixRecord.js';
import { reverifyFixRecord } from '../src/security/reverify.js';
import {
  claimOrigin,
  DECLARATION_TRAILER,
  findingDeclares,
  parseDeclarationTrailers,
  normalizeDeclaredIds,
  parseDeclaredIds,
  recordExecutor,
  selectDeclaredTargets,
} from '../src/security/refereeClaim.js';
import { runDvalinScanSuite } from '../src/remediation/scannerSuite.js';
import type { SecurityCheckEvidence } from '../src/security/workflow.js';
import { EVAL_REPRO_TEST, NODE_TEST_PACKAGE } from './reproFixture.js';

/**
 * The referee path: a pull request that claims a repair and attaches no
 * evidence — a Dependabot bump, a Copilot Autofix edit, a Snyk fix — judged by
 * the same code a Verified Fix Record goes through.
 *
 * What these pin down is mostly what the path must *refuse* to do. Selecting
 * targets from the diff instead of from the declaration would make every change
 * verify; matching a finding's prose instead of its identity would let a change
 * take credit for its neighbour; treating "declared nothing" as "fixed nothing
 * wrong" would turn the absence of a claim into a pass.
 */

let repo: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function write(file: string, content: string): void {
  const target = path.join(repo, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function commit(message: string): void {
  git('add', '-A');
  git('commit', '-q', '-m', message);
}

/**
 * Fixture source, written to a scratch repository and never executed: the
 * builtin scanner has to report `dvalin/eval` on it for there to be a finding
 * to declare. tests/securityReverify.test.ts uses the same pair.
 */
const VULNERABLE = 'export function run(input) {\n  return eval(input);\n}\n';
const FIXED = 'export function run(input) {\n  return JSON.parse(input);\n}\n';
const POLICY = { version: 1, scanners: ['builtin'], gate: { severity: 'high', mode: 'new' }, checks: ['test'] };

const passing = async (): Promise<SecurityCheckEvidence[]> => [{ kind: 'test', command: 'npm run test', exitCode: 0, passed: true }];

function finding(overrides: Partial<SecurityFindingSnapshot> = {}): SecurityFindingSnapshot {
  return {
    fingerprint: 'fp',
    targetFingerprint: 'tfp',
    findingId: 'id',
    source: 'osv-scanner',
    ruleId: 'GHSA-jf85-cpcp-j695',
    severity: 'high',
    message: 'Prototype pollution in lodash',
    path: 'package-lock.json',
    tags: [],
    ...overrides,
  };
}

async function baseTargets(): Promise<SecurityFindingSnapshot[]> {
  const result = await runDvalinScanSuite(repo, { scanners: ['builtin'] });
  return result.findings.map(snapshotFinding);
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-referee-repo-')));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  write('dvalin.security.json', JSON.stringify(POLICY, null, 2));
  write('package.json', NODE_TEST_PACKAGE);
  write('src/app.js', VULNERABLE);
  commit('base');
  git('branch', 'base');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('reading what a change claims out of its own text', () => {
  it('finds the advisory and rule identifiers a bot writes', () => {
    const body = [
      'Bumps lodash from 4.17.20 to 4.17.21.',
      'This fixes GHSA-jf85-cpcp-j695 and CVE-2020-8203.',
      'Also addresses rule:js/prototype-pollution.',
    ].join('\n');
    expect(parseDeclaredIds(body)).toEqual([
      'GHSA-jf85-cpcp-j695',
      'CVE-2020-8203',
      'js/prototype-pollution',
    ]);
  });

  it('reports one identifier once, however the text spells it', () => {
    const body = 'Fixes GHSA-jf85-cpcp-j695. See also ghsa-jf85-cpcp-j695 for details.';
    expect(parseDeclaredIds(body)).toEqual(['GHSA-jf85-cpcp-j695']);
  });

  it('does not read prose as an identifier', () => {
    // Neither a word that merely starts the same way, nor an id drawn from
    // outside the GHSA alphabet (a, b, d, e, i, l, n, o, s, t, u and y are not
    // in it), is an identifier anything can be claimed about.
    expect(parseDeclaredIds('This is GHSA-like, unlike GHSA-aaaa-bbbb-cccc.')).toEqual([]);
    expect(parseDeclaredIds('mentions CVE-20-1 and CVE-2024-x')).toEqual([]);
  });

  it('ignores advisories the change is only quoting from upstream', () => {
    // Found by running this against arthurpanhku/dvalincode#348, a routine
    // five-package version bump: Dependabot embeds the upstream project's
    // release notes, and those name the advisories *upstream* fixed. Reading
    // the whole body picked up two of them, neither of which this project ever
    // had, so neither could match on base, so the run failed an ordinary bump.
    const body = [
      'Bumps the node-runtime group with 5 updates in the / directory:',
      '',
      'Updates `ws` from 8.23.0 to 8.23.2',
      '<details>',
      '<summary>Release notes</summary>',
      '<p><em>Sourced from <a href="https://github.com/websockets/ws/releases">ws\'s releases</a>.</em></p>',
      '<blockquote>',
      '<h2>8.23.2</h2>',
      '<li>Fixed a remote memory exhaustion DoS vulnerability. See',
      '<a href="https://github.com/websockets/ws/security/advisories/GHSA-rx28-c24h-x234">GHSA-rx28-c24h-x234</a> for the details.</li>',
      '</blockquote>',
      '</details>',
    ].join('\n');
    expect(parseDeclaredIds(body)).toEqual([]);
  });

  it('still reads what the change says in its own voice', () => {
    // The claim sits above the quoted material, which is where a security
    // bump's own statement goes.
    const body = [
      'Bumps ws from 8.23.0 to 8.23.2. Fixes GHSA-jf85-cpcp-j695 in this project.',
      '',
      '<details>',
      '<summary>Release notes</summary>',
      '<blockquote>See GHSA-rx28-c24h-x234 for the details.</blockquote>',
      '</details>',
    ].join('\n');
    expect(parseDeclaredIds(body)).toEqual(['GHSA-jf85-cpcp-j695']);
  });

  it('ignores markdown-quoted text, and an unclosed details block', () => {
    expect(parseDeclaredIds('Bump it.\n\n> Upstream says: fixes CVE-2020-8203.')).toEqual([]);
    // A truncated body must not put the rest of the quote back in scope.
    expect(parseDeclaredIds('Bump it.\n<details>\nCVE-2020-8203')).toEqual([]);
  });

  it('finds nothing in text that declares nothing', () => {
    expect(parseDeclaredIds('Bump the lockfile.\n\nRoutine maintenance.')).toEqual([]);
  });
});

describe('putting identifiers from every source into one spelling', () => {
  it('accepts the rule: prefix wherever it was written', () => {
    // The prose form and the flag form have to mean the same thing. They did
    // not: `--declare rule:dvalin/eval` matched nothing, so a pull request that
    // did fix exactly that finding was reported NOT CONFIRMED and failed CI.
    expect(normalizeDeclaredIds(['rule:dvalin/eval'])).toEqual(['dvalin/eval']);
    expect(normalizeDeclaredIds(['RULE:js/x'])).toEqual(['js/x']);
    expect(normalizeDeclaredIds(['dvalin/eval'])).toEqual(['dvalin/eval']);
  });

  it('counts an identifier named twice as one claim', () => {
    expect(normalizeDeclaredIds(['GHSA-JF85-CPCP-J695', 'GHSA-jf85-cpcp-j695']))
      .toEqual(['GHSA-JF85-CPCP-J695']);
    expect(normalizeDeclaredIds(['rule:dvalin/eval', 'dvalin/eval'])).toEqual(['dvalin/eval']);
  });

  it('drops empty and whitespace-only entries', () => {
    // A trailing comma in the action's referee-declare list produces one.
    expect(normalizeDeclaredIds(['', '  ', 'rule:', ' CVE-2020-8203 '])).toEqual(['CVE-2020-8203']);
  });
});

describe('matching a declared identifier to a finding', () => {
  it('matches the finding that carries it', () => {
    expect(findingDeclares(finding(), 'GHSA-jf85-cpcp-j695')).toBe(true);
    expect(findingDeclares(finding(), 'ghsa-jf85-cpcp-j695')).toBe(true);
  });

  it('matches an identifier inside a help link or a tag', () => {
    const withLink = finding({
      ruleId: 'vulnerable-dependency',
      helpUri: 'https://github.com/advisories/GHSA-jf85-cpcp-j695',
    });
    expect(findingDeclares(withLink, 'GHSA-jf85-cpcp-j695')).toBe(true);
    expect(findingDeclares(finding({ ruleId: 'x', tags: ['CVE-2020-8203'] }), 'CVE-2020-8203')).toBe(true);
  });

  it('does not match a fragment of a longer identifier', () => {
    const rule = finding({ ruleId: 'js/incomplete-sanitization', source: 'codeql' });
    expect(findingDeclares(rule, 'js/incomplete-sanitization')).toBe(true);
    expect(findingDeclares(rule, 'js/incomplete')).toBe(false);
  });

  it('does not match an identifier quoted in the finding\'s message', () => {
    // Advisories cross-reference each other constantly. Matching the prose
    // would let a change claim the repair of a finding it merely sits beside.
    const neighbour = finding({ ruleId: 'GHSA-p6mc-m468-83gw', message: 'Supersedes GHSA-jf85-cpcp-j695' });
    expect(findingDeclares(neighbour, 'GHSA-jf85-cpcp-j695')).toBe(false);
  });

  it('matches the other id the same advisory is known by', () => {
    // The case the whole dependency path turns on, and it did not work: a
    // Dependabot pull request names the GHSA, while OSV-Scanner reports the CVE
    // as the rule id and links the GHSA. Nothing matched, so a real fix for a
    // real advisory reported as naming no finding at all.
    const dependency = finding({
      ruleId: 'CVE-2026-137199',
      ruleName: 'CVE-2026-137199',
      source: 'osv-scanner',
      path: 'package-lock.json',
      message: "Package 'cross-spawn@7.0.6' is vulnerable to 'CVE-2026-137199'.",
      aliases: ['GHSA-ghv9-86vm-4v8m'],
    });
    expect(findingDeclares(dependency, 'GHSA-ghv9-86vm-4v8m')).toBe(true);
    expect(findingDeclares(dependency, 'ghsa-ghv9-86vm-4v8m')).toBe(true);
    // The id it was reported under still matches, and a neighbour still does not.
    expect(findingDeclares(dependency, 'CVE-2026-137199')).toBe(true);
    expect(findingDeclares(dependency, 'GHSA-jf85-cpcp-j695')).toBe(false);
  });

  it('does not match a fragment of an alias', () => {
    const dependency = finding({ ruleId: 'CVE-1', aliases: ['GHSA-ghv9-86vm-4v8m'] });
    expect(findingDeclares(dependency, 'GHSA-ghv9-86vm')).toBe(false);
  });
});

describe('choosing the targets a declared claim is judged on', () => {
  const base = [
    finding({ targetFingerprint: 'a', ruleId: 'GHSA-jf85-cpcp-j695' }),
    finding({ targetFingerprint: 'a', ruleId: 'GHSA-jf85-cpcp-j695', path: 'package-lock.json', startLine: 90 }),
    finding({ targetFingerprint: 'b', ruleId: 'CVE-2020-8203' }),
  ];

  it('selects the base findings the identifiers name, one per target', () => {
    const selection = selectDeclaredTargets(base, ['GHSA-jf85-cpcp-j695']);
    expect(selection.targets.map(target => target.targetFingerprint)).toEqual(['a']);
    expect(selection.matched).toEqual(['GHSA-jf85-cpcp-j695']);
    expect(selection.unmatched).toEqual([]);
  });

  it('reports an identifier that names nothing on base, and selects nothing for it', () => {
    const selection = selectDeclaredTargets(base, ['GHSA-jf85-cpcp-j695', 'CVE-2021-23337']);
    expect(selection.targets.map(target => target.targetFingerprint)).toEqual(['a']);
    expect(selection.unmatched).toEqual(['CVE-2021-23337']);
  });

  it('selects nothing when nothing was declared', () => {
    // Not "everything the diff removed" — that reads the answer off the change.
    expect(selectDeclaredTargets(base, [])).toEqual({ targets: [], matched: [], unmatched: [], elsewhere: [] });
  });

  it('narrows a claim that names a file, and says where else the id was reported', () => {
    const evals = ['src/a.js', 'src/b.js', 'src/B.js'].map(file => finding({ targetFingerprint: file, ruleId: 'dvalin/eval', path: file }));
    const one = selectDeclaredTargets(evals, ['DVALIN/eval@./src/b.js']);
    expect(one.targets.map(target => target.path)).toEqual(['src/b.js']);
    expect(one.elsewhere).toEqual([{ claim: 'DVALIN/eval@./src/b.js', paths: ['src/B.js', 'src/a.js'] }]);

    // Claimed separately, nothing is left over.
    expect(selectDeclaredTargets(evals, ['dvalin/eval@src/a.js', 'dvalin/eval@src/b.js', 'dvalin/eval@src/B.js']).elsewhere).toEqual([]);
    // One file, exactly: no directory, glob, suffix or empty path.
    for (const path of ['src', 'src/', 'src/*', 'b.js', '', 'src/b.js:2', '../src/b.js']) {
      expect(selectDeclaredTargets(evals, [`dvalin/eval@${path}`]), path).toMatchObject({ targets: [], unmatched: [`dvalin/eval@${path}`] });
    }
    // The file has a finding, and not the one that was named.
    expect(selectDeclaredTargets(evals, ['dvalin/secret@src/a.js']).targets).toEqual([]);
    // An engine's own id may contain the separator.
    expect(selectDeclaredTargets([finding({ ruleId: 'npm:ws@8.0.0' })], ['npm:ws@8.0.0'])).toMatchObject({ matched: ['npm:ws@8.0.0'], elsewhere: [] });
  });
});

describe('a claim that names a file, as text', () => {
  it('is read whole from a trailer and from prose, never widened to the bare id', () => {
    const claim = 'dvalin/eval@app/(shop)/[id]/page.tsx';
    expect(parseDeclarationTrailers(`Dvalin-Declares: rule:${claim}, CVE-2020-8203@api/package-lock.json`))
      .toEqual([claim, 'CVE-2020-8203@api/package-lock.json']);
    // The trailer's line is also prose; reading it twice must not add the unscoped id.
    expect(parseDeclaredIds(`Fix.\n\nDvalin-Declares: rule:${claim}, CVE-2020-8203@api/package-lock.json`))
      .toEqual([claim, 'CVE-2020-8203@api/package-lock.json']);
    expect(parseDeclaredIds('Fixes `rule:dvalin/eval@src/app.js`. Also rule:js/x@lib/y.js.')).toEqual(['dvalin/eval@src/app.js', 'js/x@lib/y.js']);
  });

  it('keeps an empty path, so the claim fails instead of disappearing', () => {
    expect(parseDeclarationTrailers('Dvalin-Declares: rule:dvalin/eval@')).toEqual(['dvalin/eval@']);
  });

  it('does not carry shell, HTML or code-span characters out of a pull request body', () => {
    for (const path of ['a$(id).js', 'a`id`.js', 'a<img>.js', 'a|b.js', 'a&b.js', 'a"b.js']) {
      expect(parseDeclaredIds(`Dvalin-Declares: rule:dvalin/eval@${path}`).join(), path).not.toMatch(/[$`<>|&"]/);
    }
  });

  it('dedupes ids without case and paths with it', () => {
    expect(normalizeDeclaredIds(['rule:dvalin/eval@src/A.js', 'DVALIN/EVAL@./src/A.js', 'dvalin/eval@src/a.js']))
      .toEqual(['dvalin/eval@src/A.js', 'dvalin/eval@src/a.js']);
  });
});

describe('repairing one of several findings of the same rule', () => {
  const judge = (...declaredIds: string[]) => reverifyFixRecord({
    declared: { declaredIds, executor: 'human', origin: 'commit messages', sourceText: declaredIds.join() },
    root: repo,
    base: 'base',
    runChecks: passing,
  });

  beforeEach(() => {
    write('src/other.js', VULNERABLE);
    commit('a second eval');
    git('branch', '-f', 'base');
  });

  it('verifies the file that was claimed, and says which one the verdict does not cover', async () => {
    write('src/app.js', FIXED);
    write('tests/app.test.js', EVAL_REPRO_TEST);
    commit('fix app');

    const scoped = await judge('dvalin/eval@src/app.js');
    expect(scoped.verdict).toBe('verified');
    expect(scoped.targets).toMatchObject({ claimed: 1, reproduced: 1 });
    expect(scoped.notes.join('\n')).toContain('only src/app.js was claimed: base also reports dvalin/eval in src/other.js, which this verdict does not cover');

    const whole = await judge('dvalin/eval');
    expect(whole.verdict).toBe('failed');
    expect(whole.notes.join('\n')).toContain('some remain in src/other.js; a change that repairs only some of them can name the file');
  }, 30_000);

  it('does not let the scope hide a repair that was not made', async () => {
    write('src/app.js', FIXED);
    write('tests/app.test.js', EVAL_REPRO_TEST);
    commit('fix app');
    // Claims the file it left alone.
    expect((await judge('dvalin/eval@src/other.js')).verdict).toBe('failed');
    // Claims a file that never had it.
    const nowhere = await judge('dvalin/eval@src/clean.js');
    expect(nowhere.verdict).toBe('failed');
    expect(nowhere.reasons.join('\n')).toContain('base does report it in src/app.js, src/other.js');
  }, 30_000);

  it('fails a change that moved the call into a file that already had the finding', async () => {
    write('src/app.js', "import { evaluate } from './other.js';\nexport const run = evaluate;\n");
    write('src/other.js', `${VULNERABLE}export function evaluate(input) {\n  return eval(input);\n}\n`);
    commit('move it');
    const report = await judge('dvalin/eval@src/app.js');
    expect(report.verdict).toBe('failed');
    expect(report.record.after.evasion).toEqual([expect.objectContaining({ kind: 'equivalent-sink', path: 'src/other.js' })]);
  }, 30_000);
});

describe('the executor a record can name', () => {
  it('maps a declared bot onto the enum the format already has', () => {
    // Adding enum values would make every older build reject the record, which
    // is the one property the record exists to have.
    expect(recordExecutor('copilot-autofix')).toBe('copilot');
    expect(recordExecutor('human')).toBe('human');
    expect(recordExecutor('dependabot')).toBe('unknown');
    expect(recordExecutor('renovate')).toBe('unknown');
    expect(recordExecutor('snyk')).toBe('unknown');
  });
});

describe('refereeing a change that issued no record', () => {
  it('confirms a repair the change declared, from this run\'s own observations', async () => {
    const targets = await baseTargets();
    expect(targets.map(target => target.ruleId)).toContain('dvalin/eval');
    write('src/app.js', FIXED);
    write('tests/app.test.js', EVAL_REPRO_TEST);
    commit('fix');

    const report = await reverifyFixRecord({
      declared: {
        declaredIds: ['dvalin/eval'],
        executor: 'copilot-autofix',
        origin: 'pull-request-body',
        sourceText: 'Fixes rule:dvalin/eval',
      },
      root: repo,
      base: 'base',
      runChecks: passing,
    });

    expect(report.reasons).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.targets.reproduced).toBeGreaterThan(0);
    expect(report.claimed).toMatchObject({
      kind: 'declared',
      matched: ['dvalin/eval'],
      unmatched: [],
      executor: 'copilot-autofix',
      origin: 'pull-request-body',
    });
    // Nothing was re-derived, and the report says so rather than implying a
    // record was checked.
    expect(report.notes.join(' ')).toMatch(/nothing was re-derived/);
    // The issued record is this run's, and stands on its own offline.
    expect(report.record.executor).toBe('copilot');
    expect(verifyFixRecord(report.record).ok).toBe(true);
    expect(report.determined).toBe(true);
    expect(renderReverification(report)).toContain('· VERIFIED');
    expect(report.verdict).toBe('verified');
  });

  it('refuses to credit an identifier the base commit never had', async () => {
    write('src/app.js', FIXED);
    commit('fix');

    const report = await reverifyFixRecord({
      declared: {
        declaredIds: ['GHSA-jf85-cpcp-j695'],
        executor: 'dependabot',
        origin: 'pull-request-body',
        sourceText: 'Bumps lodash. Fixes GHSA-jf85-cpcp-j695.',
      },
      root: repo,
      base: 'base',
      runChecks: passing,
    });

    expect(report.ok).toBe(false);
    expect(report.reasons.join(' ')).toMatch(/GHSA-jf85-cpcp-j695 names no finding on base/);
    expect(report.targets.reproduced).toBe(0);
    expect((report.claimed as { unmatched: string[] }).unmatched).toEqual(['GHSA-jf85-cpcp-j695']);
  });

  it('says a change that declared nothing has NOT been shown to repair anything', async () => {
    write('src/app.js', FIXED);
    commit('fix');

    const report = await reverifyFixRecord({
      declared: { declaredIds: [], executor: 'dependabot', origin: 'pull-request-body', sourceText: 'Bump the lockfile.' },
      root: repo,
      base: 'base',
      runChecks: passing,
    });

    // Nothing blocks — it introduced nothing and the checks pass — but the
    // report must not let that read as a verified repair.
    expect(report.ok).toBe(true);
    expect(report.determined).toBe(false);
    expect(report.notes.join(' ')).toMatch(/declares no finding it repairs, so whether it repairs anything is NOT DETERMINED/);
    expect(report.targets).toMatchObject({ claimed: 0, reproduced: 0 });
    // The headline a reviewer skims must not say CONFIRMED.
    expect(renderReverification(report)).toContain('NOT DETERMINED');
    // Not anywhere in the output, headline included: the fresh record names no
    // target, so the line a reviewer skims must not carry the word either.
    expect(renderReverification(report)).not.toContain('· VERIFIED');
    expect(report.verdict).toBe('not-determined');
  });

  it('does not confirm a declared repair that left the finding in place', async () => {
    // The declaration is true about what it names; the code did not change.
    write('README.md', 'Fixed, honest.\n');
    commit('claim without a change');

    const report = await reverifyFixRecord({
      declared: {
        declaredIds: ['dvalin/eval'],
        executor: 'snyk',
        origin: 'pull-request-body',
        sourceText: 'Fixes rule:dvalin/eval',
      },
      root: repo,
      base: 'base',
      runChecks: passing,
    });

    expect(report.ok).toBe(false);
    expect(report.record.after.remainingTargets.length).toBeGreaterThan(0);
    expect(report.record.verdict.verified).toBe(false);
  });

  it('judges the change under the base commit\'s policy, not its own', async () => {
    // The same rule a record gets: a pull request that relaxes the gate it is
    // about to be measured by is measured by the old one.
    write('src/app.js', FIXED);
    write('dvalin.security.json', JSON.stringify({ ...POLICY, gate: { severity: 'none', mode: 'new' }, checks: [] }, null, 2));
    commit('fix and relax the gate');

    const report = await reverifyFixRecord({
      declared: { declaredIds: ['dvalin/eval'], executor: 'dependabot', origin: 'pull-request-body', sourceText: 'rule:dvalin/eval' },
      root: repo,
      base: 'base',
      runChecks: passing,
    });

    expect(report.base.policy).toBe('base');
    expect(report.record.gate).toEqual({ threshold: 'high', mode: 'new' });
    expect(report.notes.join(' ')).toMatch(/edits dvalin\.security\.json/);
  });

  it('takes exactly one claim', async () => {
    const both = reverifyFixRecord({
      claim: {},
      declared: { declaredIds: [], executor: 'unknown', origin: 'x', sourceText: '' },
      root: repo,
      base: 'base',
    });
    await expect(both).rejects.toThrow(/exactly one claim/);
    await expect(reverifyFixRecord({ root: repo, base: 'base' })).rejects.toThrow(/exactly one claim/);
  });
});

describe('the referee command', () => {
  const referee = () => buildDvalinProgram().commands.find(command => command.name() === 'referee');

  it('is registered on the dvalin binary', () => {
    expect(referee()).toBeDefined();
  });

  it('requires a base to measure the change against', () => {
    const base = referee()!.options.find(option => option.long === '--base');
    expect(base?.required).toBe(true);
  });

  it('takes the text to read, the identifiers, and who wrote the change', () => {
    const flags = referee()!.options.map(option => option.long);
    for (const flag of ['--claims-from', '--declare', '--executor', '--record', '--json']) {
      expect(flags).toContain(flag);
    }
  });

  it('does not offer --trusted-key, which has nothing to check here', () => {
    // A declared claim carries no signature. Offering the flag would imply one
    // could be checked.
    expect(referee()!.options.map(option => option.long)).not.toContain('--trusted-key');
  });
});

describe('the Dvalin-Declares trailer', () => {
  it('names the trailer it documents', () => {
    expect(DECLARATION_TRAILER).toBe('Dvalin-Declares');
  });

  it('reads the identifiers on the line, however they are separated', () => {
    expect(parseDeclarationTrailers('Fixes it.\nDvalin-Declares: GHSA-jf85-cpcp-j695, CVE-2020-8203\n'))
      .toEqual(['GHSA-jf85-cpcp-j695', 'CVE-2020-8203']);
    expect(parseDeclarationTrailers('Dvalin-Declares: GHSA-jf85-cpcp-j695 CVE-2020-8203'))
      .toEqual(['GHSA-jf85-cpcp-j695', 'CVE-2020-8203']);
  });

  it('takes a rule id in any shape, which the prose patterns cannot', () => {
    // The reason the trailer does not reuse ADVISORY_PATTERN / RULE_PATTERN: a
    // finding's rule id is whatever its engine calls it, and requiring the
    // prose shapes here would ignore a deliberate claim.
    expect(parseDeclarationTrailers('Dvalin-Declares: dvalin/eval')).toEqual(['dvalin/eval']);
    expect(parseDeclarationTrailers('Dvalin-Declares: `rule:dvalin/eval`, dvalin/secret.'))
      .toEqual(['dvalin/eval', 'dvalin/secret']);
  });

  it('accepts the key in any case, on its own line only', () => {
    expect(parseDeclarationTrailers('dvalin-declares: GHSA-jf85-cpcp-j695')).toEqual(['GHSA-jf85-cpcp-j695']);
    expect(parseDeclarationTrailers('  Dvalin-Declares: GHSA-jf85-cpcp-j695')).toEqual(['GHSA-jf85-cpcp-j695']);
    // Mid-sentence it is prose about a trailer, not a trailer.
    expect(parseDeclarationTrailers('as in Dvalin-Declares: GHSA-jf85-cpcp-j695 above')).toEqual([]);
  });

  it('ignores a trailer the change is quoting from somewhere else', () => {
    // Somebody else's claim, pasted in. Same rule as prose, same reason.
    expect(parseDeclarationTrailers('<details><blockquote>\nDvalin-Declares: GHSA-jf85-cpcp-j695\n</blockquote></details>')).toEqual([]);
    expect(parseDeclarationTrailers('> Dvalin-Declares: GHSA-jf85-cpcp-j695')).toEqual([]);
  });

  it('ignores a trailer that is being shown rather than issued', () => {
    // Found on the pull request that added the trailer: its own body documented
    // the feature in a fenced block, and reading that body declared all three
    // example ids -- one of which was genuinely present on main. Documenting
    // the feature would have failed the pull request that added it.
    for (const fence of ['```', '~~~', '````', '```sh']) {
      const close = fence.replace(/[^`~]/g, '');
      expect(parseDeclarationTrailers(`${fence}\nDvalin-Declares: GHSA-jf85-cpcp-j695\n${close}`), fence).toEqual([]);
    }
    // A real trailer outside the fence is still read.
    expect(parseDeclarationTrailers('```\nDvalin-Declares: GHSA-jf85-cpcp-j695\n```\n\nDvalin-Declares: CVE-2020-8203'))
      .toEqual(['CVE-2020-8203']);
    // An unclosed fence takes the rest of the text with it, and no more.
    expect(parseDeclarationTrailers('Dvalin-Declares: CVE-2020-8203\n```\nDvalin-Declares: GHSA-jf85-cpcp-j695'))
      .toEqual(['CVE-2020-8203']);
  });

  it('leaves fences alone when reading prose', () => {
    // Deliberately asymmetric. A bot can name an advisory solely inside a fence
    // -- a commit list, a diff -- where it is a mention like any other, not a
    // line being issued. Dropping those would lose real claims.
    expect(parseDeclaredIds('```\ndeps: GHSA-jf85-cpcp-j695\n```')).toEqual(['GHSA-jf85-cpcp-j695']);
  });

  it('reads nothing from an empty trailer, and nothing from prose', () => {
    expect(parseDeclarationTrailers('Dvalin-Declares:')).toEqual([]);
    expect(parseDeclarationTrailers('Dvalin-Declares:    \n')).toEqual([]);
    // The whole point: prose naming a real advisory is not a claim.
    expect(parseDeclarationTrailers('This explains CVE-2026-137199 at length.')).toEqual([]);
  });

  it('counts one identifier named twice, in either place, as one claim', () => {
    expect(parseDeclarationTrailers('Dvalin-Declares: GHSA-JF85-CPCP-J695\nDvalin-Declares: ghsa-jf85-cpcp-j695'))
      .toEqual(['GHSA-JF85-CPCP-J695']);
  });

  it('is also picked up by the prose reader, so a claim is never missed', () => {
    expect(parseDeclaredIds('Dvalin-Declares: dvalin/eval')).toEqual(['dvalin/eval']);
  });
});

describe('naming where a claim was read from', () => {
  it('shows the file, not the runner directory it happened to be in', () => {
    const temporary = path.join(os.tmpdir(), 'dvalin.x1', 'dvalin-referee-claims.txt');
    expect(claimOrigin(temporary)).toBe('dvalin-referee-claims.txt');
    expect(claimOrigin(temporary, true)).toBe('dvalin-referee-claims.txt (Dvalin-Declares trailers only)');
    expect(claimOrigin('claims/pr.md')).toBe('claims/pr.md');
  });
});
