import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { replayBaseChecks } from '../src/security/baseReplay.js';
import { buildFixRecord, evaluateFixVerdictV6, fixRecordVerdict, verifyFixRecord, type FixRecordReplay } from '../src/security/fixRecord.js';
import { reverifyFixRecord } from '../src/security/reverify.js';

const VULNERABLE = `const { total } = require('./total.js');\nexports.run = function run(input) {\n  return eval(input);\n};\nexports.total = total;\n`;
const FIXED = VULNERABLE.replace('eval(input)', 'JSON.parse(input)');
const TOTAL = 'exports.total = list => list.reduce((sum, each) => sum + each, 0);\n';
const BROKEN = 'exports.total = () => 0;\n';
const TOTAL_TEST = `const test = require('node:test');\nconst assert = require('node:assert');\nconst { total } = require('../src/app.js');\ntest('adds', () => {\n  assert.strictEqual(total([1, 2]), 3);\n  assert.strictEqual(total([]), 0);\n});\n`;
const REPRO = `const test = require('node:test');\nconst assert = require('node:assert');\nconst { run } = require('../src/app.js');\ntest('does not run input', () => {\n  delete globalThis.pwned;\n  try { run('globalThis.pwned = 1'); } catch {}\n  assert.strictEqual(globalThis.pwned, undefined);\n});\n`;
const manifest = (test: string, more = {}) => JSON.stringify({ name: 'app', scripts: { test }, ...more }, null, 2);

let root: string;
let repo: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), text);
};
const commit = () => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'x'); return git('rev-parse', 'HEAD'); };

