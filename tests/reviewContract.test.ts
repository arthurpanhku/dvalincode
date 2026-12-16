import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDvalinProgram } from '../src/dvalinCli.js';
import { UsageError } from '../src/core/exitCodes.js';
import { REVIEW_CONTRACT_FILE, globMatches, parseContract, resolveReviewContract } from '../src/review/contract.js';

const execFileAsync = promisify(execFile);

const baseRules = {
  version: 1 as const,
  outcome: 'Standing rules for this repository.',
  scope: ['src/review/**'],
  invariants: 'unconstrained' as const,
  checks: ['test'],
  prohibitedMeans: ['new-dependency'],
  magnitude: { files: 8 },
};

describe('review contract resolution', () => {
  let cwd: string;

  const git = (...args: string[]) => execFileAsync('git', args, { cwd });
  const commit = async (message: string) => {
    await git('add', '-A');
    await git('-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-q', '-m', message);
  };
  const writeContract = async (file: string, body: unknown) =>
    writeFile(path.join(cwd, file), `${JSON.stringify(body, null, 2)}\n`, 'utf8');

  beforeEach(async () => {
    cwd = await mkdtemp(path.join(tmpdir(), 'dvalin-review-contract-'));
    await git('init', '-q', '-b', 'main');
    await writeFile(path.join(cwd, 'README.md'), 'base\n', 'utf8');
    await commit('base');
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it('reads standing rules from the base revision, not from the working tree', async () => {
    await writeContract(REVIEW_CONTRACT_FILE, baseRules);
    await commit('rules');
    // The change under review rewrites the contract to permit everything.
    await writeContract(REVIEW_CONTRACT_FILE, { ...baseRules, scope: 'unconstrained' });

    const contract = await resolveReviewContract(cwd, { baseRef: 'HEAD', declarationPath: REVIEW_CONTRACT_FILE });

    expect(contract.baseScope).toEqual(['src/review/**']);
    expect(contract.scope).toEqual(['src/review/**']);
    expect(contract.ignored).toContainEqual({ clause: 'scope', declared: 'unconstrained', base: 'src/review/**' });
  });

  it('ignores a declaration that adds a path the base rules do not cover', async () => {
    await writeContract(REVIEW_CONTRACT_FILE, baseRules);
    await commit('rules');
    await writeContract('declaration.json', { ...baseRules, scope: ['src/review/**', 'src/agent/**'] });

    const contract = await resolveReviewContract(cwd, { baseRef: 'HEAD', declarationPath: 'declaration.json' });

    expect(contract.scope).toEqual(['src/review/**']);
    expect(contract.ignored).toContainEqual({ clause: 'scope', declared: 'src/agent/**', base: 'src/review/**' });
  });

  it('keeps a declaration that narrows the base scope', async () => {
    await writeContract(REVIEW_CONTRACT_FILE, baseRules);
    await commit('rules');
    await writeContract('declaration.json', { ...baseRules, scope: ['src/review/contract.ts'] });

    const contract = await resolveReviewContract(cwd, { baseRef: 'HEAD', declarationPath: 'declaration.json' });

    expect(contract.scope).toEqual(['src/review/contract.ts']);
    expect(contract.ignored).toEqual([]);
  });

  it('reports a dropped check and a raised magnitude, and keeps the narrower of each', async () => {
    await writeContract(REVIEW_CONTRACT_FILE, baseRules);
    await commit('rules');
    await writeContract('declaration.json', {
      ...baseRules,
      checks: 'unconstrained',
      prohibitedMeans: 'unconstrained',
      magnitude: { files: 40 },
    });

    const contract = await resolveReviewContract(cwd, { baseRef: 'HEAD', declarationPath: 'declaration.json' });

    expect(contract.checks).toEqual(['test']);
    expect(contract.prohibitedMeans).toEqual(['new-dependency']);
    expect(contract.magnitude).toEqual({ files: 8 });
    expect(contract.ignored.map(entry => entry.clause).sort()).toEqual(['checks', 'magnitude', 'prohibitedMeans']);
  });

  it('records that the base revision had no standing rules', async () => {
    const contract = await resolveReviewContract(cwd, { baseRef: 'HEAD' });

    expect(contract.baseContractPresent).toBe(false);
    expect(contract.scope).toBe('unconstrained');
    expect(contract.ignored).toEqual([]);
  });

  it('hashes the effective clauses, not the advisory prose around them', async () => {
    await writeContract(REVIEW_CONTRACT_FILE, baseRules);
    await commit('rules');
    const first = await resolveReviewContract(cwd, { baseRef: 'HEAD' });

    await writeContract(REVIEW_CONTRACT_FILE, { ...baseRules, outcome: 'Entirely different prose.' });
    await commit('reworded');
    const second = await resolveReviewContract(cwd, { baseRef: 'HEAD' });

    expect(second.hash).toBe(first.hash);
  });

  it('hashes the same clauses to the same contract, whichever side declared them', async () => {
    await writeContract(REVIEW_CONTRACT_FILE, baseRules);
    await commit('rules');
    const fromBaseAlone = await resolveReviewContract(cwd, { baseRef: 'HEAD' });

    // The declaration restates the base rules, narrowing nothing. An approval
    // binds to this hash, so it must not move when no clause did.
    await writeContract('declaration.json', baseRules);
    const withRedundantDeclaration = await resolveReviewContract(cwd, {
      baseRef: 'HEAD',
      declarationPath: 'declaration.json',
    });

    expect(withRedundantDeclaration.hash).toBe(fromBaseAlone.hash);
    expect(withRedundantDeclaration.declaredScope).toEqual(['src/review/**']);
    expect(fromBaseAlone.declaredScope).toBe('unconstrained');
  });

  it('refuses a ref that would read as a flag', async () => {
    await expect(resolveReviewContract(cwd, { baseRef: '--upload-pack=touch' })).rejects.toBeInstanceOf(UsageError);
  });
});

describe('contract parsing', () => {
  it('requires an omitted clause to say "unconstrained" rather than be absent', () => {
    const { invariants, ...withoutInvariants } = baseRules;
    expect(invariants).toBe('unconstrained');
    expect(() => parseContract(JSON.stringify(withoutInvariants), 'test')).toThrow(UsageError);
  });

  it('rejects an unknown clause instead of silently dropping it', () => {
    expect(() => parseContract(JSON.stringify({ ...baseRules, scoped: ['src/**'] }), 'test')).toThrow(UsageError);
  });

  it('accepts prose as the advisory outcome', () => {
    expect(parseContract(JSON.stringify(baseRules), 'test').outcome).toBe('Standing rules for this repository.');
  });
});

describe('scope globs', () => {
  it('covers a subtree named without a wildcard', () => {
    expect(globMatches('src/review', 'src/review/contract.ts')).toBe(true);
    expect(globMatches('src/review', 'src/reviewer/contract.ts')).toBe(false);
    expect(globMatches('src/review/**', 'src/review/nested/deep.ts')).toBe(true);
    expect(globMatches('src/*.ts', 'src/a.ts')).toBe(true);
    expect(globMatches('src/*.ts', 'src/nested/a.ts')).toBe(false);
  });
});

describe('the dvalin binary', () => {
  it('has the review command the docs name', () => {
    expect(buildDvalinProgram().commands.map(command => command.name())).toContain('review');
  });
});
