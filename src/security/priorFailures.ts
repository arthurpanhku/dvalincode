import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { AuditSink } from '../audit/log.js';
import type { ResolvedPolicy } from '../core/policy.js';
import { runProjectVerification, type VerificationRun } from '../remediation/verify.js';
import { changedPaths, git, linkDependencies, makeScratch } from './changeReproduction.js';
import { isInstalledManifest } from './contracts.js';
import { newlyFailed } from './failedTests.js';
import type { SecurityCheckEvidence } from './workflow.js';

/**
 * Tell a check the change broke from one that was failing already.
 *
 * A failed check used to count against the change either way, so a project with
 * one broken test could not have any repair judged. Each failed check runs again
 * on the base commit, in a scratch tree. If every test that fails now failed
 * there too, the check says nothing about this change: not that it broke
 * something, and not that it did not, since those tests could not have shown it.
 *
 * The exit code alone cannot tell. A run that fails for one test and a run that
 * fails for two exit the same, and a scratch tree can fail for reasons of its
 * own. So this needs the names, and without them the failure stands.
 */
export async function findPriorFailures(input: {
  root: string;
  baseCommit: string;
  run: VerificationRun;
  timeoutMs?: number;
  audit?: AuditSink;
  policy?: ResolvedPolicy;
}): Promise<{ checks: SecurityCheckEvidence[]; notes: string[] }> {
  const { root, baseCommit, run } = input;
  const notes: string[] = [];
  const checks = [...run.evidence];
  const candidates = checks.flatMap((check, index) => {
    if (check.passed || !check.exitCode) return [];
    const failed = run.failedTests[index];
    if (failed) return [{ check, index, failed }];
    notes.push(`${check.command} failed, and which tests failed could not be read from its output, so it was not compared with the base commit`);
    return [];
  });
  if (!candidates.length) return { checks, notes };

  const changed = await changedPaths(root, baseCommit);
  // The base commit would run with the dependencies installed for the change, so
  // a test that an upgrade broke would look as if it had been failing all along.
  const manifest = [...changed.present, ...changed.deleted].find(isInstalledManifest);
  if (manifest) {
    notes.push(`${candidates.map(entry => entry.check.command).join(', ')} failed. Whether it failed before the change was not checked: the change edits ${manifest}, and only its own dependencies are installed here`);
    return { checks, notes };
  }

  const repoRoot = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
  const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
  const scratch = await makeScratch();
  const tree = path.join(scratch, 'tree');
  const workspace = path.join(tree, prefix);
  try {
    await git(repoRoot, ['worktree', 'add', '--detach', '--quiet', tree, baseCommit]);
    await mkdir(workspace, { recursive: true });
    const linked = await linkDependencies(repoRoot, tree);
    for (const { check, index, failed } of candidates) {
      const base = await runProjectVerification({
        cwd: workspace,
        commands: [check.command],
        timeoutMs: input.timeoutMs,
        audit: input.audit,
        policy: input.policy,
        alsoWritable: linked,
      });
      const before = base.evidence[0];
      const names = base.failedTests[0];
      if (!before || before.passed || before.exitCode !== check.exitCode || !names) {
        notes.push(`${check.command} failed with this change and did not fail in the same way on the base commit`);
        continue;
      }
      const added = newlyFailed(names, failed);
      if (added.length) {
        notes.push(`${check.command} fails on the base commit too, but ${added.length} failure(s) are new with this change`);
        continue;
      }
      checks[index] = { ...check, before: { exitCode: check.exitCode! } };
      notes.push(`${check.command} was already failing: everything that fails with this change also fails on the base commit. It does not count against the change, and it cannot show that the change broke nothing`);
    }
  } finally {
    await git(repoRoot, ['worktree', 'remove', '--force', tree]).catch(() => undefined);
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
  return { checks, notes };
}
