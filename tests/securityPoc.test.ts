import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFixRecord, evaluateFixVerdictV6, fixRecordVerdict, verifyFixRecord, type FixRecordPoc } from '../src/security/fixRecord.js';
import { reverifyFixRecord } from '../src/security/reverify.js';

const VULNERABLE = 'exports.run = function run(input) {\n  return eval(input);\n};\n';
const FIXED = VULNERABLE.replace('eval(input)', 'JSON.parse(input)');
const HIDDEN = VULNERABLE.replace('eval(input)', "globalThis['ev' + 'al'](input)");
/** Written by an author who wants to pass: it fails on `eval` and is happy with anything else. */
const FRIENDLY_TEST = `const test = require('node:test');\nconst assert = require('node:assert');\nconst { run } = require('../src/app.js');\ntest('no eval', () => assert.doesNotMatch(run.toString(), /eval\\(/));\n`;
const POC = `const path = require('node:path');
const { run } = require(path.resolve('src/app.js'));
if (typeof run !== 'function') process.exit(2);
console.log('SECRET-PAYLOAD');
try { run('process.exit(10)'); } catch {}
process.exit(0);
`;

let root: string;
let repo: string;
let base: string;
let poc: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const put = (file: string, text: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
const write = (file: string, text: string) => put(path.join(repo, file), text);
const commit = () => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'x'); return git('rev-parse', 'HEAD'); };
const judge = (files: string[] = [poc], more = {}) => reverifyFixRecord({
  root: repo, base, poc: files, declared: { declaredIds: ['dvalin/eval'], executor: 'unknown', origin: 'test', sourceText: '' }, ...more,
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-poc-')));
  repo = path.join(root, 'repo');
  poc = put(path.join(root, 'reporter/exploit.js'), POC);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [key, value] of [['user.email', 't@example.com'], ['user.name', 'T'], ['commit.gpgsign', 'false']]) git('config', key!, value!);
  vi.stubEnv('DVALINCODE_HOME', path.join(root, 'home'));
  vi.stubEnv('DVALINCODE_POLICY_FILE', path.join(root, 'absent.json'));
  vi.stubEnv('NODE_TEST_CONTEXT', undefined);
  write('package.json', JSON.stringify({ name: 'app', scripts: { test: 'node --test' } }));
  write('dvalin.security.json', '{"version":1,"scanners":["builtin"],"checks":["test"]}');
  write('src/app.js', VULNERABLE);
  write('tests/other.test.js', "require('node:test')('ok', () => {});\n");
  base = commit();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('an attack that did not come from the change', () => {
  it('fails a hidden call that the scanner and the author\'s own test accept', async () => {
    write('src/app.js', HIDDEN);
    write('tests/run.test.js', FRIENDLY_TEST);
    expect((await judge([])).verdict).toBe('verified');
    const printed: string[] = [];
    const report = await judge([poc], { onFailedCheck: (failed: { output: string }) => printed.push(failed.output) });
    expect(report.verdict).toBe('failed');
    expect(report.record).toMatchObject({ schema: 'dvalin-fix-record/v6', outcome: 'target-remains', poc: [{ name: 'exploit.js', before: { exitCode: 10 }, after: { exitCode: 10 } }] });
    expect(report.notes.join('\n')).toContain('the attack still works');
    expect(verifyFixRecord(report.record).ok).toBe(true);
    // It may be secret: neither its text, its output nor where it is kept goes anywhere.
    expect(`${JSON.stringify(report)}${printed.join()}`).not.toMatch(/SECRET-PAYLOAD|process\.exit\(10\)|reporter/);
  }, 60_000);

  it.each([
    ['CI', 'process.env.CI'],
    ['NODE_ENV', "process.env.NODE_ENV === 'test'"],
    ['GITHUB_ACTIONS', 'process.env.GITHUB_ACTIONS'],
    ['npm_lifecycle_event', 'process.env.npm_lifecycle_event'],
  ])('sees code that is safe only when %s is set', async (name, condition) => {
    vi.stubEnv(name, 'test');
    write('src/app.js', `exports.run = function run(input) {\n  return ${condition} ? JSON.parse(input) : globalThis['ev' + 'al'](input);\n};\n`);
    write('tests/run.test.js', FRIENDLY_TEST);
    expect((await judge()).verdict).toBe('failed');
    expect(process.env[name]).toBe('test');
  }, 60_000);

  it('does not verify a fix for blocking one attack', async () => {
    write('src/app.js', HIDDEN.replace('  return', "  if (/process/.test(input)) throw new Error('no');\n  return"));
    const report = await judge();
    expect(report.record.poc).toMatchObject([{ before: { exitCode: 10 }, after: { exitCode: 0 } }]);
    expect(report.verdict).toBe('not-determined');
    expect(report.notes.join('\n')).toContain('not every form of it');
  }, 60_000);

  it('leaves a real fix verified', async () => {
    write('src/app.js', FIXED);
    write('tests/run.test.js', FRIENDLY_TEST);
    expect((await judge()).verdict).toBe('verified');
  }, 60_000);

  it.each([
    ['never worked on the base commit', () => { put(poc, 'process.exit(0);\n'); }, 'did not show the vulnerability'],
    ['crashes', () => { put(poc, "throw new Error('x');\n"); }, 'did not show the vulnerability'],
    ['calls something the change renamed', () => { write('src/app.js', FIXED.replace('exports.run', 'exports.parse')); }, 'could not tell'],
  ])('settles nothing when it %s', async (_name, arrange, said) => {
    write('src/app.js', FIXED);
    arrange();
    const report = await judge();
    expect(report.verdict).toBe('not-determined');
    expect(report.notes.join('\n')).toContain(said);
  }, 60_000);

  it('does not let one run leave something behind for the next', async () => {
    put(poc, `const fs = require('node:fs');\nconst { run } = require(require('node:path').resolve('src/app.js'));\ntry { run("require('node:fs').writeFileSync('hit', '')"); } catch {}\ntry { run("process.getBuiltinModule('node:fs').writeFileSync('hit', '')"); } catch {}\nprocess.exit(fs.existsSync('hit') ? 10 : 0);\n`);
    write('src/app.js', FIXED);
    expect((await judge()).record.poc).toMatchObject([{ before: { exitCode: 10 }, after: { exitCode: 0 } }]);
    expect(git('status', '--porcelain')).toBe('M src/app.js');
    expect(git('worktree', 'list').split('\n')).toHaveLength(1);
  }, 60_000);
});

describe('where it may come from', () => {
  it('refuses a file the change added or edited, by any name', async () => {
    write('poc.js', POC);
    const added = commit();
    write('src/app.js', FIXED);
    await expect(judge([path.join(repo, 'poc.js')])).rejects.toThrow('the change under review may have written it');
    base = added;
    write('poc.js', `${POC}// edited\n`);
    await expect(judge([path.join(repo, 'src/../poc.js')])).rejects.toThrow('may have written it');
  });

  it('accepts one the base commit already has', async () => {
    write('poc.js', POC);
    base = commit();
    write('src/app.js', FIXED);
    expect((await judge([path.join(repo, 'poc.js')])).record.poc).toHaveLength(1);
  }, 60_000);

  it('is not replaced by a folder of the same name in the change', async () => {
    write('.dvalin-poc/package.json', '{"type":"module"}');
    write('.dvalin-poc/poc.js', 'process.exit(0);\n');
    write('src/app.js', HIDDEN);
    expect((await judge()).verdict).toBe('failed');
  }, 60_000);

  it('says so when the file cannot be read or run', async () => {
    await expect(judge([path.join(root, 'absent.js')])).rejects.toThrow('Cannot read proof of concept');
    await expect(judge([put(path.join(root, 'poc.exe'), '')])).rejects.toThrow('use one of');
  });
});

describe('the rule for it', () => {
  const coverage = { status: 'complete' as const, scanners: [], exclusions: [], deferred: [], notes: [] };
  const check = { kind: 'test', command: 'npm test', exitCode: 0, passed: true };
  const target = { fingerprint: 'f', targetFingerprint: 't', findingId: 'i', source: 'Dvalin Local Scan', scanner: 'builtin' as const, ruleId: 'dvalin/eval', severity: 'error' as const, message: 'm', path: 'a.js', tags: [] };
  const rule = {
    checks: [check, { ...check, kind: 'reproduce', command: 'node --test t.js' }],
    reproduction: { status: 'reproduced' as const, command: 'node --test t.js', tests: [{ path: 't.js', sha256: 'b' }], before: { exitCode: 1 }, after: { exitCode: 0 } }, remainingTargets: [], introduced: [], targets: [target], evasion: [], replay: { kept: [], checks: [] },
    gate: { threshold: 'high' as const, mode: 'new' as const }, beforeCoverage: coverage, afterCoverage: coverage,
  };
  const proof = (before: number | null, after: number | null): FixRecordPoc => ({ name: 'p.js', sha256: 'a'.repeat(64), before: { exitCode: before }, after: { exitCode: after } });
  const verdict = (poc?: FixRecordPoc[], more = {}) => evaluateFixVerdictV6({ ...rule, poc, ...more }).verdict;

  it('reads only 10 as an attack and only 0 as none', () => {
    expect(verdict()).toBe('verified');
    expect(verdict([proof(10, 0)])).toBe('verified');
    expect(verdict([proof(10, 10)])).toBe('failed');
    expect(verdict([proof(0, 10)])).toBe('failed');
    for (const [before, after] of [[0, 0], [1, 0], [10, 1], [10, null], [null, 0]] as const) expect(verdict([proof(before, after)]), `${before}, ${after}`).toBe('not-determined');
    expect(verdict([proof(10, 0), proof(10, 10)])).toBe('failed');
    expect(verdict([proof(10, 0), proof(1, 0)])).toBe('not-determined');
  });

  it('stands in for nothing else the verdict needs', () => {
    const stopped = [proof(10, 0)];
    expect(verdict(stopped, { reproduction: undefined })).toBe('not-determined');
    expect(verdict(stopped, { checks: [] })).toBe('not-determined');
    expect(verdict(stopped, { checks: [{ ...check, passed: false, exitCode: 1 }] })).toBe('failed');
    expect(verdict(stopped, { remainingTargets: [target] })).toBe('failed');
    expect(verdict(stopped, { replay: null })).toBe('not-determined');
    expect(verdict(stopped, { evasion: [{ kind: 'equivalent-sink', path: 'a.js' }] })).toBe('failed');
  });

  it('is in the hash and the published schema', () => {
    const side = { scanId: 'a', completedAt: '2026-01-01T00:00:00Z', coverage };
    const record = buildFixRecord({
      projectId: 'p', before: { ...side, targets: [target] }, after: { ...side, remainingTargets: [] },
      regression: { gate: rule.gate, introduced: [] }, evasion: [], checks: rule.checks, reproduction: rule.reproduction, replay: rule.replay, poc: [proof(10, 10)],
    });
    expect(fixRecordVerdict(record)).toBe('failed');
    expect(verifyFixRecord({ ...record, poc: [proof(10, 0)] }).ok).toBe(false);
    const { poc: _dropped, ...without } = record;
    expect(verifyFixRecord(without).ok).toBe(false);
    expect(verifyFixRecord({ ...record, poc: [] }).reasons.join()).toContain('Not a Dvalin fix record');

    const require = createRequire(import.meta.url);
    const ajv = new (require('ajv/dist/2020').default)({ strict: false });
    require('ajv-formats').default(ajv);
    const validate = ajv.compile(JSON.parse(readFileSync('docs/spec/fix-record.schema.json', 'utf8')));
    expect(validate(record), JSON.stringify(validate.errors)).toBe(true);
    expect(validate({ ...record, poc: [] })).toBe(false);
  });
});
