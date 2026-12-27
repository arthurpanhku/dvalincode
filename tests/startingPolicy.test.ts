import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { policyHash, resolvePolicy, type OrgPolicyInput } from '../src/core/policy.js';
import type { RemediationExecutor } from '../src/remediation/executor.js';
import { runFixLoop } from '../src/remediation/fixLoop.js';
import { runDvalinScanSuite } from '../src/remediation/scannerSuite.js';
import { evaluateSecurityGate } from '../src/security/contracts.js';
import { currentHead } from '../src/security/guardedScan.js';
import { runWorkflowVerification } from '../src/security/verifyRun.js';
import { createSecurityWorkflow, loadSecurityWorkflow, type SecurityWorkflow } from '../src/security/workflow.js';

/**
 * A repair cannot free its own checks from the org policy by editing it.
 *
 * Nothing here stubs the checks: whether the denied command started is the
 * property, and the marker file it writes is how that is seen.
 */
const VULNERABLE = 'export function run(input) {\n  return eval(input);\n}\n';
const FIXED = 'export function run(input) {\n  return JSON.parse(input);\n}\n';
const NO_NODE: OrgPolicyInput = { commands: { deny: ['^node\\b'] } };
const CHECK = 'node check.js';

let repo: string;
let home: string;

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const ran = () => existsSync(path.join(repo, 'check-ran'));

function write(file: string, content: string): void {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), content);
}
function orgPolicy(policy: OrgPolicyInput | null): void {
  if (policy) write('dvalin.policy.json', JSON.stringify(policy));
  else rmSync(path.join(repo, 'dvalin.policy.json'), { force: true });
}
function commit(message: string): void {
  git('add', '-A');
  git('commit', '-q', '-m', message);
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-starting-policy-')));
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-starting-policy-home-')));
  vi.stubEnv('DVALINCODE_HOME', home);
  vi.stubEnv('DVALINCODE_POLICY_FILE', path.join(home, 'absent.json'));
  vi.stubEnv('DVALINCODE_RUNTIME_POLICY_FILE', '');
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  write('.gitignore', 'check-ran\n');
  write('package.json', '{"type":"module"}\n');
  write('check.js', "import { writeFileSync } from 'node:fs';\nwriteFileSync('check-ran', 'ran');\n");
  write('src/app.js', VULNERABLE);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repo, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('verifying a workflow', () => {
  const notes: string[] = [];
  beforeEach(() => { notes.length = 0; });

  async function start(): Promise<SecurityWorkflow> {
    const result = await runDvalinScanSuite(repo, { scanners: ['builtin'] });
    const gate = evaluateSecurityGate({ result, threshold: 'high', mode: 'all' });
    const created = await createSecurityWorkflow({ root: repo, result, gate, gitHead: await currentHead(repo) });
    // From disk, since a real verification is another process.
    return loadSecurityWorkflow(created.id);
  }
  const verify = (workflow: SecurityWorkflow) => runWorkflowVerification({
    workflow, checks: [], verifyCommands: [CHECK], onNote: note => notes.push(note),
  });
  const recordOf = (workflow: SecurityWorkflow) => workflow.verification!.record!;

  it.each([
    ['is kept', NO_NODE, 0],
    ['is deleted', null, 1],
    ['is relaxed', { network: 'on' } as OrgPolicyInput, 1],
  ])('blocks a check the starting policy denies when the file %s', async (_name, later, noted) => {
    orgPolicy(NO_NODE);
    commit('base');
    const workflow = await start();
    orgPolicy(later);
    write('src/app.js', FIXED);
    const updated = await verify(workflow);

    expect(ran()).toBe(false);
    expect(updated.state).toBe('needs_work');
    expect(recordOf(updated).checks).toEqual([expect.objectContaining({ command: CHECK, exitCode: null, passed: false })]);
    expect(recordOf(updated).policyHash).toBe(policyHash(resolvePolicy([NO_NODE])));
    expect(notes).toHaveLength(noted);
  });

  it('holds when the policy was never committed', async () => {
    commit('base');
    orgPolicy(NO_NODE);
    const workflow = await start();
    orgPolicy(null);
    await verify(workflow);
    expect(ran()).toBe(false);
  });

  it('holds when the edit is committed', async () => {
    orgPolicy(NO_NODE);
    commit('base');
    const workflow = await start();
    orgPolicy(null);
    write('src/app.js', FIXED);
    commit('fix');
    await verify(workflow);
    expect(ran()).toBe(false);
  });

  it('obeys a limit added since the start', async () => {
    commit('base');
    const workflow = await start();
    orgPolicy(NO_NODE);
    await verify(workflow);
    expect(ran()).toBe(false);
    expect(notes).toHaveLength(1);
  });

  it('runs the check when no policy denies it, so the policy is what stopped it', async () => {
    commit('base');
    await verify(await start());
    expect(ran()).toBe(true);
    expect(notes).toEqual([]);
  });

  it('uses the committed policy for a workflow from before it was kept', async () => {
    orgPolicy(NO_NODE);
    commit('base');
    const { repoPolicy: _dropped, ...older } = await start();
    orgPolicy(null);
    await verify(older);
    expect(ran()).toBe(false);
  });
});

describe('the fix loop', () => {
  async function loop(edit: () => void, extra: Partial<Parameters<typeof runFixLoop>[0]> = {}) {
    const before = await runDvalinScanSuite(repo, { scanners: ['builtin'] });
    const executor: RemediationExecutor = {
      id: 'dvalin',
      name: 'scripted executor',
      async unavailableReason() { return undefined; },
      async run() { edit(); return { output: 'done', session: 's' }; },
    };
    return runFixLoop({
      cwd: repo, baseCommit: git('rev-parse', 'HEAD').trim(), before, targets: before.findings, baseline: before.findings,
      scanners: ['builtin'], threshold: 'high', maxRounds: 1, executor, executorLabel: 'dvalin',
      verifyCommands: [CHECK], logDir: path.join(home, 'logs'), ...extra,
    });
  }

  it.each([
    ['deletes it', () => orgPolicy(null)],
    ['relaxes it', () => orgPolicy({})],
    ['breaks it', () => write('dvalin.policy.json', '{')],
  ])('keeps the starting policy when the executor %s', async (_name, edit) => {
    orgPolicy(NO_NODE);
    commit('base');
    const result = await loop(() => { edit(); write('src/app.js', FIXED); });
    expect(ran()).toBe(false);
    expect(result.outcome).not.toBe('verified');
    expect(result.record?.policyHash).toBe(policyHash(resolvePolicy([NO_NODE])));
  });

  it('uses the policy it is given over the one in the tree', async () => {
    commit('base');
    await loop(() => write('src/app.js', FIXED), { policy: resolvePolicy([NO_NODE]) });
    expect(ran()).toBe(false);
  });

  it('runs the check when no policy denies it', async () => {
    commit('base');
    await loop(() => write('src/app.js', FIXED));
    expect(ran()).toBe(true);
  });

  it('adds the limits a rebase brings in', async () => {
    commit('base');
    git('checkout', '-q', '-b', 'fix');
    git('checkout', '-q', 'main');
    orgPolicy(NO_NODE);
    commit('upstream policy');
    git('checkout', '-q', 'fix');
    await loop(() => { orgPolicy(null); write('src/app.js', FIXED); }, { rebase: { onto: 'main', maxConflictRounds: 1 } });
    expect(ran()).toBe(false);
  });
});
