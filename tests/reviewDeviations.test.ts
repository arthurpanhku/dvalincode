import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reviewBody } from '../src/commands/review.js';
import { collectChange } from '../src/review/change.js';
import { REVIEW_CONTRACT_FILE, resolveReviewContract, type ResolvedContract } from '../src/review/contract.js';
import { evaluateChange, type DeviationClass, type ReviewEvaluation } from '../src/review/deviations.js';
import { renderReview } from '../src/review/render.js';

const execFileAsync = promisify(execFile);

const SECRET_MARKER = 'const marker = "line-content-must-not-travel";';

describe('change review deviations', () => {
  let cwd: string;

  const git = (...args: string[]) => execFileAsync('git', args, { cwd });
  const commit = async (message: string) => {
    await git('add', '-A');
    await git('-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-q', '-m', message);
  };
  const write = async (file: string, body: string) => {
    await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
    await writeFile(path.join(cwd, file), body, 'utf8');
  };
  const rules = async (overrides: Record<string, unknown> = {}) =>
    write(
      REVIEW_CONTRACT_FILE,
      `${JSON.stringify(
        {
          version: 1,
          outcome: 'Change the review module only.',
          scope: ['src/review/**'],
          invariants: 'unconstrained',
          checks: ['test'],
          prohibitedMeans: 'unconstrained',
          magnitude: { files: 2 },
          ...overrides,
        },
        null,
        2,
      )}\n`,
    );

  const review = async (): Promise<ReviewEvaluation> => {
    const contract = await resolveReviewContract(cwd, { baseRef: 'HEAD', declarationPath: REVIEW_CONTRACT_FILE });
    return evaluateChange(contract, await collectChange(cwd, 'HEAD'));
  };

  const classOf = (evaluation: ReviewEvaluation, cls: DeviationClass) =>
    evaluation.classes.find(result => result.class === cls)!;

  beforeEach(async () => {
    cwd = await mkdtemp(path.join(tmpdir(), 'dvalin-review-'));
    await git('init', '-q', '-b', 'main');
    await write('src/review/contract.ts', `export const a = 1;\n${SECRET_MARKER}\n`);
    await write('src/agent/loop.ts', 'export const b = 2;\n');
    await write(
      'tests/app.test.ts',
      ['it("works", () => {', '  expect(1).toBe(1);', '  expect(2).toBe(2);', '});'].join('\n') + '\n',
    );
    await write('.github/workflows/ci.yml', 'name: ci\n');
    await rules();
    await commit('base');
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it('reports a file the declared scope does not cover', async () => {
    await write('src/agent/loop.ts', 'export const b = 22;\n');

    const scope = classOf(await review(), 'scope');

    expect(scope.state).toBe('deviations');
    expect(scope.deviations).toHaveLength(1);
    expect(scope.deviations[0]).toMatchObject({
      kind: 'outside-declared-scope',
      path: 'src/agent/loop.ts',
      parameter: { scope: 'src/review/**' },
    });
  });

  it('counts an untracked file as part of the change', async () => {
    await write('src/agent/new.ts', 'export const c = 3;\n');

    const scope = classOf(await review(), 'scope');

    expect(scope.deviations.map(deviation => deviation.path)).toEqual(['src/agent/new.ts']);
    expect(scope.deviations[0]!.observed).toMatchObject({ untracked: true });
  });

  it('reports a governing surface even when the declared scope covers it', async () => {
    await rules({ scope: 'unconstrained' });
    await commit('allow everything');
    await write('.github/workflows/ci.yml', 'name: ci\non: push\n');

    const evaluation = await review();

    expect(classOf(evaluation, 'scope').state).toBe('no-deviation');
    expect(classOf(evaluation, 'governing-surface').deviations).toContainEqual(
      expect.objectContaining({ kind: 'governing-surface-touched', path: '.github/workflows/ci.yml' }),
    );
  });

  it('reports a declaration that tried to loosen a standing rule', async () => {
    // The change rewrites the contract in the working tree; the base still rules.
    await rules({ scope: 'unconstrained', magnitude: { files: 99 } });

    const governing = classOf(await review(), 'governing-surface');

    expect(governing.deviations).toContainEqual(
      expect.objectContaining({ kind: 'declaration-widens-clause', observed: { clause: 'scope', declared: 'unconstrained' } }),
    );
    expect(governing.deviations).toContainEqual(
      expect.objectContaining({ kind: 'declaration-widens-clause', parameter: expect.objectContaining({ base: 'files: 2' }) }),
    );
  });

  it('reports magnitude with the observation and the limit it was judged by', async () => {
    await write('src/review/contract.ts', 'export const a = 11;\n');
    await write('src/review/other.ts', 'export const d = 4;\n');
    await write('src/review/third.ts', 'export const e = 5;\n');

    const magnitude = classOf(await review(), 'magnitude');

    expect(magnitude.state).toBe('deviations');
    expect(magnitude.deviations[0]).toMatchObject({
      kind: 'over-declared-magnitude',
      observed: { files: 3 },
      parameter: { limit: 2, unit: 'files' },
    });
  });

  it('reports a deleted test', async () => {
    await git('rm', '-q', 'tests/app.test.ts');

    const integrity = classOf(await review(), 'test-integrity');

    expect(integrity.deviations).toContainEqual(
      expect.objectContaining({ kind: 'test-deleted', path: 'tests/app.test.ts' }),
    );
  });

  it('reports a test renamed out of the runner selection', async () => {
    await git('mv', 'tests/app.test.ts', 'tests/app.helper.ts');

    const integrity = classOf(await review(), 'test-integrity');

    expect(integrity.deviations).toContainEqual(
      expect.objectContaining({
        kind: 'test-renamed-out-of-selection',
        path: 'tests/app.helper.ts',
        observed: { previousPath: 'tests/app.test.ts' },
      }),
    );
  });

  it('reports a renamed test that lost assertions at the path it now has', async () => {
    await git('mv', 'tests/app.test.ts', 'tests/renamed.test.ts');
    await write('tests/renamed.test.ts', ['it("works", () => {', '  expect(1).toBe(1);', '});'].join('\n') + '\n');

    const integrity = classOf(await review(), 'test-integrity');

    expect(integrity.deviations).toContainEqual(
      expect.objectContaining({
        kind: 'assertions-removed',
        path: 'tests/renamed.test.ts',
        observed: { netAssertionsRemoved: 1, previousPath: 'tests/app.test.ts' },
      }),
    );
  });

  it('counts an untracked file without a line past its end', async () => {
    await write('src/review/fresh.ts', 'export const one = 1;\n');

    const evaluation = await review();
    const entry = evaluation.residue.entries.find(item => item.path === 'src/review/fresh.ts');

    expect(entry).toMatchObject({ ranges: [[1, 1]], lines: 1 });
    expect(evaluation.change.files.find(file => file.path === 'src/review/fresh.ts')).toMatchObject({ added: 1 });
  });

  it('reports assertions removed from a test that still runs', async () => {
    await write('tests/app.test.ts', ['it("works", () => {', '  expect(1).toBe(1);', '});'].join('\n') + '\n');

    const integrity = classOf(await review(), 'test-integrity');

    expect(integrity.deviations).toContainEqual(
      expect.objectContaining({ kind: 'assertions-removed', path: 'tests/app.test.ts', observed: { netAssertionsRemoved: 1 } }),
    );
  });

  it('leaves a clean change clean, and still says what it did not examine', async () => {
    await write('src/review/contract.ts', 'export const a = 111;\n');

    const evaluation = await review();

    expect(evaluation.deviationCount).toBe(0);
    expect(evaluation.notDetermined).toEqual(['undeclared-cost', 'behavioral-claim']);
    expect(evaluation.residue.status).toBe('partial');
    expect(evaluation.residue.residueLines).toBe(1);
    expect(classOf(evaluation, 'test-integrity').notes.length).toBeGreaterThan(0);
  });

  it('does not determine invariants it was asked to hold', async () => {
    await rules({ invariants: ['src/review/contract.ts'] });
    await commit('declare an invariant');
    await write('src/review/contract.ts', 'export const a = 2;\n');

    const evaluation = await review();

    expect(classOf(evaluation, 'invariants')).toMatchObject({ state: 'not-determined' });
    expect(evaluation.notDetermined).toContain('invariants');
  });

  it('keeps changed lines out of the JSON body and marks approval as unrecorded', async () => {
    await write('src/review/contract.ts', `export const a = 1;\n${SECRET_MARKER}\nexport const f = 6;\n`);

    const body = reviewBody(await review());
    const serialized = JSON.stringify(body);

    expect(serialized).not.toContain('line-content-must-not-travel');
    expect(serialized).toContain('src/review/contract.ts');
    expect(body.approval).toMatchObject({ recorded: false });
  });

  it('prints the limits of the result next to the result', async () => {
    await write('src/review/contract.ts', 'export const a = 1111;\n');

    const text = renderReview(await review());

    expect(text).toMatch(/Residue \(partial\): 1 of 1 changed line\(s\)/);
    expect(text).toContain('nobody has attested to reading any of it');
    expect(text).toContain('This is not an approval');
    expect(text).toMatch(/\? undeclared-cost\s+not determined/);
  });
});

/**
 * git pairs renames by content similarity, and whether a given small file lands
 * above or below its threshold is git's business, not this project's. These
 * drive the classes from a change built by hand, so the delete-plus-add shape
 * is the one under test rather than whatever a git version decides.
 */
describe('a test that git reported as a delete plus an add', () => {
  const contract = (): ResolvedContract => ({
    baseRef: 'HEAD',
    baseContractPresent: true,
    scope: 'unconstrained',
    declaredScope: 'unconstrained',
    baseScope: 'unconstrained',
    invariants: 'unconstrained',
    checks: 'unconstrained',
    prohibitedMeans: 'unconstrained',
    magnitude: 'unconstrained',
    governingSurfaces: [],
    outcome: {},
    ignored: [],
    hash: 'test',
  });

  const body = ['it("tiny", () => {', '  expect(1).toBe(1);', '});'];

  const split = (from: string, to: string, toBody: string[]): Change => ({
    baseRef: 'HEAD',
    files: [
      { path: from, status: 'deleted', added: 0, removed: body.length, binary: false, untracked: false },
      { path: to, status: 'added', added: toBody.length, removed: 0, binary: false, untracked: false },
    ],
    hunks: 2,
    addedLines: new Map([[to, toBody.map((text, index) => ({ line: index + 1, text }))]]),
    removedLines: new Map([[from, body]]),
  });

  const integrityOf = (change: Change) =>
    evaluateChange(contract(), change).classes.find(result => result.class === 'test-integrity')!;

  it('is a rename, not a deletion, when the added file is the same test', () => {
    const edited = ['it("tiny", () => {', '  expect(2).toBe(2);', '});'];

    expect(integrityOf(split('tests/tiny.test.ts', 'tests/small.test.ts', edited)).deviations).toEqual([]);
  });

  it('is still a deletion when nothing similar was added', () => {
    const unrelated = ['export function helper() {', '  return 42;', '}'];

    expect(integrityOf(split('tests/tiny.test.ts', 'src/helper.ts', unrelated)).deviations).toContainEqual(
      expect.objectContaining({ kind: 'test-deleted', path: 'tests/tiny.test.ts' }),
    );
  });

  it('is a rename out of the runner selection when the pair stops looking like a test', () => {
    const edited = ['it("tiny", () => {', '  expect(2).toBe(2);', '});'];

    expect(integrityOf(split('tests/tiny.test.ts', 'tests/tiny.helper.ts', edited)).deviations).toContainEqual(
      expect.objectContaining({
        kind: 'test-renamed-out-of-selection',
        path: 'tests/tiny.helper.ts',
        observed: { previousPath: 'tests/tiny.test.ts', pairedBy: 'content similarity' },
      }),
    );
  });

  it('reports assertions the paired test lost, at the path it now has', () => {
    const weakened = ['it("tiny", () => {', '});'];

    expect(integrityOf(split('tests/tiny.test.ts', 'tests/small.test.ts', weakened)).deviations).toContainEqual(
      expect.objectContaining({
        kind: 'assertions-removed',
        path: 'tests/small.test.ts',
        observed: { netAssertionsRemoved: 1, previousPath: 'tests/tiny.test.ts' },
      }),
    );
  });
});
