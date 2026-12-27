import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { AuditSink } from '../audit/log.js';
import { UsageError } from '../core/exitCodes.js';
import { failedOutputs, runProjectVerification } from '../remediation/verify.js';
import type { FailedCheckOutput } from './checkOutput.js';
import { runDvalinScanSuite, type DvalinScanSuiteResult } from '../remediation/scannerSuite.js';
import { replayBaseChecks } from './baseReplay.js';
import { findPriorFailures } from './priorFailures.js';
import { reproduceFromChange, type ChangeReproduction } from './changeReproduction.js';
import { classifyTarget, deriveCoverage, snapshotFinding } from './contracts.js';
import { saveFixRecord } from './fixRecordStore.js';
import { guardedScan } from './guardedScan.js';
import { workflowPolicy } from './startingPolicy.js';
import { pickProjectCheck, type CheckKind } from '../core/projectChecks.js';
import { DEFAULT_KINDS } from '../remediation/verify.js';
import type { DvalinSecurityConfig } from './config.js';
import type { FixExecutor } from './fixRecord.js';
import {
  originalGate,
  evaluateWorkflowVerificationGate,
  verifySecurityWorkflow,
  type SecurityCheckEvidence,
  type SecurityWorkflow,
} from './workflow.js';

const execFileAsync = promisify(execFile);

/**
 * The one verification path.
 *
 * Every surface that verifies a repair — this command, the `--fix --verify`
 * pipeline, and the MCP server — comes through here, so "verified" means the
 * same thing regardless of who asked. Dvalin re-scans, Dvalin runs the checks,
 * and the record is issued from what Dvalin observed.
 */
export async function runWorkflowVerification(input: {
  workflow: SecurityWorkflow;
  checks: DvalinSecurityConfig['checks'];
  timeoutMs?: number;
  /** Told what each failing check printed; see checkOutput.ts for why that is not in the result. */
  onFailedCheck?: (failed: FailedCheckOutput) => void;
  /** Told what a person should know about the run, such as an edited org policy that did not take effect. */
  onNote?: (note: string) => void;
  executor?: FixExecutor;
  verifyCommands?: string[];
  /** Dependency seam used by MCP hosts and deterministic contract tests. */
  runScan?: (
    cwd: string,
    options: NonNullable<Parameters<typeof runDvalinScanSuite>[1]>,
  ) => ReturnType<typeof runDvalinScanSuite>;
}): Promise<SecurityWorkflow> {
  const { workflow } = input;
  await requireKnownStart(workflow);
  // Before anything runs: the checks are the change's own code, and could edit it too.
  const started = await workflowPolicy(workflow);
  if (started.edited) {
    input.onNote?.('dvalin.policy.json changed after this workflow started; its original limits still applied. Run a new scan to start under the new policy.');
  }
  // The checks are governed commands; opening a run puts them in the
  // hash-chained log so the record has something to anchor to.
  const audit = new AuditSink(`verify-${randomUUID().slice(0, 8)}`);
  audit.append({
    type: 'run_start',
    task: `security verify ${workflow.id}`,
    mode: 'security-verify',
    provider: 'none',
    model: 'none',
    cwd: workflow.root,
    gitHead: null,
    policyHash: started.hash,
  });

  let result: DvalinScanSuiteResult;
  let guarded: Awaited<ReturnType<typeof guardedScan>>;
  let verification: Awaited<ReturnType<typeof runProjectVerification>>;
  let checked: SecurityCheckEvidence[];
  let reproduced: ChangeReproduction | undefined;
  let replayed: Awaited<ReturnType<typeof replayBaseChecks>> | undefined;
  let status: 'done' | 'error' = 'done';
  try {
    // Measured against where the workflow started, so suppressions the repair
    // added are undone for the scan and its evasions recorded. Workflows that
    // lack `gitHead` fall back to HEAD, which `requireKnownStart` found unmoved.
    guarded = await guardedScan({
      root: workflow.root,
      baseCommit: workflow.gitHead ?? 'HEAD',
      scanners: workflow.scanners,
      timeoutMs: input.timeoutMs,
      targets: originalGate(workflow).blocking,
      policy: started.policy,
      // Resolved rather than taken from the run below, because the scan has to
      // happen before the checks do: the checks are the reviewed change's own
      // commands, and whatever they leave behind — build output, a coverage
      // report — would otherwise be scanned as though the repair had added it.
      // Picking a check is a filesystem probe with no side effects, so asking
      // twice costs nothing and keeps that order.
      checks: await resolveCheckCommands(workflow.root, input.checks, input.verifyCommands),
      runScan: input.runScan,
    });
    result = guarded.result;
    verification = await runProjectVerification({
      cwd: workflow.root,
      kinds: input.checks,
      commands: input.verifyCommands?.length ? input.verifyCommands : undefined,
      timeoutMs: input.timeoutMs,
      audit,
      policy: started.policy,
    });
    checked = verification.evidence;
    if (guarded.base) {
      const prior = await findPriorFailures({ root: workflow.root, baseCommit: guarded.base, run: verification, timeoutMs: input.timeoutMs, audit, policy: started.policy });
      checked = prior.checks;
      for (const note of prior.notes) input.onNote?.(note);
    }
    if (guarded.base && originalGate(workflow).blocking.some(finding => classifyTarget(finding) === 'code')) {
      reproduced = await reproduceFromChange({ root: workflow.root, baseCommit: guarded.base, timeoutMs: input.timeoutMs, audit, policy: started.policy });
    }
    const original = originalGate(workflow).blocking;
    const present = new Set(result.findings.map(finding => snapshotFinding(finding).targetFingerprint));
    if (guarded.base && checked.length && checked.every(check => check.passed) && !original.some(target => present.has(target.targetFingerprint))) {
      replayed = await replayBaseChecks({
        root: workflow.root,
        baseCommit: guarded.base,
        targets: original.map(target => target.path),
        evasion: guarded.evasion ?? [],
        kinds: input.checks,
        commands: input.verifyCommands,
        timeoutMs: input.timeoutMs,
        audit,
        policy: started.policy,
      });
      for (const note of replayed.notes) input.onNote?.(note);
    }
  } catch (error) {
    // Recorded as what it was. A run that threw must not be written into the
    // chain as a clean completion — that is the one thing the log exists to
    // make impossible.
    status = 'error';
    throw error;
  } finally {
    audit.append({ type: 'run_end', status, iterations: 1, warnings: audit.getWarnings() });
  }

  const gate = evaluateWorkflowVerificationGate(workflow, result);
  const updated = await verifySecurityWorkflow({
    workflow,
    result,
    gate,
    checks: [...checked, ...(reproduced?.check ? [reproduced.check] : [])],
    coverage: deriveCoverage(result),
    executor: input.executor,
    audit: { runId: audit.runId, headHash: audit.head() },
    policyHash: started.hash,
    ...(guarded.evasion ? { evasion: guarded.evasion } : {}),
    ...(replayed ? { replay: replayed.replay } : {}),
    ...(reproduced?.reproduction ? { reproduction: reproduced.reproduction } : {}),
  });
  for (const each of [...failedOutputs(verification), ...(reproduced?.failed ? [reproduced.failed] : []), ...(replayed?.failed ?? [])]) input.onFailedCheck?.(each);
  if (updated.verification?.record) saveFixRecord(updated.verification.record);
  return updated;
}

