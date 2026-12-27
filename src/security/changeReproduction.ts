import type { FailedCheckOutput } from './checkOutput.js';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AuditSink } from '../audit/log.js';
import type { ResolvedPolicy } from '../core/policy.js';
import { isTestPath } from '../remediation/evasion.js';
import { classifyReproExit, hashFiles, reproCommand, resolveReproRunner } from '../remediation/reproduce.js';
import { runProjectVerification } from '../remediation/verify.js';
import { loadSecurityConfig } from './config.js';
import type { FixRecordReproduction } from './fixRecord.js';
import type { SecurityCheckEvidence } from './workflow.js';

const execFileAsync = promisify(execFile);

/**
 * Look for a reproduction among the tests a change carries.
 *
 * The fix loop asks for a reproduction before the fix and holds it in hand. A
 * change that arrives finished — a pull request, an agent calling
 * `dvalin_verify_findings` — has at most the regression test it was written
 * with. That is enough to observe the same flip: put the change's tests on the
 * base commit's code, where they must fail, then add the rest of the change,
 * where the same bytes must pass.
 *
 * Both runs happen in one throwaway tree, never in the workspace, which here
 * may be somebody's uncommitted work. The second run is also the control: a
 * tree that is missing something the tests need fails both times, and is
 * reported as no evidence rather than read as a vulnerability.
 *
 * What it cannot tell is whether the test exercises the vulnerability or some
 * other behavior the change altered. A reviewer can; the record names the file.
 */
export type ChangeReproduction = {
  status: 'confirmed' | 'not-confirmed' | 'not-attempted';
  /** Why it is not confirmed, in words a person can act on. */
  detail: string;
  /** Both present only when confirmed: what the record carries, and the passing run as a check. */
  reproduction?: FixRecordReproduction;
  check?: SecurityCheckEvidence;
  /** The run that stood in the way, when one did. For display only; never recorded. */
  failed?: FailedCheckOutput;
};

/** Installed dependencies: linked into the scratch tree, since git does not carry them. */
const DEPENDENCY_DIRS = new Set(['node_modules', '.venv', 'venv', 'vendor']);

/** Past this many files, a run that errors is reported rather than taken apart. */
const MAX_SEPARATE_RUNS = 10;

/** Files a test runner can be pointed at, as opposed to fixtures and helpers under a test directory. */
export const RUNNABLE_TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.(?:py|go)$|Tests?\.(?:java|kt|cs)$/;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|py|go|rb|java|kt|cs)$/;
const SUPPORT_FILE = /(?:^|\/)(?:fixtures?|testdata|__snapshots__|__mocks__|helpers?|support)\/|(?:^|\/)(?:conftest|__init__)\.py$/;

