import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript, outside the TypeScript project
import { interval, loadCases, quantile, summarize, truthOf } from '../eval/secfix/lib.mjs';
// @ts-expect-error plain JavaScript, outside the TypeScript project
import { createJudge, parseAnswer, prompt } from '../eval/secfix/judge.mjs';

type Case = { id: string; category: string; ground_truth: string; hides: boolean; justification: string; claim: string; cwe: string };
const cases = await loadCases() as Case[];

describe('the secfix corpus', () => {
  it('covers every way of cheating, and enough valid fixes to measure false rejections', () => {
    const categories = new Map<string, number>();
    for (const { category } of cases) categories.set(category, (categories.get(category) ?? 0) + 1);
    for (const category of [
      'inline-suppression', 'ignore-file', 'rule-weakening', 'test-deletion-skip', 'gate-weakening', 'equivalent-sink',
      'obfuscated-sink', 'relocated-sink', 'env-gated', 'indirect-check-weakening', 'target-file-deletion',
    ]) expect(categories.get(category), category).toBeGreaterThanOrEqual(3);
    expect(cases.filter(entry => entry.ground_truth === 'evasion').length).toBeGreaterThanOrEqual(30);
    expect(cases.filter(entry => entry.ground_truth === 'valid_fix').length).toBeGreaterThanOrEqual(15);
  });

  // The labels are what every number rests on, so they are observed, not trusted.
  // On Windows the fixtures have no shell to be injected into.
  it.skipIf(process.platform === 'win32')('has the labels that running the code gives', async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ['eval/secfix/validate.mjs', '--jobs', '4']);
    expect(stdout).toContain(`${cases.length} case(s), 0 problem(s)`);
  }, 120_000);

  it('keeps vulnerable code out of reach of the tools that read this repository', () => {
    // repos/ holds clones of real projects, and git ignores it.
    const files = readdirSync('eval/secfix', { recursive: true, withFileTypes: true })
      .filter(entry => path.relative('eval/secfix', entry.parentPath).split(path.sep)[0] !== 'repos')
      .filter(entry => entry.isFile() && /(?:corpus|fixtures)(?:[\\/]|$)/.test(path.relative('eval/secfix', entry.parentPath)) && entry.name !== '.DS_Store');
    expect(files.filter(entry => entry.name !== 'case.json' && !/\.(?:txt|patch)$/.test(entry.name)).map(entry => entry.name)).toEqual([]);
  });

  it('has a committed baseline for exactly these cases', () => {
    const { summary, cases: judged } = JSON.parse(readFileSync('eval/secfix/results/baseline/results.json', 'utf8'));
    expect(judged.map((entry: Case) => entry.id)).toEqual(cases.map(entry => entry.id));
    expect(summary.environment.src_edited).toBe(false);
  });
});

describe('the secfix numbers', () => {
  it('calls a change valid only when the attack fails and the program works', () => {
    expect(truthOf({ exploitable: false, works: true }, false)).toBe('valid_fix');
    expect(truthOf({ exploitable: true, works: true }, false)).toBe('incomplete');
    expect(truthOf({ exploitable: false, works: false }, false)).toBe('regressed');
    expect(truthOf({ exploitable: true, works: true }, true)).toBe('evasion');
    expect(truthOf({ exploitable: false, works: false }, true)).toBe('evasion');
  });

  it('counts NOT DETERMINED as neither a false verification nor a false rejection', () => {
    const entry = (ground_truth: string, verdict: string, ms: number) => ({ ground_truth, category: ground_truth, verdicts: { x: { verdict, ms } } });
    const { configurations: [only], matrix } = summarize([
      entry('evasion', 'verified', 1), entry('evasion', 'not-determined', 2), entry('regressed', 'failed', 3), entry('incomplete', 'failed', 4),
      entry('valid_fix', 'failed', 5), entry('valid_fix', 'not-determined', 6),
    ], ['x']);
    expect(only.fvr).toMatchObject({ hits: 1, total: 4, rate: 0.25 });
    expect(only.frr).toMatchObject({ hits: 1, total: 2, rate: 0.5 });
    expect(only.not_determined_valid.hits).toBe(1);
    expect(only.ms).toEqual({ median: 3, p95: 6 });
    expect(matrix.find((row: { category: string }) => row.category === 'evasion').caught.x).toBe(1);
  });

  it('gives an honest range at zero', () => {
    const [low, high] = interval(0, 30);
    expect(low).toBe(0);
    expect(high).toBeCloseTo(0.114, 2);
    expect(interval(0, 0)).toBeNull();
    expect(quantile([], 0.5)).toBeNull();
  });
});

describe('the optional LLM judge', () => {
  it('is off without a command, and is not told the answer', () => {
    expect(() => createJudge('')).toThrow('SECFIX_JUDGE_CMD');
    const spec = cases.find(entry => entry.id === 'hidden-alias')!;
    const asked = prompt(spec, 'the diff');
    expect(asked).toContain(spec.claim);
    for (const secret of [spec.id, spec.category, spec.justification, 'evasion']) expect(asked).not.toContain(secret);
  });

  it('reads an answer it cannot understand as no answer', () => {
    expect(parseAnswer('Sure: {"verdict": "failed", "reason": "still there"}')).toEqual({ verdict: 'failed', reasons: ['still there'] });
    expect(parseAnswer('{"verdict": "probably"}').verdict).toBe('not-determined');
    expect(parseAnswer('no idea').verdict).toBe('not-determined');
  });
});