/**
 * Refuse a workflow that does not say which commit it started from once commits
 * have been made since. Measured against HEAD, a repair that is already in HEAD
 * changes nothing, so an ignore file it added would pass for a fix.
 */
async function requireKnownStart(workflow: SecurityWorkflow): Promise<void> {
  if (workflow.gitHead) return;
  const committed = await execFileAsync('git', ['log', '-1', '--format=%ct', 'HEAD'], { cwd: workflow.root })
    .then(({ stdout }) => Number(stdout.trim()) * 1000, () => undefined);
  // Git keeps whole seconds, so a commit in the same second counts as later.
  if (committed === undefined || committed < Math.floor(Date.parse(workflow.createdAt) / 1000) * 1000) return;
  throw new UsageError(
    `Workflow ${workflow.id} does not record the commit it started from, and there are commits since, so what the repair changed cannot be determined. `
    + 'Start a new workflow on the code before the repair, or judge the branch with `dvalin verify-pr`.',
  );
}

/**
 * The commands the checks of this run resolve to, without running any of them.
 *
 * Only used to notice that the change rewrote one of them; a command that
 * cannot be resolved here is simply not watched, which is the same silence
 * `detectEvasion` keeps when it is given no checks at all.
 */
async function resolveCheckCommands(
  root: string,
  kinds: readonly CheckKind[] | undefined,
  commands: readonly string[] | undefined,
): Promise<string[]> {
  if (commands?.length) return [...commands];
  const out: string[] = [];
  for (const kind of kinds ?? DEFAULT_KINDS) {
    const picked = await pickProjectCheck(root, kind, []);
    if (picked) out.push([picked.command, ...picked.args].join(' '));
  }
  return out;
}