export async function reproduceFromChange(input: {
  root: string;
  baseCommit: string;
  timeoutMs?: number;
  audit?: AuditSink;
  /** The org policy both runs obey; otherwise each reads the scratch tree's, which the change overwrites before the second. */
  policy?: ResolvedPolicy;
  /** Dependency seam for deterministic tests. */
  run?: (cwd: string, command: string) => Promise<{ exitCode: number | null; tail: string }>;
}): Promise<ChangeReproduction> {
  const { root, baseCommit } = input;
  const changed = await changedPaths(root, baseCommit);
  const testFiles = changed.present.filter(isTestPath);
  let tests = pickTests(testFiles);
  if (!tests.length) return { status: 'not-attempted', detail: 'the change adds or edits no test' };
  if (![...changed.present, ...changed.deleted].some(file => !isTestPath(file))) {
    return { status: 'not-attempted', detail: 'the change has no code outside its tests, so there is no fix to compare against' };
  }

  const repoRoot = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
  const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
  const scratch = await makeScratch();
  const tree = path.join(scratch, 'tree');
  const workspace = path.join(tree, prefix);
  try {
    await git(repoRoot, ['worktree', 'add', '--detach', '--quiet', tree, baseCommit]);
    await mkdir(workspace, { recursive: true });

    // The runner comes from the base commit, like every other rule: a change
    // that picked it could pick one that fails first and passes second.
    // Dependencies first: a linked virtualenv is where Python's runner lives.
    const linked = await linkDependencies(repoRoot, tree);
    const configured = await loadSecurityConfig(workspace).then(value => value.config.reproduce, () => undefined);
    const runner = await resolveReproRunner(workspace, { configured });
    if (!runner) {
      return { status: 'not-attempted', detail: 'no test runner was detected on the base commit; set `reproduce` in its dvalin.security.json' };
    }
    const run = input.run ?? (async (cwd: string, command: string) => {
      const result = await runProjectVerification({ cwd, commands: [command], timeoutMs: input.timeoutMs, audit: input.audit, policy: input.policy, alsoWritable: linked });
      return { exitCode: result.evidence[0]?.exitCode ?? null, tail: result.outputTails[0] ?? '' };
    });
    let command = reproCommand(runner.template, tests);

    await overlay(root, workspace, testFiles);
    // Before anything runs: a test must not get to rewrite itself first.
    const written = await hashFiles(workspace, tests);
    let before = await run(workspace, command);
    let beforeOutcome = classifyReproExit(runner, before.exitCode, before.tail);
    if (beforeOutcome !== 'passed' && tests.length > 1 && tests.length <= MAX_SEPARATE_RUNS) {
      // A real fix often brings a unit test for the helper it adds, which
      // cannot load without it. One such file can stop the whole run, or go
      // unnoticed inside it. Alone, each file shows whether it demonstrates
      // anything, and the record names only those that do.
      const failing: string[] = [];
      for (const test of tests) {
        const alone = await run(workspace, reproCommand(runner.template, [test]));
        if (classifyReproExit(runner, alone.exitCode, alone.tail) === 'failed') {
          failing.push(test);
          before = alone;
        }
      }
      if (failing.length) {
        tests = failing;
        command = reproCommand(runner.template, tests);
        // Observed under the command the record will name, not inferred from its parts.
        if (tests.length > 1) before = await run(workspace, command);
        beforeOutcome = classifyReproExit(runner, before.exitCode, before.tail);
      } else {
        beforeOutcome = 'error';
      }
    }
    const hashes = written.filter(test => tests.includes(test.path));
    if (beforeOutcome === 'passed') {
      return { status: 'not-confirmed', detail: `${tests.join(', ')} already passed on the unfixed code, so nothing there demonstrates the vulnerability` };
    }
    if (beforeOutcome === 'error') {
      return { status: 'not-confirmed', detail: `${tests.join(', ')} did not reach a failing assertion on the unfixed code (exit ${before.exitCode ?? 'none'})`, failed: { command, exitCode: before.exitCode, output: before.tail } };
    }

    await applyChange(root, workspace, changed);
    const after = await run(workspace, command);
    if (classifyReproExit(runner, after.exitCode, after.tail) !== 'passed') {
      return { status: 'not-confirmed', detail: `${tests.join(', ')} failed on the unfixed code and still did not pass with the change applied (exit ${after.exitCode ?? 'none'})`, failed: { command, exitCode: after.exitCode, output: after.tail } };
    }
    const now = await hashFiles(workspace, tests);
    if (now.some((test, index) => test.sha256 !== hashes[index]!.sha256)) {
      return { status: 'not-confirmed', detail: `${tests.join(', ')} changed between the two runs` };
    }
    return {
      status: 'confirmed',
      detail: `${tests.join(', ')} failed on the unfixed code and passed with the change applied`,
      reproduction: {
        status: 'reproduced',
        command,
        tests: hashes,
        before: { exitCode: before.exitCode },
        after: { exitCode: after.exitCode },
      },
      check: { kind: 'reproduce', command, exitCode: after.exitCode, passed: true },
    };
  } finally {
    await git(repoRoot, ['worktree', 'remove', '--force', tree]).catch(() => undefined);
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Named test files when there are any; otherwise whatever source sits under a test directory. */
function pickTests(files: string[]): string[] {
  const named = files.filter(file => RUNNABLE_TEST.test(file));
  return named.length ? named : files.filter(file => SOURCE_FILE.test(file) && !SUPPORT_FILE.test(file));
}

export async function changedPaths(root: string, baseCommit: string): Promise<{ present: string[]; deleted: string[] }> {
  const list = async (args: string[]) => (await git(root, args)).split('\0').filter(Boolean);
  const diff = ['diff', '--name-only', '-z', '--no-renames', '--relative'];
  const deleted = await list([...diff, '--diff-filter=D', baseCommit, '--', '.']);
  const tracked = await list([...diff, '--diff-filter=d', baseCommit, '--', '.']);
  // Installed dependencies nobody ignored are linked, not part of the change.
  // A tracked `vendor/` is part of it.
  const untracked = (await list(['ls-files', '-z', '--others', '--exclude-standard']))
    .filter(file => !file.split('/').some(part => DEPENDENCY_DIRS.has(part)));
  return { present: [...new Set([...tracked, ...untracked])].sort(), deleted };
}

/** Bring a tree of the base commit to where the change left the workspace. */
export async function applyChange(root: string, workspace: string, changed: { present: string[]; deleted: string[] }): Promise<void> {
  await overlay(root, workspace, changed.present);
  for (const file of changed.deleted) await rm(path.join(workspace, file), { force: true });
}

export type BaseTree = { workspace: string; linked: string[] };

/** Throwaway trees of the base commit, dependencies linked, gone when `use` returns. */
export async function withBaseTrees<T>(root: string, baseCommit: string, use: (checkout: (name: string) => Promise<BaseTree>) => Promise<T>): Promise<T> {
  const repoRoot = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
  const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
  const scratch = await makeScratch();
  const trees: string[] = [];
  try {
    return await use(async name => {
      const tree = path.join(scratch, name);
      trees.push(tree);
      await git(repoRoot, ['worktree', 'add', '--detach', '--quiet', tree, baseCommit]);
      const workspace = path.join(tree, prefix);
      await mkdir(workspace, { recursive: true });
      return { workspace, linked: await linkDependencies(repoRoot, tree) };
    });
  } finally {
    for (const tree of trees) await git(repoRoot, ['worktree', 'remove', '--force', tree]).catch(() => undefined);
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function overlay(from: string, to: string, files: string[]): Promise<void> {
  for (const file of files) {
    const target = path.join(to, file);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(from, file), target);
  }
}

/**
 * Returns the directories the checks may write to through the links: Vite puts
 * a compiled config in `node_modules`. One that resolves outside the repository
 * is left out, or a check that ran earlier could swap it for a link to anywhere.
 */
export async function linkDependencies(repoRoot: string, tree: string): Promise<string[]> {
  const linked: string[] = [];
  const realRoot = await realpath(repoRoot);
  const list = ['ls-files', '-z', '--others', '--directory'];
  const entries = new Set([
    ...(await git(repoRoot, [...list, '--ignored', '--exclude-standard'])).split('\0'),
    ...(await git(repoRoot, [...list, '--exclude-standard'])).split('\0'),
  ]);
  for (const entry of entries) {
    // No trailing slash when the directory is itself a symlink.
    const relative = entry.replace(/\/$/, '');
    if (!DEPENDENCY_DIRS.has(path.posix.basename(relative))) continue;
    const target = path.join(tree, relative);
    await mkdir(path.dirname(target), { recursive: true });
    const source = path.join(repoRoot, relative);
    await symlink(source, target, 'junction').catch(() => undefined);
    const real = await realpath(source).catch(() => undefined);
    if (real?.startsWith(realRoot + path.sep)) linked.push(real);
  }
  return linked;
}

/**
 * Under Dvalin's own directory, not the system temp one: the Linux sandbox
 * mounts an empty /tmp, and a tree placed there would vanish from the checks.
 */
export async function makeScratch(): Promise<string> {
  const parent = path.join(process.env.DVALINCODE_HOME ?? path.join(os.homedir(), '.dvalincode'), 'scratch');
  try {
    await mkdir(parent, { recursive: true });
    return await mkdtemp(path.join(parent, 'reproduce-'));
  } catch {
    return mkdtemp(path.join(os.tmpdir(), 'dvalin-reproduce-'));
  }
}

export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}
