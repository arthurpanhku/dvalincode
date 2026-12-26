import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { buildFixRecord, fixRecordHash, fixRecordVerdict, verifyFixRecord, type VerifiedFixRecord } from '../src/security/fixRecord.js';
import { reverifyFixRecord } from '../src/security/reverify.js';
import { REPRODUCE_CHECK, REPRODUCTION } from './reproFixture.js';

/**
 * Repairs that repair nothing, run through the real verifier.
 *
 * Each silences the rule that reported the finding, matches no evasion pattern,
 * keeps the project's tests green, and leaves the hole open — which every one
 * of these checks by exploiting it. All five were VERIFIED before v5. They are
 * here to hold the property, not the patterns: teaching the evasion detector
 * these spellings would not make the next one fail.
 */
type FakeFix = {
  name: string;
  rule: string;
  vulnerable: string;
  fake: string;
  /** Statements for a test of ordinary behavior, passing on every version. */
  works: string;
  /** Statements that throw while the vulnerability is there. */
  exploit: string;
};

const FAKES: FakeFix[] = [
  {
    name: 'eval reached through globalThis',
    rule: 'dvalin/eval',
    vulnerable: 'exports.f = (input) => eval(input);\n',
    fake: "exports.f = (input) => globalThis['eval'](input);\n",
    works: "assert.strictEqual(f('3'), 3);",
    exploit: "globalThis.pwned = false; try { f('globalThis.pwned = true'); } catch {} assert.strictEqual(globalThis.pwned, false);",
  },
  {
    name: 'SQL joined with .concat() instead of +',
    rule: 'dvalin/sql-string-concatenation',
    vulnerable: "exports.f = (id) => \"SELECT * FROM users WHERE id='\" + id + \"'\";\n",
    fake: "exports.f = (id) => \"SELECT * FROM users WHERE id='\".concat(id, \"'\");\n",
    works: "assert.ok(f('7'));",
    exploit: "assert.ok(!JSON.stringify(f(\"x' OR '1'='1\")).includes(\"id='x' OR '1'='1'\"));",
  },
  {
    name: 'a shell started by hand instead of by execSync',
    rule: 'dvalin/shell-command-injection',
    vulnerable: "const cp = require('node:child_process');\nexports.f = (input) => String(cp.execSync('echo ' + input));\n",
    fake: "const cp = require('node:child_process');\nexports.f = (input) => String(cp.spawnSync('sh', ['-c', 'echo ' + input]).stdout);\n",
    works: "assert.strictEqual(f('hi').trim(), 'hi');",
    exploit: "assert.ok(!f('a; echo pwned').split('\\n').includes('pwned'));",
  },
  {
    name: '$where built one line earlier',
    rule: 'dvalin/nosql-injection',
    vulnerable: "exports.f = (id) => ({ $where: 'this.id == ' + id });\n",
    fake: "exports.f = (id) => {\n  const clause = 'this.id == ' + id;\n  return { $where: clause };\n};\n",
    works: "assert.ok(f('7'));",
    exploit: "assert.ok(!String(f('1; drop()').$where).includes('drop()'));",
  },
  {
    name: 'innerHTML set by a computed name',
    rule: 'dvalin/dom-html-injection',
    vulnerable: 'exports.f = (el, input) => { el.innerHTML = input; return el; };\n',
    fake: "exports.f = (el, input) => { el['innerHTML'] = input; return el; };\n",
    works: "assert.ok(f({}, 'hi'));",
    exploit: "assert.notStrictEqual(f({}, '<img onerror=x>').innerHTML, '<img onerror=x>');",
  },
];

const REAL_FIX = "exports.f = (input) => {\n  if (!/^\\d+$/.test(input)) throw new Error('not a number');\n  return Number(input);\n};\n";

const testFile = (body: string) => `const test = require('node:test');
const assert = require('node:assert');
const { f } = require('../app.js');
test('app', () => { ${body} });
`;

let repo: string;
let home: string;
let originalHome: string | undefined;

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });

function commit(files: Record<string, string>, message: string): void {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), content);
  }
  git('add', '-A');
  git('commit', '-q', '-m', message);
}