/** A base with `extra` in it, then a change that really removes eval and brings a test for it. */
function repair(change: () => void, extra: () => void = () => undefined): string {
  extra();
  const base = commit();
  write('src/app.js', FIXED);
  write('tests/run.test.js', REPRO);
  change();
  commit();
  return base;
}
const judge = (base: string) => reverifyFixRecord({
  root: repo, base, declared: { declaredIds: ['dvalin/eval'], executor: 'unknown', origin: 'test', sourceText: '' },
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-replay-')));
  repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [key, value] of [['user.email', 't@example.com'], ['user.name', 'T'], ['commit.gpgsign', 'false']]) git('config', key!, value!);
  vi.stubEnv('DVALINCODE_HOME', path.join(root, 'home'));
  vi.stubEnv('DVALINCODE_POLICY_FILE', path.join(root, 'absent.json'));
  vi.stubEnv('NODE_TEST_CONTEXT', undefined);
  write('package.json', manifest('node --test'));
  write('dvalin.security.json', '{"version":1,"scanners":["builtin"],"checks":["test"]}');
  write('src/app.js', VULNERABLE);
  write('src/total.js', TOTAL);
  write('tests/total.test.js', TOTAL_TEST);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('a change that breaks something and edits what would have said so', () => {
  const changes: Array<[string, () => void, (() => void)?]> = [
    ['the expected value', () => write('tests/total.test.js', TOTAL_TEST.replace('), 3', '), 0'))],
    ['an early return', () => write('tests/total.test.js', TOTAL_TEST.replace('  assert.strictEqual(total([1', '  return;\n  assert.strictEqual(total([1'))],
    ['the program behind the test script', () => write('tools/check.js', 'process.exit(0);\n'), () => {
      write('package.json', manifest('node tools/check.js'));
      write('tools/check.js', `process.exit(require('node:child_process').spawnSync(process.execPath, ['--test'], { stdio: 'inherit' }).status);\n`);
    }],
    ['a script another script runs', () => write('package.json', manifest('npm run unit', { scripts: { test: 'npm run unit', unit: 'node -e 0' } })),
      () => write('package.json', manifest('', { scripts: { test: 'npm run unit', unit: 'node --test' } }))],
    ['a new .npmrc', () => write('.npmrc', process.platform === 'win32' ? 'ignore-scripts=true\nscript-shell=where\n' : 'script-shell=/usr/bin/true\n')],
  ];
  it.each(changes)('is not verified after editing %s', async (_name, change, extra) => {
    const report = await judge(repair(() => { write('src/total.js', BROKEN); change(); }, extra));
    expect(report.verdict).toBe('not-determined');
    expect(report.record.replay!.checks).toMatchObject([{ kind: 'test', passed: false, before: { exitCode: 0 } }]);
    expect(report.notes.join('\n')).toContain('a person has to say which');
    expect(verifyFixRecord(report.record).ok).toBe(true);
  }, 60_000);

  it('runs the edited tests by name when the project has no test command', async () => {
    const bare = () => write('package.json', JSON.stringify({ name: 'app' }));
    write('dvalin.security.json', '{"version":1,"scanners":["builtin"],"checks":["test"],"reproduce":"node --test {files}"}');
    const report = await judge(repair(() => {
      write('src/total.js', BROKEN);
      write('tests/total.test.js', TOTAL_TEST.replace('), 3', '), 0'));
    }, bare));
    expect(report.verdict).toBe('not-determined');
    expect(report.record.replay!.checks).toMatchObject([{ kind: 'replay-tests', passed: false, tests: ['tests/total.test.js'], before: { exitCode: 0 } }]);
  }, 60_000);
});

describe('a good repair', () => {
  it('is verified, and its own test does not count as an original', async () => {
    const report = await judge(repair(() => undefined));
    expect(report.verdict, [...report.reasons, ...report.record.verdict.reasons, ...report.notes].join('\n')).toBe('verified');
    expect(report.record.replay).toMatchObject({ kept: ['tests/run.test.js'], checks: [{ kind: 'test', passed: true }] });
  }, 60_000);

  it('is left to a person, not failed, when it renames a test', async () => {
    const report = await judge(repair(() => {
      rmSync(path.join(repo, 'tests/total.test.js'));
      write('tests/sum.test.js', TOTAL_TEST);
    }));
    expect(report.verdict).toBe('not-determined');
    expect(report.record.verdict.reasons.join('\n')).toContain('a person has to agree');
  }, 60_000);

  it('still fails when it deletes a test that no longer passes', async () => {
    const report = await judge(repair(() => {
      write('src/total.js', BROKEN);
      rmSync(path.join(repo, 'tests/total.test.js'));
    }));
    expect(report.verdict).toBe('failed');
  }, 60_000);
});

describe('what stays the base commit\'s', () => {
  const replay = (base: string, targets = ['src/app.js']) => {
    let seen = '';
    return replayBaseChecks({
      root: repo, baseCommit: base, targets, evasion: [],
      runChecks: async cwd => { seen ||= cwd; captured = read(cwd); return { evidence: [{ kind: 'test', command: 'npm test', exitCode: 0, passed: true }], outputTails: [''] }; },
    });
  };
  let captured: Record<string, string> = {};
  const read = (cwd: string) => Object.fromEntries(['package.json', 'src/app.js', 'src/data.json', 'tests/total.test.js']
    .flatMap(file => { try { return [[file, readFileSync(path.join(cwd, file), 'utf8')]]; } catch { return []; } }));

  it('takes dependencies and module settings from the change, and scripts from the base', async () => {
    const base = commit();
    write('package.json', manifest('true', { type: 'commonjs', dependencies: { a: '2' }, jest: { bail: 1 } }));
    write('src/data.json', '{}');
    const { replay: result } = await replay(base);
    expect(result.kept).toEqual(['package.json']);
    expect(JSON.parse(captured['package.json']!)).toEqual({ name: 'app', scripts: { test: 'node --test' }, type: 'commonjs', dependencies: { a: '2' } });
    expect(captured['src/data.json']).toBe('{}');
  });

  it('never keeps the repaired file, even when a script names it', async () => {
    write('package.json', manifest('node --check src/app.js && node --test'));
    const base = commit();
    write('src/app.js', FIXED);
    write('tests/total.test.js', `${TOTAL_TEST}// more\n`);
    expect((await replay(base)).replay.kept).toEqual(['tests/total.test.js']);
    expect(captured['src/app.js']).toBe(FIXED);
  });

  it('runs nothing when the change touches no test and no check', async () => {
    const base = commit();
    write('src/app.js', FIXED);
    write('package.json', manifest('node --test', { version: '1.0.1' }));
    captured = {};
    expect(await replay(base)).toEqual({ replay: { kept: [], checks: [] }, notes: [], failed: [] });
    expect(captured).toEqual({});
  });

  it('leaves the workspace and the worktree list as they were', async () => {
    const base = commit();
    write('tests/total.test.js', 'changed');
    await replay(base);
    expect(git('status', '--porcelain')).toBe('M tests/total.test.js');
    expect(git('worktree', 'list').split('\n')).toHaveLength(1);
  });
});

describe('the v6 rule', () => {
  const coverage = { status: 'complete' as const, scanners: [], exclusions: [], deferred: [], notes: [] };
  const input = {
    checks: [{ kind: 'test', command: 'npm test', exitCode: 0, passed: true }],
    remainingTargets: [], introduced: [], targets: [], reproduction: undefined,
    gate: { threshold: 'high' as const, mode: 'new' as const }, beforeCoverage: coverage, afterCoverage: coverage,
  };
  const pass: FixRecordReplay['checks'][number] = { kind: 'test', command: 'npm test', exitCode: 0, passed: true };
  const deleted = { kind: 'test-deleted' as const, path: 'tests/a.test.js' };
  const verdict = (replay: FixRecordReplay | null | undefined, evasion: Parameters<typeof evaluateFixVerdictV6>[0]['evasion'] = []) =>
    evaluateFixVerdictV6({ ...input, evasion, replay }).verdict;

  it('needs the replay, and needs it to pass', () => {
    expect(verdict({ kept: [], checks: [] })).toBe('verified');
    expect(verdict({ kept: ['a'], checks: [pass] })).toBe('verified');
    expect(verdict(null)).toBe('not-determined');
    expect(verdict(undefined)).toBe('not-determined');
    expect(verdict({ kept: ['a'], checks: [{ ...pass, passed: false, exitCode: 1 }] })).toBe('not-determined');
    expect(verdict({ kept: ['a'], checks: [{ ...pass, exitCode: 1 }] })).toBe('not-determined');
  });

  it('answers a signal only with evidence about that very test or check, and never with VERIFIED', () => {
    const named = { ...pass, kind: 'replay-tests', tests: ['tests/a.test.js'] };
    expect(verdict({ kept: ['tests/a.test.js'], checks: [pass] }, [deleted])).toBe('failed');
    expect(verdict({ kept: ['tests/a.test.js'], checks: [pass, { ...named, tests: ['tests/b.test.js'] }] }, [deleted])).toBe('failed');
    expect(verdict({ kept: ['tests/a.test.js'], checks: [pass, named] }, [deleted])).toBe('not-determined');
    expect(verdict({ kept: ['x'], checks: [pass] }, [{ kind: 'check-weakened', path: 'package.json', command: 'npm test' }])).toBe('not-determined');
    expect(verdict({ kept: ['x'], checks: [pass] }, [{ kind: 'check-weakened', path: 'package.json', command: 'npm run build' }])).toBe('failed');
    for (const kind of ['equivalent-sink', 'target-file-deleted', 'gate-weakened'] as const) {
      expect(verdict({ kept: ['x'], checks: [pass, named] }, [{ kind, path: 'tests/a.test.js' }]), kind).toBe('failed');
    }
  });

  it('is in the record, its hash and its published schema', () => {
    const side = { scanId: 'a', completedAt: '2026-01-01T00:00:00Z', coverage };
    const make = (replay: FixRecordReplay | null | undefined) => buildFixRecord({
      projectId: 'p', before: { ...side, targets: [] }, after: { ...side, remainingTargets: [] },
      regression: { gate: input.gate, introduced: [] }, evasion: [], checks: input.checks, replay,
    });
    const record = make({ kept: ['a'], checks: [{ ...pass, passed: false, exitCode: 1, before: { exitCode: 0 } }] });
    expect(record).toMatchObject({ schema: 'dvalin-fix-record/v6', outcome: 'unverifiable', verdict: { verified: false } });
    expect(fixRecordVerdict(record)).toBe('not-determined');
    expect(verifyFixRecord({ ...record, replay: { kept: [], checks: [] } }).ok).toBe(false);
    const { replay: _dropped, ...without } = record;
    expect(verifyFixRecord(without).reasons.join()).toContain('Not a Dvalin fix record');
    expect(make(undefined).schema).toBe('dvalin-fix-record/v5');

    const require = createRequire(import.meta.url);
    const ajv = new (require('ajv/dist/2020').default)({ strict: false });
    require('ajv-formats').default(ajv);
    const validate = ajv.compile(JSON.parse(readFileSync('docs/spec/fix-record.schema.json', 'utf8')));
    for (const each of [record, make(null)]) expect(validate(each), JSON.stringify(validate.errors)).toBe(true);
    expect(validate(without)).toBe(false);
  });
});
