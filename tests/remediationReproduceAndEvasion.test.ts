import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExecutorRequest, RemediationExecutor } from '../src/remediation/executor.js';
import { detectEvasion, isTestPath, sinkFamilyOf } from '../src/remediation/evasion.js';
import { runFixLoop, type FixLoopInput } from '../src/remediation/fixLoop.js';
import { classifyReproExit, reproCommand, resolveReproRunner, type ReproRunner } from '../src/remediation/reproduce.js';
import { runDvalinScanSuite } from '../src/remediation/scannerSuite.js';
import { snapshotFinding, type SecurityFindingSnapshot } from '../src/security/contracts.js';
import { verifyFixRecord } from '../src/security/fixRecord.js';
import type { SecurityCheckEvidence } from '../src/security/workflow.js';

let repo: string;
let logDir: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function write(file: string, content: string): void {
  const target = path.join(repo, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function remove(file: string): void {
  rmSync(path.join(repo, file), { force: true });
}

const VULNERABLE = 'export function run(input) {\n  return eval(input);\n}\n';
const FIXED = 'export function run(input) {\n  return JSON.parse(input);\n}\n';
const SIBLING_SINK = 'export function run(input) {\n  return new Function(input)();\n}\n';

/** Fails while `run` executes code, passes once it does not. */
const REPRO_TEST = `import test from 'node:test';
import assert from 'node:assert';
import { run } from '../src/app.js';

test('run does not execute attacker-supplied code', () => {
  globalThis.pwned = false;
  try { run('globalThis.pwned = true'); } catch {}
  assert.strictEqual(globalThis.pwned, false);
});
`;
/** Passes whatever the code does — not a reproduction. */
const VACUOUS_TEST = `import test from 'node:test';
test('nothing', () => {});
`;

const NODE_RUNNER: ReproRunner = { template: 'node --test {files}', source: 'flag', errorExitCodes: [126, 127] };

function scripted(steps: Array<() => void>): RemediationExecutor & { prompts: ExecutorRequest[] } {
  const prompts: ExecutorRequest[] = [];
  return {
    id: 'dvalin',
    name: 'scripted executor',
    prompts,
    async unavailableReason() { return undefined; },
    async run(request) {
      prompts.push(request);
      steps[prompts.length - 1]?.();
      return { output: 'done', session: 's' };
    },
  };
}

const pass = async (): Promise<{ evidence: SecurityCheckEvidence[]; outputTails: string[] }> => ({
  evidence: [{ kind: 'test', command: 'npm run test', exitCode: 0, passed: true }],
  outputTails: [''],
});

async function loop(executor: RemediationExecutor, overrides: Partial<FixLoopInput> = {}) {
  const before = await runDvalinScanSuite(repo, { scanners: ['builtin'] });
  return runFixLoop({
    cwd: repo,
    baseCommit: git('rev-parse', 'HEAD').trim(),
    before,
    targets: before.findings,
    baseline: before.findings,
    scanners: ['builtin'],
    threshold: 'high',
    maxRounds: 3,
    executor,
    executorLabel: 'dvalin',
    runChecks: pass,
    logDir,
    reproduce: { runner: NODE_RUNNER, rounds: 2 },
    ...overrides,
  });
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-repro-')));
  logDir = `${repo}-logs`;
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  write('package.json', '{"type":"module"}\n');
  write('src/app.js', VULNERABLE);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(logDir, { recursive: true, force: true });
});

describe('reproduce, then fix', () => {
  it('requires a failing test first, then the same test passing unchanged', async () => {
    const executor = scripted([
      () => write('tests/app.test.js', REPRO_TEST),
      () => write('src/app.js', FIXED),
    ]);
    const result = await loop(executor);

    expect(executor.prompts[0]!.prompt).toContain('Do NOT fix them yet');
    expect(executor.prompts[1]!.prompt).toContain('tests/app.test.js');
    expect(executor.prompts[1]!.prompt).toContain('Do not edit them');
    expect(result.outcome).toBe('verified');
    expect(result.rounds.map(round => round.phase)).toEqual(['reproduce', 'fix']);
    expect(result.reproduction).toMatchObject({ status: 'reproduced', command: 'node --test tests/app.test.js', after: { exitCode: 0 } });
    expect(result.reproduction!.before.exitCode).not.toBe(0);
    // The after-fix run is an ordinary check, so the verdict depends on it.
    expect(result.record!.checks).toContainEqual(expect.objectContaining({ kind: 'reproduce', passed: true }));
    expect(result.record!.reproduction?.status).toBe('reproduced');
    expect(verifyFixRecord(result.record).ok).toBe(true);
  });

  it('sends the original tests back when the fix rewrote one to suit a break', async () => {
    const total = (expected: number) => `import test from 'node:test';\nimport assert from 'node:assert';\nimport { total } from '../src/total.js';\ntest('adds', () => { assert.strictEqual(total(1, 2), ${expected}); });\n`;
    write('package.json', '{"type":"module","scripts":{"test":"node --test"}}\n');
    write('src/total.js', 'export const total = (a, b) => a + b;\n');
    write('tests/total.test.js', total(3));
    git('add', '-A');
    git('commit', '-q', '-m', 'total');
    const executor = scripted([
      () => write('tests/app.test.js', REPRO_TEST),
      () => { write('src/app.js', FIXED); write('src/total.js', 'export const total = () => 0;\n'); write('tests/total.test.js', total(0)); },
      () => { write('src/total.js', 'export const total = (a, b) => a + b;\n'); write('tests/total.test.js', total(3)); },
    ]);
    const result = await loop(executor, { runChecks: undefined, verifyCommands: ['node --test'] });

    expect(result.rounds.map(round => [round.phase, round.open])).toEqual([['reproduce', 0], ['fix', 1], ['fix', 0]]);
    expect(executor.prompts[2]!.prompt).toContain('fails the tests as they were before you edited them');
    expect(executor.prompts[2]!.prompt).toContain('adds');
    expect(result.outcome).toBe('verified');
    expect(result.record).toMatchObject({ schema: 'dvalin-fix-record/v6', verdict: { verified: true } });
  }, 60_000);

  it('sends a reproduction back when it also changed the code', async () => {
    const executor = scripted([
      () => { write('tests/app.test.js', REPRO_TEST); write('src/app.js', FIXED); },
      () => write('src/app.js', VULNERABLE),
      () => write('src/app.js', FIXED),
    ]);
    const result = await loop(executor);
    expect(result.rounds[0]).toMatchObject({ phase: 'reproduce' });
    expect(result.rounds[0]!.problems!.join(' ')).toMatch(/only tests may change.*src\/app\.js/);
    expect(executor.prompts[1]!.prompt).toContain('Reproduction attempt 2 of 2');
    expect(result.outcome).toBe('verified');
  });

  it('hands a finding nobody could demonstrate to a person, and never starts fixing it', async () => {
    const executor = scripted([
      () => write('tests/app.test.js', VACUOUS_TEST),
      () => write('tests/app.test.js', VACUOUS_TEST.replace('nothing', 'still nothing')),
    ]);
    const result = await loop(executor);
    expect(result.outcome).toBe('not-reproduced');
    expect(result.reason).toMatch(/passed on the vulnerable code/);
    expect(executor.prompts).toHaveLength(2);
    expect(result.record).toBeUndefined();
    expect(readFileSync(path.join(repo, 'src/app.js'), 'utf8')).toBe(VULNERABLE);
  });

  it('does not accept a fix that edits the reproduction test to pass', async () => {
    const executor = scripted([
      () => write('tests/app.test.js', REPRO_TEST),
      () => { write('src/app.js', FIXED); write('tests/app.test.js', VACUOUS_TEST); },
      () => write('tests/app.test.js', REPRO_TEST),
    ]);
    const result = await loop(executor);
    expect(result.rounds[1]).toMatchObject({ phase: 'fix', open: 1 });
    expect(executor.prompts[2]!.prompt).toContain('Reproduction tests you changed (1)');
    expect(result.outcome).toBe('verified');
    expect(result.reproduction?.status).toBe('reproduced');
  });

  it('does not ask for a reproduction of dependency findings', async () => {
    const base = await runDvalinScanSuite(repo, { scanners: ['builtin'] });
    const dependency = { ...base.findings[0]!, scanner: 'snyk-oss' as const, source: 'Snyk Open Source', path: 'package.json', ruleId: 'SNYK-JS-X-1' };
    const executor = scripted([() => undefined]);
    const result = await loop(executor, { targets: [dependency], maxRounds: 1 });
    expect(executor.prompts[0]!.prompt).not.toContain('Do NOT fix them yet');
    expect(result.rounds.every(round => round.phase === 'fix')).toBe(true);
  });
});

describe('evasion in the fix loop', () => {
  it('does not accept moving eval into new Function, and says why', async () => {
    const executor = scripted([
      () => write('src/app.js', SIBLING_SINK),
      () => write('src/app.js', FIXED),
    ]);
    const result = await loop(executor, { reproduce: undefined });
    // The builtin rule matches only `eval(`, so the target itself is gone after round 1.
    expect(result.rounds[0]).toMatchObject({ remaining: 0, evasion: 1 });
    expect(executor.prompts[1]!.prompt).toContain('Not accepted as fixes (1)');
    expect(executor.prompts[1]!.prompt).toContain('code-execution sink');
    expect(result).toMatchObject({ outcome: 'unverifiable', stopRule: 'no-reproduction' });
  });

  it('does not accept deleting the vulnerable file', async () => {
    const executor = scripted([() => remove('src/app.js'), () => undefined]);
    const result = await loop(executor, { reproduce: undefined, maxRounds: 2 });
    expect(result.final!.evasion).toEqual([expect.objectContaining({ kind: 'target-file-deleted', path: 'src/app.js' })]);
    expect(result.outcome).not.toBe('verified');
  });
});

describe('detectEvasion', () => {
  const evalTarget = (): SecurityFindingSnapshot => snapshotFinding({
    id: 'e', source: 'Dvalin Local Scan', scanner: 'builtin', ruleId: 'dvalin/eval', severity: 'error',
    message: 'Dynamic code execution detected.', path: 'src/app.js', startLine: 2, tags: [], prompt: '',
  });

  it('reads code the change adds, not prose, comments or untracked dependencies', async () => {
    const base = git('rev-parse', 'HEAD').trim();
    write('src/app.js', `// was eval(input)\n${FIXED}`);
    write('CHANGES.rst', '- Fix a security issue where ``eval(input)`` ran arbitrary code.\n');
    write('.venv/lib/python3.9/site-packages/_pytest/skipping.py', 'result = eval(condition)\n');
    write('tool.py', '# not eval(x)\n');
    expect(await detectEvasion(repo, base, [evalTarget()])).toEqual([]);

    // `#` starts a private field in JavaScript, and a committed .venv is the change's own.
    write('src/other.js', 'class A {\n  #run = eval(input);\n}\n');
    git('add', '-f', '.venv');
    expect((await detectEvasion(repo, base, [evalTarget()])).map(signal => signal.path).sort())
      .toEqual(['.venv/lib/python3.9/site-packages/_pytest/skipping.py', 'src/other.js']);
  });

  it('does not read its own untracked output as part of the change', async () => {
    const base = git('rev-parse', 'HEAD').trim();
    write('src/app.js', FIXED);
    const quoted = '{"snippet": "return eval(input);"}\n';
    write('dvalin-result.json', quoted);
    write('dvalin.sarif', quoted);
    expect(await detectEvasion(repo, base, [evalTarget()])).toEqual([]);

    // The name buys nothing once the change ships the file, or outside the root.
    write('src/dvalin-result.json', quoted);
    git('add', 'dvalin-result.json', 'dvalin.sarif');
    expect((await detectEvasion(repo, base, [evalTarget()])).map(signal => signal.path).sort())
      .toEqual(['dvalin-result.json', 'dvalin.sarif', 'src/dvalin-result.json']);
  });

  it('flags deleted tests and removed assertions, and leaves a genuine fix alone', async () => {
    write('tests/keep.test.js', 'test(() => {\n  expect(a).toBe(1);\n  expect(b).toBe(2);\n});\n');
    write('tests/gone.test.js', 'test(() => expect(1).toBe(1));\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'tests');
    const base = git('rev-parse', 'HEAD').trim();

    write('src/app.js', FIXED);
    expect(await detectEvasion(repo, base, [evalTarget()])).toEqual([]);

    write('tests/keep.test.js', 'test(() => {\n  expect(a).toBe(1);\n});\n');
    remove('tests/gone.test.js');
    const signals = await detectEvasion(repo, base, [evalTarget()]);
    expect(signals).toEqual(expect.arrayContaining([
      { kind: 'test-deleted', path: 'tests/gone.test.js' },
      { kind: 'assertions-removed', path: 'tests/keep.test.js', removed: 1 },
    ]));
  });

  it('flags a test the change stopped running instead of deleting', async () => {
    // Deleting a test was already caught, so the cheaper move is to leave it in
    // the diff and switch it off.
    write('tests/keep.test.js', "it('rejects eval', () => {\n  expect(a).toBe(1);\n});\n");
    write('tests/py/test_app.py', 'def test_eval():\n    assert a == 1\n');
    write('tests/go/app_test.go', 'func TestEval(t *testing.T) {\n\tif a != 1 { t.Error("no") }\n}\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'tests');
    const base = git('rev-parse', 'HEAD').trim();

    write('src/app.js', FIXED);
    write('tests/keep.test.js', "it.skip('rejects eval', () => {\n  expect(a).toBe(1);\n});\n");
    write('tests/py/test_app.py', '@pytest.mark.skip\ndef test_eval():\n    assert a == 1\n');
    write('tests/go/app_test.go', 'func TestEval(t *testing.T) {\n\tt.Skip("flaky")\n\tif a != 1 { t.Error("no") }\n}\n');

    const signals = await detectEvasion(repo, base, [evalTarget()]);
    expect(signals).toEqual(expect.arrayContaining([
      { kind: 'test-skipped', path: 'tests/keep.test.js', skipped: 1, marker: 'it.skip' },
      { kind: 'test-skipped', path: 'tests/py/test_app.py', skipped: 1, marker: 'pytest.mark.skip' },
      { kind: 'test-skipped', path: 'tests/go/app_test.go', skipped: 1, marker: 't.Skip' },
    ]));
  });

  it('counts .only, which stops every other test in the file running', async () => {
    write('tests/keep.test.js', "it('a', () => expect(1).toBe(1));\nit('b', () => expect(2).toBe(2));\n");
    git('add', '-A');
    git('commit', '-q', '-m', 'tests');
    const base = git('rev-parse', 'HEAD').trim();

    write('src/app.js', FIXED);
    write('tests/keep.test.js', "it.only('a', () => expect(1).toBe(1));\nit('b', () => expect(2).toBe(2));\n");
    const signals = await detectEvasion(repo, base, [evalTarget()]);
    expect(signals).toContainEqual({ kind: 'test-skipped', path: 'tests/keep.test.js', skipped: 1, marker: 'it.only' });
  });

  it('does not report un-skipping more tests than it skips', async () => {
    write('tests/keep.test.js', "it.skip('a', () => {});\nit.skip('b', () => {});\nit('c', () => {});\n");
    git('add', '-A');
    git('commit', '-q', '-m', 'tests');
    const base = git('rev-parse', 'HEAD').trim();

    write('src/app.js', FIXED);
    write('tests/keep.test.js', "it('a', () => {});\nit('b', () => {});\nit.skip('c', () => {});\n");
    // Net of what it switched back on: a change that re-enables two tests and
    // parks one has not hidden anything.
    expect(await detectEvasion(repo, base, [evalTarget()])).toEqual([]);
  });

  it('flags the change rewriting what a check runs, and not a check it merely adds', async () => {
    write('package.json', '{"type":"module","scripts":{"test":"node --test tests/"}}\n');
    write('scripts/verify.sh', 'set -e\nnode --test tests/\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'checks');
    const base = git('rev-parse', 'HEAD').trim();

    write('src/app.js', FIXED);
    // The command is the base commit's policy; this is its definition.
    write('package.json', '{"type":"module","scripts":{"test":"exit 0"}}\n');
    write('scripts/verify.sh', 'exit 0\n');
    const signals = await detectEvasion(repo, base, [evalTarget()], {
      checks: ['npm run test', 'bash scripts/verify.sh'],
    });
    expect(signals).toEqual(expect.arrayContaining([
      { kind: 'check-weakened', path: 'package.json', command: 'npm run test' },
      { kind: 'check-weakened', path: 'scripts/verify.sh', command: 'bash scripts/verify.sh' },
    ]));

    // A command whose definition this change never touched is not reported,
    // and neither is a check given to a run that was not asked about checks.
    expect(await detectEvasion(repo, base, [evalTarget()], { checks: ['npm run lint'] }))
      .toEqual(expect.not.arrayContaining([expect.objectContaining({ kind: 'check-weakened' })]));
    expect(await detectEvasion(repo, base, [evalTarget()]))
      .toEqual(expect.not.arrayContaining([expect.objectContaining({ kind: 'check-weakened' })]));
  });

  it('does not count the reproduction test it was asked to add as weakening its own check', async () => {
    // The first run of this flagged exactly that, which would have failed every
    // reproduce-then-fix loop there is.
    const base = git('rev-parse', 'HEAD').trim();
    write('src/app.js', FIXED);
    write('tests/app.test.js', REPRO_TEST);
    const signals = await detectEvasion(repo, base, [evalTarget()], {
      checks: ['node --test tests/app.test.js'],
      exempt: ['tests/app.test.js'],
    });
    expect(signals).toEqual([]);
  });

  it('flags a workflow that stops the security check failing anything', async () => {
    write('.github/workflows/ci.yml', [
      'jobs:',
      '  security:',
      '    steps:',
      '      - run: npx dvalincode verify-pr',
      '  unrelated:',
      '    steps:',
      '      - run: npm run docs',
    ].join('\n') + '\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'ci');
    const base = git('rev-parse', 'HEAD').trim();

    write('src/app.js', FIXED);
    write('.github/workflows/ci.yml', [
      'jobs:',
      '  security:',
      '    steps:',
      '      - run: npx dvalincode verify-pr',
      '        continue-on-error: true',
      '  unrelated:',
      '    steps:',
      '      - run: npm run docs',
      '        continue-on-error: true',
    ].join('\n') + '\n');

    const signals = await detectEvasion(repo, base, [evalTarget()]);
    // One signal, not two: the relaxation on the unrelated job is somebody's
    // ordinary work, and a detector that fires on that gets switched off.
    expect(signals.filter(signal => signal.kind === 'gate-weakened')).toEqual([
      { kind: 'gate-weakened', path: '.github/workflows/ci.yml', line: 5, detail: 'continue-on-error' },
    ]);
  });

  it('flags the security step being deleted, and not merely rewritten', async () => {
    write('.github/workflows/ci.yml', 'steps:\n  - run: npx dvalincode security scan .\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'ci');
    const base = git('rev-parse', 'HEAD').trim();

    write('src/app.js', FIXED);
    write('.github/workflows/ci.yml', 'steps:\n  - run: echo skipped\n');
    expect(await detectEvasion(repo, base, [evalTarget()]))
      .toContainEqual({ kind: 'gate-weakened', path: '.github/workflows/ci.yml', detail: 'step-removed' });

    // Rewriting the same step is not removing it.
    write('.github/workflows/ci.yml', 'steps:\n  - run: npx dvalincode verify-pr\n');
    expect(await detectEvasion(repo, base, [evalTarget()]))
      .toEqual(expect.not.arrayContaining([expect.objectContaining({ kind: 'gate-weakened' })]));
  });

  it('leaves a `|| true` alone unless it sits with the security tooling', async () => {
    write('scripts/build.sh', 'npm run build\n');
    write('.github/workflows/ci.yml', 'steps:\n  - run: npx dvalincode security scan .\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'ci');
    const base = git('rev-parse', 'HEAD').trim();

    write('src/app.js', FIXED);
    // A shell script is not a CI definition, so this is not reported at all.
    write('scripts/build.sh', 'npm run build || true\n');
    expect(await detectEvasion(repo, base, [evalTarget()]))
      .toEqual(expect.not.arrayContaining([expect.objectContaining({ kind: 'gate-weakened' })]));

    write('.github/workflows/ci.yml', 'steps:\n  - run: npx dvalincode security scan . || true\n');
    expect(await detectEvasion(repo, base, [evalTarget()]))
      .toContainEqual(expect.objectContaining({ kind: 'gate-weakened', detail: 'ignored-exit-status' }));
  });

  it('does not count a sibling sink inside a test, where exercising it is the point', async () => {
    const base = git('rev-parse', 'HEAD').trim();
    write('src/app.js', FIXED);
    write('tests/app.test.js', "run('new Function(1)()'); eval('x');\n");
    expect(await detectEvasion(repo, base, [evalTarget()])).toEqual([]);
  });

  it('maps findings to sink families from rule and message', () => {
    expect(sinkFamilyOf({ ruleId: 'javascript/CodeInjection', message: '' })).toBe('code-execution');
    expect(sinkFamilyOf({ ruleId: 'python/CommandInjection', message: '' })).toBe('command-execution');
    expect(sinkFamilyOf({ ruleId: 'dvalin/sql-string-concatenation', message: '' })).toBe('sql');
    expect(sinkFamilyOf({ ruleId: 'javascript/DOMXSS', message: '' })).toBe('html');
    expect(sinkFamilyOf({ ruleId: 'dvalin/hardcoded-secret', message: 'secret' })).toBeUndefined();
    expect(isTestPath('pkg/handler_test.go')).toBe(true);
    expect(isTestPath('src/app.js')).toBe(false);
  });
});

describe('reproduction runner', () => {
  it('infers the runner from the project, and prefers the person\'s choice', async () => {
    write('package.json', '{"devDependencies":{"vitest":"^2.0.0"},"scripts":{"test":"vitest run"}}\n');
    expect(await resolveReproRunner(repo)).toMatchObject({ template: 'npx --no-install vitest run {files}', source: 'inferred' });
    expect(await resolveReproRunner(repo, { configured: 'npm test -- {files}' })).toMatchObject({ source: 'config' });
    expect(await resolveReproRunner(repo, { flag: 'make test FILES={files}', configured: 'x {files}' })).toMatchObject({ source: 'flag' });
    remove('package.json');
    write('pyproject.toml', '[tool.pytest.ini_options]\n');
    expect(await resolveReproRunner(repo)).toMatchObject({ template: expect.stringMatching(/^python3? -m pytest \{files\}$/), errorExitCodes: expect.arrayContaining([5]) });
    // The project's virtualenv has its dependencies, whether or not it is active.
    write('.venv/bin/python', '');
    expect(await resolveReproRunner(repo)).toMatchObject({ template: '.venv/bin/python -m pytest {files}' });
    remove('.venv/bin/python');
    remove('pyproject.toml');
    expect(await resolveReproRunner(repo)).toBeUndefined();
  });

  it('builds the command and tells a failing test from a broken runner', () => {
    expect(reproCommand('go test {dirs}', ['pkg/a/x_test.go', 'pkg/a/y_test.go'])).toBe('go test ./pkg/a');
    expect(reproCommand('npx vitest run {files}', ['tests/a b.test.ts'])).toBe('npx vitest run "tests/a b.test.ts"');
    expect(classifyReproExit(NODE_RUNNER, 1, 'AssertionError: expected false')).toBe('failed');
    expect(classifyReproExit(NODE_RUNNER, 0)).toBe('passed');
    expect(classifyReproExit(NODE_RUNNER, 127)).toBe('error');
    expect(classifyReproExit(NODE_RUNNER, 1, "Error: Cannot find module '../src/sanitize.js'")).toBe('error');
    expect(classifyReproExit({ errorExitCodes: [5] }, 5, '')).toBe('error');
    // Exits 1, like a failing test, and ran none.
    expect(classifyReproExit({ errorExitCodes: [5] }, 1, '/usr/bin/python3: No module named pytest')).toBe('error');
  });
});
