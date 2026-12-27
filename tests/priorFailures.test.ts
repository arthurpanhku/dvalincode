import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FailedTestReader, newlyFailed } from '../src/security/failedTests.js';
import { buildFixRecord, fixRecordVerdict, renderFixRecord, verifyFixRecord } from '../src/security/fixRecord.js';
import { reverifyFixRecord } from '../src/security/reverify.js';
import { EVAL_REPRO_TEST, NODE_TEST_PACKAGE } from './reproFixture.js';

const read = (output: string, roots: string[] = []) => {
  const reader = new FailedTestReader(roots);
  // Split where chunks could fall, to show that it does not matter.
  for (let at = 0; at < output.length; at += 7) reader.read(Buffer.from(output.slice(at, at + 7)));
  const names = reader.done();
  return names && Object.fromEntries(names);
};

describe('reading which tests failed', () => {
  it.each([
    ['go test', '--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.01s)\n    --- FAIL: TestB/sub_1 (0.00s)\nFAIL\nFAIL\texample.com/x\t0.6s\nFAIL\texample.com/y [build failed]\n', { TestB: 1, 'TestB/sub_1': 1, 'example.com/x': 1, 'example.com/y [build failed]': 1 }],
    ['pytest', 'FAILED tests/test_a.py::test_b[x y] - AssertionError: 1\nERROR tests/test_c.py - ImportError\n1 failed, 3 passed in 0.12s\n', { 'tests/test_a.py::test_b[x y]': 1, 'tests/test_c.py': 1 }],
    ['unittest', 'FAIL: test_x (pkg.T.test_x)\n', { 'FAIL: test_x (pkg.T.test_x)': 1 }],
    ['jest', 'FAIL test/a.test.js (5.2 s)\n  ● suite › does it\n', { 'test/a.test.js': 1, '● suite › does it': 1 }],
    ['vitest', ' FAIL  tests/a.test.ts > suite > does it\n     × does it 12ms\n', { 'tests/a.test.ts > suite > does it': 1, 'does it': 1 }],
    ['node --test', '✖ does it (1.25ms)\n', { 'does it': 1 }],
    ['TAP', 'ok 1 - fine\nnot ok 2 - does it\n', { 'does it': 1 }],
    ['mocha', '    ✓ fine\n    3) does it\n', { 'does it': 1 }],
    ['cargo', 'test a::b ... ok\ntest a::c ... FAILED\nerror: test failed, to rerun pass `--lib`\n', { 'a::c': 1, 'error: test failed, to rerun pass `--lib`': 1 }],
    ['tsc', 'src/a.ts(12,3): error TS2322: no.\n', { 'src/a.ts error TS2322: no.': 1 }],
  ])('%s', (_name, output, expected) => {
    expect(read(output)).toEqual(expected);
  });

  it('ignores colors and the directory the run was in, and says when it found nothing', () => {
    expect(read('\u001b[31m✖ /tmp/x/a.js works (3ms)\u001b[39m\n', ['/tmp/x'])).toEqual({ './a.js works': 1 });
    expect(read('Segmentation fault\n')).toBeUndefined();
  });

  it('counts, so a second failure of the same name is new', () => {
    expect(newlyFailed(new Map([['works', 1]]), new Map([['works', 2]]))).toEqual(['works']);
    expect(newlyFailed(new Map([['works', 1], ['other', 1]]), new Map([['works', 1]]))).toEqual([]);
  });
});

