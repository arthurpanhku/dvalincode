import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  loadPolicy,
  orgPolicySchema,
  policyHash,
  PolicyLoadError,
  resolvePolicy,
  type OrgPolicyInput,
  type ResolvedPolicy,
} from '../core/policy.js';
import type { SecurityWorkflow } from './workflow.js';

const execFileAsync = promisify(execFile);

export type StartingPolicy = {
  policy: ResolvedPolicy;
  hash: string;
  /** The file no longer allows and forbids what it did when the work started. */
  edited: boolean;
};

/**
 * The org policy to verify a workflow under: the one it started with, narrowed
 * by the one in the workspace now. An edit made meanwhile can add a limit, and
 * cannot lift one.
 */
export async function workflowPolicy(workflow: SecurityWorkflow): Promise<StartingPolicy> {
  const now = loadPolicy(workflow.root);
  // Older workflows did not keep it. What was committed when they started is
  // the closest thing left.
  const started = workflow.repoPolicy === undefined
    ? await committedOrgPolicy(workflow.root, workflow.gitHead)
    : orgPolicySchema.parse(workflow.repoPolicy);
  const policy = resolvePolicy([now.policy, started]);
  return {
    policy,
    hash: policyHash(policy),
    edited: policyHash(resolvePolicy([started])) !== policyHash(resolvePolicy([now.repo])),
  };
}

/** `dvalin.policy.json` as a commit has it; `{}` when it has none, or there is no such commit. */
export async function committedOrgPolicy(root: string, commit: string | undefined): Promise<OrgPolicyInput> {
  if (!commit) return {};
  // `./` keeps it relative to a workspace that is a subdirectory of its repository.
  const listed = await git(root, ['ls-tree', '--name-only', commit, '--', './dvalin.policy.json']).catch(() => '');
  if (!listed.trim()) return {};
  const raw = await git(root, ['show', `${commit}:./dvalin.policy.json`]);
  try {
    return orgPolicySchema.parse(JSON.parse(raw));
  } catch (error) {
    throw new PolicyLoadError([{
      layer: 'repo',
      path: `dvalin.policy.json at ${commit.slice(0, 12)}`,
      present: true,
      hash: null,
      error: error instanceof Error ? error.message : String(error),
    }]);
  }
}

async function git(cwd: string, args: string[]): Promise<string> {
  return (await execFileAsync('git', args, { cwd })).stdout;
}
