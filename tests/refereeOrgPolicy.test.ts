import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { permissivePolicy, policyHash, resolvePolicy, type OrgPolicyInput, type ResolvedPolicy } from '../src/core/policy.js';
import { hashFiles } from '../src/remediation/reproduce.js';
import { runDvalinScanSuite } from '../src/remediation/scannerSuite.js';
import { snapshotFinding } from '../src/security/contracts.js';
import { buildFixRecord } from '../src/security/fixRecord.js';
import { reverifyFixRecord } from '../src/security/reverify.js';
import { EVAL_REPRO_TEST } from './reproFixture.js';

/**
 * The referee obeys the org policy committed at base, not the change's own.
 *
 * It read the one in the checkout, so a pull request could free its own checks
 * from the policy by deleting it. Nothing here stubs the checks: whether the
 * project's command started is the property.
 */
const VULNERABLE = 'export function run(input) {\n  return eval(input);\n}\n';
const FIXED = 'export function run(input) {\n  return JSON.parse(input);\n}\n';
const NO_NPM: OrgPolicyInput = { commands: { deny: ['^npm\\b'] } };
const NO_NODE: OrgPolicyInput = { commands: { deny: ['^node\\b'] } };
const NOTE = /edits dvalin\.policy\.json/;

let repo: string;
let home: string;

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const marker = () => path.join(repo, 'check-ran');

function write(file: string, content: string): void {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), content);
}

function orgPolicy(policy: OrgPolicyInput | null): void {
  if (policy) write('dvalin.policy.json', JSON.stringify(policy));
  else rmSync(path.join(repo, 'dvalin.policy.json'), { force: true });
}

function commit(message: string): void {
  git('add', '-A');
  git('commit', '-q', '-m', message);
}

/** A base under one org policy, and a head that fixes the eval and carries another. */
function change(policy: { base: OrgPolicyInput | null; head: OrgPolicyInput | null }, files: Record<string, string> = {}): void {
  orgPolicy(policy.base);
  commit('base');
  git('branch', 'base');
  orgPolicy(policy.head);
  write('src/app.js', FIXED);
  for (const [file, content] of Object.entries(files)) write(file, content);
  commit('fix');
}

