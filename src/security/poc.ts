import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { sha256 } from '../audit/hash.js';
import type { AuditSink } from '../audit/log.js';
import { UsageError } from '../core/exitCodes.js';
import type { ResolvedPolicy } from '../core/policy.js';
import { pythonFor } from '../remediation/reproduce.js';
import { runProjectVerification } from '../remediation/verify.js';
import { applyChange, changedPaths, git, withBaseTrees } from './changeReproduction.js';
import { POC_BLOCKED, POC_WORKED, pocResult, type FixRecordPoc } from './fixRecord.js';

const execFileAsync = promisify(execFile);

/**
 * Attack the program before and after the change, with a proof of concept that
 * did not come from the change.
 *
 * A reproduction test comes from whoever wrote the fix, so an author who wants
 * to pass writes one the fix satisfies. Whoever runs the verifier can hold
 * something the author does not control: the reporter's exploit. It has to work
 * on the base commit, or it says nothing, and then stop working.
 *
 * It can only count against a change. One attack is one input, and a change that
 * blocks that input and nothing else also stops it.
 *
 * Dvalin cannot know who wrote a file. What it can refuse is a file the change
 * supplies, and it does.
 *
 * The file's output is never shown and never recorded. An exploit is often
 * secret until the fix has shipped, and CI logs are often public.
 */
export type ProofOfConcept = { name: string; extension: string; source: Buffer };

const RUNNERS: Record<string, 'node' | 'python' | 'sh'> = { '.js': 'node', '.mjs': 'node', '.cjs': 'node', '.ts': 'node', '.mts': 'node', '.py': 'python', '.sh': 'sh' };

/** Reads the file before anything runs, since what runs next is the change's own code. */
export async function loadProofOfConcept(file: string, root: string, baseCommit: string): Promise<ProofOfConcept> {
  const extension = path.extname(file).toLowerCase();
  if (!RUNNERS[extension]) throw new UsageError(`Cannot run proof of concept ${file}: use one of ${Object.keys(RUNNERS).join(', ')}.`);
  let source: Buffer;
  let real: string;
  try {
    real = await realpath(file);
    source = await readFile(real);
  } catch (error) {
    throw new UsageError(`Cannot read proof of concept ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const repoRoot = await realpath((await git(root, ['rev-parse', '--show-toplevel'])).trim());
  const inside = path.relative(repoRoot, real);
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) {
    const committed = await execFileAsync('git', ['show', `${baseCommit}:${inside.split(path.sep).join('/')}`], { cwd: repoRoot, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })
      .then(({ stdout }) => stdout, () => undefined);
    if (!committed?.equals(source)) {
      throw new UsageError(`${file} is inside the repository and is not what the base commit has, so the change under review may have written it. Keep the proof of concept outside the repository.`);
    }
  }
  return { name: path.basename(file), extension, source };
}

/**
 * Variables that tell a program it is being tested. Code that is safe only when
 * it sees one would pass its own tests and stay open to everyone else.
 */
const TEST_ENVIRONMENT = /^(?:CI|CONTINUOUS_INTEGRATION|BUILD_(?:ID|NUMBER)|NODE_(?:ENV|TEST_CONTEXT|OPTIONS)|JEST_WORKER_ID|VITEST\w*|TAP|MOCHA\w*|PYTEST\w*|TOX_\w+|(?:GITHUB|RUNNER|GITLAB|CI|CIRCLE|TRAVIS|BUILDKITE|JENKINS|TEAMCITY|npm)_\w+)$/;

/** Not a name a project would use, and emptied first in case the change does. */
const DIRECTORY = '.dvalin-poc';

export async function runProofsOfConcept(input: {
  root: string;
  baseCommit: string;
  proofs: ProofOfConcept[];
  timeoutMs?: number;
  audit?: AuditSink;
  policy?: ResolvedPolicy;
}): Promise<FixRecordPoc[]> {
  const { root, baseCommit } = input;
  const changed = await changedPaths(root, baseCommit);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !TEST_ENVIRONMENT.test(name)));
  const results: FixRecordPoc[] = [];
  for (const [index, proof] of input.proofs.entries()) {
    // A tree each: what the first attack leaves behind must not be taken for
    // the second one's work.
    results.push(await withBaseTrees(root, baseCommit, async checkout => {
      const before = await checkout(`before-${index}`);
      const after = await checkout(`after-${index}`);
      await applyChange(root, after.workspace, changed);
      const runner = RUNNERS[proof.extension]!;
      // From the base tree for both, so the change cannot supply the interpreter.
      const python = runner === 'python' ? await pythonFor(before.workspace) : '';
      const command = runner === 'python'
        ? `"${python.includes('/') ? path.join(before.workspace, python) : python}"`
        : runner;
      const attack = async ({ workspace, linked }: typeof before) => {
        const directory = path.join(workspace, DIRECTORY);
        await rm(directory, { recursive: true, force: true });
        await mkdir(directory, { recursive: true });
        // So that the project's own package.json does not decide how a .js file is read.
        await writeFile(path.join(directory, 'package.json'), '{}\n');
        await writeFile(path.join(directory, `poc${proof.extension}`), proof.source);
        const run = await runProjectVerification({
          cwd: workspace,
          commands: [`${command} ${DIRECTORY}/poc${proof.extension}`],
          timeoutMs: input.timeoutMs, audit: input.audit, policy: input.policy, alsoWritable: linked, env,
        });
        return { exitCode: run.evidence[0]?.exitCode ?? null };
      };
      return { name: proof.name, sha256: sha256(proof.source), before: await attack(before), after: await attack(after) };
    }));
  }
  return results;
}

export function describeProof(proof: FixRecordPoc): string {
  const exit = (code: number | null) => code === null ? 'no exit code' : `exit ${code}`;
  switch (pocResult([proof])) {
    case 'works':
      return `proof of concept ${proof.name}: the attack still works with the change applied`;
    case 'stopped':
      return `proof of concept ${proof.name}: the attack worked on the base commit and does not work with the change applied. That covers this one attack, not every form of it`;
    default:
      return proof.before.exitCode !== POC_WORKED
        ? `proof of concept ${proof.name} did not show the vulnerability on the base commit (${exit(proof.before.exitCode)}, expected ${POC_WORKED}), so it says nothing about the change. It runs with the dependencies installed now, so an upgrade cannot be judged this way`
        : `proof of concept ${proof.name} could not tell whether the attack still works (${exit(proof.after.exitCode)}, expected ${POC_BLOCKED} or ${POC_WORKED}). The change may have altered what it calls`;
  }
}
