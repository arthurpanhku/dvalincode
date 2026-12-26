import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildProgram } from '../src/cli.js';
import { buildDvalinProgram } from '../src/dvalinCli.js';
import { executorForLogin, resolvePrContext, type GhReader } from '../src/security/prContext.js';
import { renderVerifyPr } from '../src/commands/verifyPr.js';
import { reverifyFixRecord } from '../src/security/reverify.js';
import { normalizeDeclaredIds, parseDeclarationTrailers } from '../src/security/refereeClaim.js';
import { EVAL_REPRO_TEST, NODE_TEST_PACKAGE } from './reproFixture.js';

/**
 * What `verify-pr` has to work out before any scanner runs: which base, which
 * claim, and who wrote the change.
 *
 * The verdict machinery is covered by the referee and reverify suites; this is
 * about the part that has to be right for those to be judging the right thing.
 * A verdict reached against the wrong base is worse than no verdict, and the
 * failures here are the ones that decide whether somebody keeps the tool or
 * deletes it after the first run.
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

function commit(message: string): string {
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD').trim();
}

/** A `gh` that fails the test if it is consulted at all. */
const forbiddenGh: GhReader = () => {
  throw new Error('gh must not be consulted when the host already stated the facts');
};

const noGh: GhReader = async () => undefined;

function eventFile(body: unknown): string {
  const file = path.join(repo, 'event.json');
  writeFileSync(file, JSON.stringify(body));
  return file;
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-pr-context-')));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  write('src/app.js', 'export const a = 1;\n');
  commit('base');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('finding the base', () => {
  it('prefers a merge base over the base branch tip', async () => {
    git('checkout', '-q', '-b', 'feature');
    write('src/app.js', 'export const a = 2;\n');
    const branchPoint = git('rev-parse', 'main').trim();
    commit('change');
    // main moves on after the branch was cut. Judging against its tip would
    // charge this change for whatever landed there in the meantime.
    git('checkout', '-q', 'main');
    write('src/other.js', 'export const b = 1;\n');
    commit('unrelated work on main');
    git('checkout', '-q', 'feature');

    const resolved = await resolvePrContext(repo, { env: {}, gh: noGh });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.context.base.commit).toBe(branchPoint);
    expect(resolved.context.base.mergeBase).toBe(true);
    expect(resolved.context.head.branch).toBe('feature');
  });

  it('falls back from the workflow event to the default branch, and says which it used', async () => {
    git('checkout', '-q', '-b', 'feature');
    write('src/app.js', 'export const a = 2;\n');
    commit('change');

    const fromDefault = await resolvePrContext(repo, { env: {}, gh: noGh });
    expect(fromDefault.ok && fromDefault.context.base.origin).toBe('default-branch');
    expect(fromDefault.ok && fromDefault.context.base.ref).toBe('main');

    const sha = git('rev-parse', 'main').trim();
    const fromEvent = await resolvePrContext(repo, {
      env: { GITHUB_EVENT_PATH: eventFile({ pull_request: { base: { sha, ref: 'main' } } }) },
      gh: forbiddenGh,
    });
    expect(fromEvent.ok && fromEvent.context.base.origin).toBe('github-actions-event');
  });

  it('lets an explicit base win over everything, and never asks gh when it has one', async () => {
    git('checkout', '-q', '-b', 'feature');
    write('src/app.js', 'export const a = 2;\n');
    commit('change');
    const resolved = await resolvePrContext(repo, {
      base: 'main',
      env: { GITHUB_EVENT_PATH: eventFile({ pull_request: { base: { ref: 'nonexistent' } } }) },
      gh: forbiddenGh,
    });
    expect(resolved.ok && resolved.context.base.origin).toBe('explicit');
  });

  it('does not treat the branch\'s own published copy as its base', async () => {
    // A branch tracking origin/<itself> is not a base: comparing a change to
    // the published copy of itself compares it to itself and finds nothing.
    git('checkout', '-q', '-b', 'feature');
    write('src/app.js', 'export const a = 2;\n');
    commit('change');
    git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
    // Set directly: `--set-upstream-to` wants a real remote configured, and
    // what is under test is only how an upstream ref is read.
    git('config', 'remote.origin.url', '.');
    git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
    git('config', 'branch.feature.remote', 'origin');
    git('config', 'branch.feature.merge', 'refs/heads/feature');
    expect(git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}').trim()).toBe('origin/feature');

    const resolved = await resolvePrContext(repo, { env: {}, gh: noGh });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.context.base.origin).not.toBe('upstream-branch');
    expect(resolved.context.base.commit).not.toBe(resolved.context.head.commit);
  });
});

describe('refusing to guess, specifically', () => {
  it('names the directory when it is not a repository, and what to do', async () => {
    const outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-not-a-repo-')));
    try {
      const resolved = await resolvePrContext(outside, { env: {}, gh: noGh });
      expect(resolved.ok).toBe(false);
      if (resolved.ok) return;
      expect(resolved.failure.reason).toContain('is not a git repository');
      expect(resolved.failure.remedy).toContain('checkout of the change');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('says so when base and head are the same commit rather than verifying nothing', async () => {
    const resolved = await resolvePrContext(repo, { base: 'HEAD', env: {}, gh: noGh });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.failure.reason).toContain('the same commit');
    expect(resolved.failure.remedy).toContain('--base');
  });

  it('names the missing revision and the fetch that would fix it', async () => {
    const resolved = await resolvePrContext(repo, { base: 'origin/absent', env: {}, gh: noGh });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.failure.reason).toContain('origin/absent');
    expect(resolved.failure.remedy).toContain('fetch-depth: 0');
  });

  it('rejects an executor it cannot record, naming the ones it can', async () => {
    git('checkout', '-q', '-b', 'feature');
    write('src/app.js', 'export const a = 2;\n');
    commit('change');
    const resolved = await resolvePrContext(repo, { executor: 'claude-code', env: {}, gh: noGh });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.failure.remedy).toContain('dependabot');
  });
});