const referee = (extra: Partial<Parameters<typeof reverifyFixRecord>[0]> = {}) => reverifyFixRecord({
  declared: { declaredIds: ['dvalin/eval'], executor: 'human', origin: 'commit messages', sourceText: 'Dvalin-Declares: rule:dvalin/eval' },
  root: repo,
  base: 'base',
  ...extra,
});

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-base-policy-')));
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-base-policy-home-')));
  vi.stubEnv('DVALINCODE_HOME', home);
  vi.stubEnv('DVALINCODE_POLICY_FILE', path.join(home, 'absent.json'));
  vi.stubEnv('DVALINCODE_RUNTIME_POLICY_FILE', '');
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  write('.gitignore', 'check-ran\n');
  write('package.json', '{"type":"module","scripts":{"test":"node check.js"}}\n');
  write('check.js', "import { writeFileSync } from 'node:fs';\nwriteFileSync('check-ran', 'ran');\n");
  write('dvalin.security.json', JSON.stringify({
    version: 1, scanners: ['builtin'], gate: { severity: 'high', mode: 'new' }, checks: ['test'], reproduce: 'node --test {files}',
  }));
  write('src/app.js', VULNERABLE);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repo, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('the referee runs under the base commit\'s org policy', () => {
  it.each([
    ['keeps it', NO_NPM, false],
    ['deletes it', null, true],
    ['relaxes it', { network: 'on' } as OrgPolicyInput, true],
  ])('blocks a check base denies when the change %s', async (_name, head, edited) => {
    change({ base: NO_NPM, head });
    const report = await referee();

    expect(existsSync(marker())).toBe(false);
    expect(report.record.checks).toEqual([expect.objectContaining({ kind: 'test', exitCode: null, passed: false })]);
    expect(report.verdict).toBe('failed');
    // The record names the policy the run obeyed, not the one the change brought.
    expect(report.record.policyHash).toBe(policyHash(resolvePolicy([NO_NPM])));
    expect(NOTE.test(report.notes.join('\n'))).toBe(edited);
  }, 30_000);

  it('runs the check when base allows it, so the policy is what stopped it', async () => {
    change({ base: null, head: null });
    const report = await referee();
    expect(existsSync(marker())).toBe(true);
    expect(report.record.checks).toEqual([expect.objectContaining({ kind: 'test', passed: true })]);
    expect(report.notes.join('\n')).not.toMatch(NOTE);
  }, 30_000);

  it.each([
    ['in place', {}, true],
    ['with the suppressions it adds undone', { '.semgrepignore': 'src/\n' }, false],
  ])('scans both revisions under it, the head %s', async (_name, files, inPlace) => {
    change({ base: NO_NPM, head: null }, files);
    const seen: Array<{ cwd: string; policy?: ResolvedPolicy }> = [];
    await referee({ runScan: (cwd, options) => { seen.push({ cwd, policy: options.policy }); return runDvalinScanSuite(cwd, options); } });
    expect(seen.map(scan => scan.policy)).toEqual([resolvePolicy([NO_NPM]), resolvePolicy([NO_NPM])]);
    expect(seen[1]!.cwd === repo).toBe(inPlace);
  }, 30_000);

  // Tightening shows which policy the second run obeyed: under the change's own
  // it would be blocked, and no run after the first would count.
  it('judges a reproduction brought by the change under it, on both sides of the fix', async () => {
    change({ base: null, head: NO_NODE }, { 'tests/app.test.js': EVAL_REPRO_TEST });
    const report = await referee();
    expect(report.reasons).toEqual([]);
    expect(report.verdict).toBe('verified');
    expect(report.record.policyHash).toBe(policyHash(permissivePolicy()));
    expect(report.notes.join('\n')).toMatch(NOTE);
  }, 30_000);

  it('re-runs a record\'s reproduction under it, on both sides of the fix', async () => {
    const targets = (await runDvalinScanSuite(repo, { scanners: ['builtin'] })).findings.map(snapshotFinding);
    change({ base: null, head: NO_NODE }, { 'tests/app.test.js': EVAL_REPRO_TEST });
    const coverage = { status: 'complete' as const, scanners: [], exclusions: [], deferred: [], notes: [] };
    const claim = buildFixRecord({
      projectId: 'p',
      executor: 'codex',
      before: { scanId: 'a', completedAt: '2026-01-01T00:00:00Z', coverage, targets },
      after: { scanId: 'b', completedAt: '2026-01-01T00:01:00Z', coverage, remainingTargets: [] },
      regression: { gate: { threshold: 'high', mode: 'new' }, introduced: [] },
      checks: [{ kind: 'test', command: 'npm run test', exitCode: 0, passed: true }],
      reproduction: {
        status: 'reproduced',
        command: 'ignored',
        tests: await hashFiles(repo, ['tests/app.test.js']),
        before: { exitCode: 1 },
        after: { exitCode: 0 },
      },
    });
    const report = await reverifyFixRecord({ claim, root: repo, base: 'base' });
    expect(report.reproduction).toMatchObject({ status: 'confirmed', after: { exitCode: 0 } });
    // The change's policy file moved with the revert; it is back.
    expect(JSON.parse(readFileSync(path.join(repo, 'dvalin.policy.json'), 'utf8'))).toEqual(NO_NODE);
  }, 30_000);

  it('still narrows it by the machine policy, which no change can edit', async () => {
    const machine = path.join(home, 'machine.json');
    writeFileSync(machine, JSON.stringify(NO_NPM));
    vi.stubEnv('DVALINCODE_POLICY_FILE', machine);
    change({ base: { network: 'on' }, head: null });
    const report = await referee();
    expect(existsSync(marker())).toBe(false);
    expect(report.record.policyHash).toBe(policyHash(resolvePolicy([NO_NPM])));
  }, 30_000);
});