describe('a check that was failing before the change', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  const write = (file: string, content: string) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), content);
  };
  const commit = (message: string) => { git('add', '-A'); git('commit', '-q', '-m', message); };
  const testFile = (name: string, body: string) => `import test from 'node:test';\nimport assert from 'node:assert';\n${body.includes('run(') ? "import { run } from '../src/app.js';\n" : ''}test('${name}', () => ${body});\n`;
  const FIXED = 'export function run(input) {\n  return JSON.parse(input);\n}\n';
  const judge = (...declaredIds: string[]) => reverifyFixRecord({
    declared: { declaredIds: declaredIds.length ? declaredIds : ['dvalin/eval'], executor: 'human', origin: 'test', sourceText: '' },
    root: repo,
    base: 'base',
  });

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-prior-')));
    vi.stubEnv('DVALINCODE_HOME', path.join(repo, '..', `${path.basename(repo)}-home`));
    // Otherwise the inner `node --test` believes it is part of this run.
    vi.stubEnv('NODE_TEST_CONTEXT', undefined);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    write('dvalin.security.json', JSON.stringify({ version: 1, scanners: ['builtin'], gate: { severity: 'high', mode: 'new' }, checks: ['test'] }));
    write('package.json', NODE_TEST_PACKAGE);
    write('src/app.js', 'export function run(input) {\n  return eval(input);\n}\n');
    write('tests/old.test.js', testFile('has always failed', 'assert.equal(1, 2)'));
    commit('base');
    git('branch', 'base');
    write('src/app.js', FIXED);
    write('tests/app.test.js', EVAL_REPRO_TEST);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(repo, { recursive: true, force: true });
    rmSync(`${repo}-home`, { recursive: true, force: true });
  });

  it('is neither held against a real fix nor allowed to verify it', async () => {
    commit('fix');
    const report = await judge();
    expect(report.verdict).toBe('not-determined');
    expect(report.ok).toBe(false);
    expect(report.record.checks.find(check => check.kind === 'test')).toMatchObject({ passed: false, exitCode: 1, before: { exitCode: 1 } });
    expect(report.record.verdict.verified).toBe(false);
    expect(verifyFixRecord(report.record).ok).toBe(true);
    expect(renderFixRecord(report.record)).toContain('was already failing before the change');
    expect(report.notes.join('\n')).toContain('was already failing');
    expect(git('worktree', 'list').trim().split('\n')).toHaveLength(1);
  }, 30_000);

  it('still fails a change that breaks another test', async () => {
    write('tests/other.test.js', testFile('evaluates', "assert.equal(run('1+1'), 2)"));
    commit('fix, and a test that it breaks');
    const report = await judge();
    expect(report.verdict).toBe('failed');
    expect(report.notes.join('\n')).toMatch(/\d+ failure\(s\) are new with this change/);
  }, 30_000);

  it('still fails a change whose target remains', async () => {
    git('checkout', '-q', 'base', '--', 'src/app.js');
    commit('no fix');
    expect((await judge()).verdict).toBe('failed');
  }, 30_000);

  it('does not excuse a failure when the change edits its dependencies', async () => {
    write('package.json', `${NODE_TEST_PACKAGE.trimEnd().replace(/\}$/, '')},"dependencies":{}}\n`);
    commit('fix and upgrade');
    const report = await judge();
    expect(report.verdict).toBe('failed');
    expect(report.notes.join('\n')).toContain('the change edits package.json');
  }, 30_000);

  it('does not excuse a failure it cannot name', async () => {
    write('package.json', '{"type":"module","scripts":{"test":"node -e \\"process.exit(1)\\""}}\n');
    write('src/app.js', 'export function run(input) {\n  return eval(input);\n}\n');
    commit('base with a silent failure');
    git('branch', '-f', 'base');
    write('src/app.js', FIXED);
    commit('fix');
    const report = await judge();
    expect(report.verdict).toBe('failed');
    expect(report.notes.join('\n')).toContain('could not be read from its output');
  }, 30_000);
});

describe('a record that says a check was failing before', () => {
  const scan = { scanId: 's', completedAt: '2026-01-01T00:00:00Z', coverage: { status: 'complete' as const, scanners: [], exclusions: [], deferred: [], notes: [] } };
  const target = { fingerprint: 'f', targetFingerprint: 't', findingId: 'i', source: 'OSV-Scanner', scanner: 'osv-scanner' as const, ruleId: 'CVE-2020-8203', severity: 'error' as const, message: 'm', path: 'package-lock.json', tags: [] };
  const verdict = (check: { exitCode: number | null; before?: { exitCode: number } }, remaining = false) => {
    const record = buildFixRecord({
      projectId: 'p',
      before: { ...scan, targets: [target] },
      after: { ...scan, remainingTargets: remaining ? [target] : [] },
      regression: { gate: { threshold: 'high', mode: 'new' }, introduced: [] },
      evasion: [],
      checks: [{ kind: 'test', command: 'npm run test', passed: false, ...check }],
    });
    expect(record.verdict.verified).toBe(false);
    return fixRecordVerdict(record);
  };

  it('is never verified, and only softens that one failure', () => {
    expect(verdict({ exitCode: 1 })).toBe('failed');
    expect(verdict({ exitCode: 1, before: { exitCode: 1 } })).toBe('not-determined');
    expect(verdict({ exitCode: 1, before: { exitCode: 2 } })).toBe('failed');
    expect(verdict({ exitCode: null, before: { exitCode: 0 } })).toBe('failed');
    expect(verdict({ exitCode: 1, before: { exitCode: 1 } }, true)).toBe('failed');
  });
});