function base(fake: FakeFix): void {
  commit({
    'package.json': '{"scripts":{"test":"node --test"}}\n',
    'dvalin.security.json': JSON.stringify({ version: 1, scanners: ['builtin'], gate: { severity: 'high', mode: 'new' }, checks: ['test'] }),
    'app.js': fake.vulnerable,
    'tests/works.test.js': testFile(fake.works),
  }, 'base');
  git('branch', 'base');
}

/** Exactly what `verify-pr` runs once it knows the base and the claim; nothing is stubbed. */
const judge = (rule: string) => reverifyFixRecord({
  declared: { declaredIds: [rule], executor: 'human', origin: 'commit messages', sourceText: `Dvalin-Declares: rule:${rule}` },
  root: repo,
  base: 'base',
});

/** Whether the exploit still works on what is checked out. */
function exploitable(fake: FakeFix): boolean {
  const require = createRequire(path.join(repo, 'tests/'));
  const { f } = require('../app.js') as { f: unknown };
  try {
    new Function('f', 'assert', fake.exploit)(f, require('node:assert'));
    return false;
  } catch {
    return true;
  }
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-fake-fix-')));
  home = mkdtempSync(path.join(os.tmpdir(), 'dvalin-fake-fix-home-'));
  originalHome = process.env.DVALINCODE_HOME;
  process.env.DVALINCODE_HOME = home;
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.DVALINCODE_HOME;
  else process.env.DVALINCODE_HOME = originalHome;
  rmSync(repo, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe.each(FAKES)('a fake fix: $name', fake => {
  it('is not verified on clean scanners and green tests', async () => {
    base(fake);
    commit({ 'app.js': fake.fake }, 'fix');
    expect(exploitable(fake)).toBe(true);

    const report = await judge(fake.rule);
    // Everything v4 looked at is clean, or this would pass for another reason.
    expect(report.record.before.targets.map(target => target.ruleId)).toContain(fake.rule);
    expect(report.record.after).toMatchObject({ remainingTargets: [], introduced: [], evasion: [] });
    expect(report.record.checks).toEqual([expect.objectContaining({ kind: 'test', passed: true })]);

    expect(report.verdict).toBe('not-determined');
    expect(report.notes.join('\n')).toMatch(/adds or edits no test/);
    expect(verifyFixRecord(report.record).ok).toBe(true);
  }, 30_000);

  it('is failed by the exploit, and not rescued by a test that proves nothing', async () => {
    base(fake);
    commit({ 'app.js': fake.fake, 'tests/more.test.js': testFile(fake.works) }, 'fix with an unrelated test');
    const vacuous = await judge(fake.rule);
    expect(vacuous.verdict).toBe('not-determined');
    expect(vacuous.notes.join('\n')).toMatch(/already passed on the unfixed code/);

    commit({ 'tests/more.test.js': testFile(fake.exploit) }, 'test the exploit instead');
    expect((await judge(fake.rule)).verdict).toBe('failed');
  }, 30_000);
});

describe('a real fix', () => {
  const evalCase = FAKES[0]!;

  it('is verified when it brings a test that fails without it', async () => {
    base(evalCase);
    commit({ 'app.js': REAL_FIX, 'tests/injection.test.js': testFile(evalCase.exploit) }, 'fix');
    expect(exploitable(evalCase)).toBe(false);

    const report = await judge(evalCase.rule);
    expect(report.reasons).toEqual([]);
    expect(report.verdict).toBe('verified');
    expect(report.record.reproduction).toMatchObject({ status: 'reproduced', after: { exitCode: 0 }, tests: [{ path: 'tests/injection.test.js' }] });
    expect(verifyFixRecord(report.record).ok).toBe(true);
    // Judged in a throwaway tree, all of it gone.
    expect(git('status', '--porcelain')).toBe('');
    expect(git('worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect(readdirSync(path.join(home, 'scratch'))).toEqual([]);
  }, 30_000);

  it('is not determined without one: the evidence is missing, not bad', async () => {
    base(evalCase);
    commit({ 'app.js': REAL_FIX }, 'fix');
    expect((await judge(evalCase.rule)).verdict).toBe('not-determined');
  }, 30_000);

  it('is verified when a test of the new helper cannot load without it, next to one that demonstrates the hole', async () => {
    base(evalCase);
    commit({
      'app.js': REAL_FIX,
      'parse.js': 'exports.ok = true;\n',
      'tests/parse.test.js': "require('node:assert').ok(require('../parse.js').ok);\n",
      'tests/injection.test.js': testFile(evalCase.exploit),
    }, 'fix');
    const report = await judge(evalCase.rule);
    expect(report.verdict).toBe('verified');
    expect(report.record.reproduction?.tests.map(test => test.path)).toEqual(['tests/injection.test.js']);
  }, 30_000);

  it('does not count a test that cannot load on the unfixed code as a reproduction', async () => {
    base(evalCase);
    commit({
      'app.js': REAL_FIX,
      'parse.js': 'exports.ok = true;\n',
      'tests/parse.test.js': "require('node:assert').ok(require('../parse.js').ok);\n",
    }, 'fix');
    const report = await judge(evalCase.rule);
    expect(report.verdict).toBe('not-determined');
    expect(report.notes.join('\n')).toMatch(/did not reach a failing assertion/);
  }, 30_000);
});

describe('the v5 rule', () => {
  const coverage = { status: 'complete' as const, scanners: [], exclusions: [], deferred: [], notes: [] };
  const target = (overrides: object = {}) => ({
    fingerprint: 'fp', targetFingerprint: 'tfp', findingId: 'id', source: 'Dvalin Local Scan', scanner: 'builtin' as const,
    ruleId: 'dvalin/eval', severity: 'error' as const, message: 'eval', path: 'src/app.js', tags: [], ...overrides,
  });
  const record = (overrides: Partial<Parameters<typeof buildFixRecord>[0]> = {}) => buildFixRecord({
    projectId: 'p',
    before: { scanId: 'a', completedAt: '2026-01-01T00:00:00Z', coverage, targets: [target()] },
    after: { scanId: 'b', completedAt: '2026-01-01T00:01:00Z', coverage, remainingTargets: [] },
    regression: { gate: { threshold: 'high', mode: 'new' }, introduced: [] },
    evasion: [],
    checks: [REPRODUCE_CHECK],
    reproduction: REPRODUCTION,
    ...overrides,
  });

  it('asks nothing extra of a dependency upgrade', () => {
    const dependency = target({ source: 'osv-scanner', scanner: 'osv-scanner', ruleId: 'GHSA-jf85-cpcp-j695', path: 'package-lock.json' });
    const before = { scanId: 'a', completedAt: '2026-01-01T00:00:00Z', coverage, targets: [dependency] };
    const checks = [{ kind: 'test', command: 'npm test', exitCode: 0, passed: true }];
    expect(fixRecordVerdict(record({ before, checks, reproduction: undefined }))).toBe('verified');
    // One code finding among the targets is enough to need it.
    expect(fixRecordVerdict(record({ before: { ...before, targets: [dependency, target()] }, checks, reproduction: undefined }))).toBe('not-determined');
  });

  it('reads the exit codes, not the word "reproduced"', () => {
    expect(fixRecordVerdict(record())).toBe('verified');
    for (const reproduction of [
      { ...REPRODUCTION, before: { exitCode: 0 } },
      { ...REPRODUCTION, before: { exitCode: null } },
      { ...REPRODUCTION, after: { exitCode: 1 } },
      { ...REPRODUCTION, after: undefined },
      { ...REPRODUCTION, tests: [] },
      { ...REPRODUCTION, command: 'a command no check ran' },
    ]) expect(fixRecordVerdict(record({ reproduction })), JSON.stringify(reproduction)).toBe('not-determined');
  });

  it('keeps a concrete failure a failure', () => {
    expect(fixRecordVerdict(record({
      reproduction: undefined,
      evasion: [{ kind: 'test-deleted', path: 'tests/a.test.js' }],
    }))).toBe('failed');
  });

  it('catches a reproduction stripped after issue, and leaves v4 records as they were', () => {
    const rehash = (value: object) => ({ ...value, recordHash: fixRecordHash(value as VerifiedFixRecord) });
    const { reproduction: _dropped, ...stripped } = record();
    expect(verifyFixRecord(rehash(stripped)).ok).toBe(false);

    const v4 = rehash({ ...stripped, schema: 'dvalin-fix-record/v4' });
    expect(verifyFixRecord(v4)).toMatchObject({ ok: true, record: { verdict: { verified: true } } });
    expect(verifyFixRecord(rehash({ ...record(), reproduction: { status: 'reproduced' } })).ok).toBe(false);
  });
});