describe('reading what the change says about itself', () => {
  beforeEach(() => {
    git('checkout', '-q', '-b', 'feature');
    write('src/app.js', 'export const a = 2;\n');
    commit('fix: something\n\nDvalin-Declares: rule:dvalin/eval\n');
  });

  it('reads a bot body whole, because a bot body is a template', async () => {
    const resolved = await resolvePrContext(repo, {
      env: {
        GITHUB_EVENT_PATH: eventFile({
          pull_request: { base: { ref: 'main' }, body: 'Fixes GHSA-jf85-cpcp-j695.', user: { login: 'dependabot[bot]' } },
        }),
      },
      gh: forbiddenGh,
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.context.executor).toBe('dependabot');
    expect(resolved.context.claim.trailersOnly).toBe(false);
    expect(resolved.context.claim.text).toContain('GHSA-jf85-cpcp-j695');
  });

  it('reads only trailers out of anything a person may have written', async () => {
    // The failure this prevents: prose that *explains* an advisory reads
    // exactly like prose that *claims* to have repaired one, and guessing
    // wrong fails a pull request for describing a bug.
    const resolved = await resolvePrContext(repo, {
      env: {
        GITHUB_EVENT_PATH: eventFile({
          pull_request: { base: { ref: 'main' }, body: 'Same class of bug as GHSA-jf85-cpcp-j695, explained below.', user: { login: 'a-person' } },
        }),
      },
      gh: forbiddenGh,
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.context.executor).toBe('human');
    expect(resolved.context.claim.trailersOnly).toBe(true);
  });

  it('falls back to commit messages, and reads those for trailers only whatever the executor', async () => {
    const resolved = await resolvePrContext(repo, { executor: 'dependabot', env: {}, gh: noGh });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.context.claim.source).toBe('commit-messages');
    // A commit message is prose even when a bot wrote it.
    expect(resolved.context.claim.trailersOnly).toBe(true);
    expect(resolved.context.claim.text).toContain('Dvalin-Declares');
    expect(resolved.context.notes.join(' ')).toContain('commit messages');
  });
});

describe('who the host says wrote it', () => {
  it('maps the bot logins the hosts actually use', () => {
    expect(executorForLogin('dependabot[bot]')).toBe('dependabot');
    expect(executorForLogin('renovate[bot]')).toBe('renovate');
    expect(executorForLogin('copilot-swe-agent[bot]')).toBe('copilot-autofix');
    expect(executorForLogin('snyk-bot')).toBe('snyk');
    expect(executorForLogin('some-maintainer')).toBeUndefined();
  });
});

describe('the whole front door, end to end', () => {
  it('discovers the base and the claim, then reaches a verdict on the real code', async () => {
    // No flags, no policy beyond the repository's own, no pull request: the
    // first minute somebody spends with this, with a scanner actually running.
    write('dvalin.security.json', JSON.stringify({
      version: 1,
      scanners: ['builtin'],
      gate: { severity: 'high', mode: 'new' },
      checks: ['test'],
    }));
    write('package.json', NODE_TEST_PACKAGE);
    write('src/app.js', 'export function run(input) {\n  return eval(input);\n}\n');
    commit('base: a route that evaluates user input');
    git('checkout', '-q', '-b', 'fix/eval');
    write('src/app.js', 'export function run(input) {\n  return JSON.parse(input);\n}\n');
    write('tests/app.test.js', EVAL_REPRO_TEST);
    commit('fix: parse instead of evaluating\n\nDvalin-Declares: rule:dvalin/eval\n');

    const resolved = await resolvePrContext(repo, { env: {}, gh: noGh });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const context = resolved.context;
    expect(context.base.mergeBase).toBe(true);

    const report = await reverifyFixRecord({
      declared: {
        declaredIds: normalizeDeclaredIds(parseDeclarationTrailers(context.claim.text)),
        executor: context.executor,
        origin: context.claim.origin,
        sourceText: context.claim.text,
      },
      root: repo,
      base: context.base.commit,
      runChecks: async () => [{ kind: 'test', command: 'npm run test', exitCode: 0, passed: true }],
    });

    expect(report.verdict).toBe('verified');
    const rendered = renderVerifyPr(context, report);
    // The headline is the first line, because it is the only line most people
    // read before deciding.
    expect(rendered.split('\n')[0]).toBe('✅ DVALIN VERDICT: VERIFIED');
    expect(rendered).toContain('found via default-branch');
    expect(rendered).toContain('Dvalin-Declares trailers only');
    // One recommendation, not two: the referee body under the header must not
    // repeat it.
    expect(rendered.split('The repair held up here').length - 1).toBe(1);
  }, 30_000);
});

describe('the front door is on both binaries', () => {
  it('answers to verify-pr as a top-level command', () => {
    for (const program of [buildProgram(), buildDvalinProgram()]) {
      const names = program.commands.map(command => command.name());
      expect(names).toContain('verify-pr');
    }
  });
});
