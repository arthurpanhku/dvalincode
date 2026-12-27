import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { AuditSink } from '../audit/log.js';
import { canonicalJSON, sha256 } from '../audit/hash.js';
import { UsageError } from '../core/exitCodes.js';
import { loadPolicy, PolicyLoadError, type LoadedPolicy } from '../core/policy.js';
import { assertSafeRef } from '../remediation/diffScope.js';
import { runDvalinScanSuite, type DvalinScannerId, type DvalinScanSuiteResult } from '../remediation/scannerSuite.js';
import { failedOutputs, runProjectVerification } from '../remediation/verify.js';
import type { FailedCheckOutput } from './checkOutput.js';
import { loadSecurityConfig, type DvalinSecurityConfig } from './config.js';
import {
  classifyTarget,
  deriveCoverage,
  scannerIdForSource,
  securityProjectId,
  snapshotFinding,
  type SecurityCoverage,
  type SecurityFindingSnapshot,
  type SecurityThreshold,
} from './contracts.js';
import {
  FIX_EXECUTORS,
  buildFixRecord,
  fixRecordVerdict,
  verifyFixRecord,
  type FixExecutor,
  type VerifiedFixRecord,
  replayAnswers,
  type FixRecordPoc,
  type FixRecordReplay,
} from './fixRecord.js';
import { VERDICT_LABEL, verdictOf, type Verdict } from './verdict.js';
import type { FixRecordSignatureCheck, TrustedKey } from './fixRecordSignature.js';
import {
  recordExecutor,
  selectDeclaredTargets,
  splitClaim,
  type DeclaredExecutor,
} from './refereeClaim.js';
import type { SecurityCheckEvidence } from './workflow.js';
import { replayBaseChecks } from './baseReplay.js';
import { describeProof, loadProofOfConcept, runProofsOfConcept } from './poc.js';
import { findPriorFailures } from './priorFailures.js';
import { reproduceFromChange, type ChangeReproduction } from './changeReproduction.js';
import { rerunReproduction, type CiReproduction } from './reproduceInCi.js';
import { resolveReproRunner } from '../remediation/reproduce.js';
import { describeEvasion, detectEvasion, isTestPath, toRecordEvasion, type EvasionSignal } from '../remediation/evasion.js';
import {
  describeSuppressionChange,
  detectSuppressionChanges,
  neutralizeSuppressions,
  type SuppressionChange,
} from './suppressionGuard.js';

const execFileAsync = promisify(execFile);

/** Scanner credentials the scans use and the checks must not see. */
export const SCANNER_CREDENTIAL_ENV = ['SNYK_TOKEN', 'SNYK_OAUTH_TOKEN'];

/**
 * Re-execute a fix record's verification, instead of re-deriving it.
 *
 * Offline re-derivation (`verify-fix`) proves a record is self-consistent. A
 * record is self-consistent by construction, so that is all a forger needs to
 * produce: nothing in it is beyond their reach, the exit codes included. The
 * only way to stop taking the issuer's word for what happened is to make it
 * happen again somewhere the issuer does not control.
 *
 * That is this function. On a runner holding the pull request's checkout, it:
 *
 * - scans the **base** commit, so the targets the record claims to have fixed
 *   must actually have existed — a record cannot claim credit for removing a
 *   finding nobody had;
 * - scans the **head**, so "gone" is observed here, not reported;
 * - runs the project's checks itself, with the checks, gate and scanners taken
 *   from the **base** commit's policy — the change under review does not get to
 *   choose the rules it is judged by (FV-4);
 * - issues a fresh record from those observations alone.
 *
 * The claimed record contributes exactly two things: which targets to look for,
 * and who the executor was. Its exit codes, coverage, verdict and gate are
 * compared against, never used.
 */
export const REVERIFICATION_KIND = 'dvalin-fix-reverification';

export type ReverificationReport = {
  kind: typeof REVERIFICATION_KIND;
  schemaVersion: 1;
  /** The fresh record verified, every claimed target was reproduced on base, and the claim re-derived. */
  ok: boolean;
  /**
   * Whether a repair could be judged at all — i.e. whether anything was claimed
   * to look for.
   *
   * `ok` answers "did anything go wrong here", and for a change that claimed no
   * repair the answer is legitimately no: it introduced nothing and the checks
   * passed. Reporting that as CONFIRMED would read as "the fix is good" to
   * everyone who sees only the headline, which is the one thing this format
   * must never let a reader believe by accident. When this is false, the run
   * says what it did not determine and no more.
   */
  determined: boolean;
  /**
   * The verdict, in the vocabulary every surface shares — the field to read.
   *
   * `ok` and `determined` are kept for the callers that already read them, but
   * they are two halves of one answer and were combined differently on every
   * surface that tried. This is the combination, made once: a claim that was
   * false or a repair that demonstrably did not hold is `failed`, a run with
   * nothing checkable to weigh is `not-determined`, and `verified` requires
   * both that something was claimed and that it held up here.
   */
  verdict: Verdict;
  reasons: string[];
  /** Differences between what the claim said and what was observed here. Informational. */
  notes: string[];
  /**
   * What was claimed, and in which of the two forms.
   *
   * `record` is a Verified Fix Record someone issued: it can be re-derived and
   * its signatures checked, and this run reports whether it held up. `declared`
   * is a change that named identifiers and attached no evidence at all — a
   * Dependabot body, a Copilot Autofix rule — so there is nothing to re-derive
   * and nothing signed. Both are claims; neither decides anything.
   */
  claimed:
    | {
        kind: 'record';
        recordHash: string;
        rederived: boolean;
        reasons: string[];
        verified: boolean;
        signatures: FixRecordSignatureCheck[];
      }
    | {
        kind: 'declared';
        /** Every identifier read from the change's own text, in the order found. */
        declaredIds: string[];
        /** Those that named a finding the base commit had. */
        matched: string[];
        /** Those that named nothing on base — reported, never credited. */
        unmatched: string[];
        /** Who the change says wrote it, as declared rather than as the record's enum can spell it. */
        executor: DeclaredExecutor;
        /** Where the identifiers were read from, e.g. `pull-request-body`. */
        origin: string;
        /** sha256 of that text, so the selection can be tied to what was read. */
        sourceHash: string;
      };
  base: { ref: string; commit: string; scanId: string; coverage: SecurityCoverage; policy: 'base' | 'default' };
  head: { commit: string | null; scanId: string; coverage: SecurityCoverage };
  /**
   * Suppressions this change added. The head was scanned with them undone, so
   * a finding the change silenced rather than fixed still counts against it.
   */
  suppressions: SuppressionChange[];
  /**
   * The claimed record's reproduction, re-executed here: the change's code
   * reverted to base must make the tests fail, and restored must make them
   * pass. Absent when the claim carried no reproduction.
   */
  reproduction?: CiReproduction;
  targets: {
    claimed: number;
    reproduced: number;
    /** Claimed targets the base scan did not report, with the engine that should have. */
    unreproduced: SecurityFindingSnapshot[];
  };
  /** The record issued by this run, from this run's observations. */
  record: VerifiedFixRecord;
};

type ScanFn = (
  cwd: string,
  options: NonNullable<Parameters<typeof runDvalinScanSuite>[1]>,
) => ReturnType<typeof runDvalinScanSuite>;

/**
 * A change that declares what it fixes and attaches no evidence.
 *
 * The text is read for identifiers and nothing else: it is never executed, and
 * the ids only select from findings the base commit already had. See
 * refereeClaim.ts for why selection may not be inferred from the diff.
 */
export type DeclaredClaim = {
  /** Identifiers read from the change's own text, already parsed. */
  declaredIds: string[];
  /** Who the change says wrote it. */
  executor: DeclaredExecutor;
  /** Where the text came from, for the report, e.g. `pull-request-body`. */
  origin: string;
  /** The text the ids were read from. Hashed into the report; not stored. */
  sourceText: string;
};

export type ReverifyInput = {
  /**
   * The claimed record, parsed but not trusted. Exactly one of `claim` and
   * `declared` must be given: a run judges one claim, and which form it took
   * changes what can be said about it.
   */
  claim?: unknown;
  /** A declared claim, for a change that issued no record. */
  declared?: DeclaredClaim;
  /** The workspace holding the change under review. */
  root: string;
  /** The git revision the change is measured against. */
  base: string;
  /** Replaces the base policy's scanners. The engines that produced the claimed targets are always added. */
  scanners?: DvalinScannerId[];
  /** Replaces the base policy's gate threshold. */
  threshold?: SecurityThreshold;
  /**
   * Proof of concept files, from whoever runs the verifier. A file the change
   * supplies is refused. See poc.ts.
   */
  poc?: string[];
  timeoutMs?: number;
  /** Checked on the claim and reported; re-execution does not depend on them. */
  trustedKeys?: TrustedKey[];
  /**
   * Environment variables removed while the checks run, restored afterwards.
   * The scans need scanner credentials; the checks are the reviewed change's
   * own code and must not inherit them. Defaults to SCANNER_CREDENTIAL_ENV.
   */
  withholdFromChecks?: string[];
  /**
   * Told what each failing check printed. Not part of the report on purpose:
   * the report is published, and this may not be (FV-15).
   */
  onFailedCheck?: (failed: FailedCheckOutput) => void;
  /** Dependency seams for deterministic tests. */
  runScan?: ScanFn;
  runChecks?: (input: { cwd: string; kinds: DvalinSecurityConfig['checks']; audit: AuditSink; timeoutMs?: number }) => Promise<SecurityCheckEvidence[]>;
  runRepro?: (cwd: string, command: string) => Promise<{ exitCode: number | null; tail: string }>;
};

export async function reverifyFixRecord(input: ReverifyInput): Promise<ReverificationReport> {
  if ((input.claim === undefined) === (input.declared === undefined)) {
    throw new UsageError('Give exactly one claim: a fix record, or identifiers the change declares.');
  }
  // A declared claim has no record to re-derive. Keeping both paths through one
  // function is the point: the declared form must not get a cheaper or kinder
  // verification than a record does, and sharing the body is what guarantees it.
  const claimCheck = input.claim === undefined
    ? undefined
    : verifyFixRecord(input.claim, { trustedKeys: input.trustedKeys });
  if (claimCheck && !claimCheck.record) throw new UsageError('Not a Dvalin fix record, or written by an unsupported schema version.');
  const claim = claimCheck?.record;
  const declared = input.declared;
  assertSafeRef(input.base);

  const root = await realpath(path.resolve(input.root));
  const repoRoot = await realpath((await git(root, ['rev-parse', '--show-toplevel'])).trim());
  const subpath = path.relative(repoRoot, root);
  const baseCommit = (await git(root, ['rev-parse', '--verify', '--quiet', `${input.base}^{commit}`]).catch(() => '')).trim();
  if (!baseCommit) throw new UsageError(`Cannot resolve base revision '${input.base}'. Fetch it first (actions/checkout with fetch-depth: 0).`);
  const proofs = await Promise.all((input.poc ?? []).map(file => loadProofOfConcept(file, root, baseCommit)));
  const headCommit = (await git(root, ['rev-parse', 'HEAD']).catch(() => '')).trim() || null;

  const scan = input.runScan ?? runDvalinScanSuite;
  const reasons: string[] = [];
  const notes: string[] = [];
  // Why `ok` is false, split the way the three-state verdict needs it. `ok`
  // answers "did anything go wrong"; it cannot tell a claim that was false
  // from a claim nothing here could weigh, and those are opposite answers to
  // the only question a reviewer asks. Flags rather than prose, as elsewhere.
  let claimFailed = false;
  let claimUndetermined = false;

  // Before the base is checked out, so an unusable policy costs no work. Read
  // only to refuse it and to notice an edit: nothing below runs under it.
  const headOrgPolicy = loadPolicy(root);

  // The base tree is a detached worktree, removed whatever happens. Scanning
  // it in place is what lets "this target existed" be observed rather than
  // taken from the claim.
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'dvalin-reverify-'));
  const baseTree = path.join(scratch, 'base');
  let baseResult: DvalinScanSuiteResult;
  let baseConfig: DvalinSecurityConfig;
  let basePolicy: 'base' | 'default';
  let orgPolicy: LoadedPolicy;
  let scanners: DvalinScannerId[];
  try {
    await git(repoRoot, ['worktree', 'add', '--detach', '--quiet', baseTree, baseCommit]);
    const baseRoot = path.join(baseTree, subpath);

    // The rules come from base. A pull request that relaxes its own gate, or
    // deletes its own checks, is reviewed under the rules it is trying to change.
    const loaded = await loadSecurityConfig(baseRoot).catch((error: unknown) => {
      throw new UsageError(`The base commit's security policy does not parse: ${error instanceof Error ? error.message : String(error)}`);
    });
    baseConfig = loaded.config;
    basePolicy = loaded.path ? 'base' : 'default';

    // The same goes for the org policy: which commands may run, and whether they
    // reach the network. Read from the change, it would bind only the changes
    // that leave it alone. Machine and runtime layers are in both.
    orgPolicy = loadBaseOrgPolicy(baseRoot, path.join(subpath, 'dvalin.policy.json'), baseCommit);

    const headConfig = await loadSecurityConfig(root).then(value => value.config).catch(() => undefined);
    if (headConfig && canonicalJSON(headConfig) !== canonicalJSON(baseConfig)) {
      notes.push('this change edits dvalin.security.json; it was verified under the base commit\'s policy, not its own');
    }
    if (repoPolicyHash(headOrgPolicy) !== repoPolicyHash(orgPolicy)) {
      notes.push('this change edits dvalin.policy.json; the scans and checks ran under the base commit\'s org policy, not its own');
    }

    // FV-5: at least the engines that produced the targets. A declared claim
    // names ids, not engines, so there is nothing to add here — its targets are
    // chosen from this scan's own output, which means the base policy's engines
    // decide what can be claimed at all. That is reported as `unmatched` when an
    // id names a finding only a non-configured engine would have found.
    const targetEngines = (claim?.before.targets ?? [])
      .map(target => target.scanner ?? scannerIdForSource(target.source))
      .filter((id): id is DvalinScannerId => Boolean(id));
    scanners = [...new Set([...(input.scanners?.length ? input.scanners : baseConfig.scanners), ...targetEngines])];

    baseResult = await scan(baseRoot, { scanners, timeoutMs: input.timeoutMs, policy: orgPolicy.policy });
  } finally {
    await git(repoRoot, ['worktree', 'remove', '--force', baseTree]).catch(() => undefined);
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }

  // The change does not get to tell the scanner what to overlook. Its own
  // ignore entries and inline markers are undone before the head is scanned.
  const suppressions = await detectSuppressionChanges(root, baseCommit);
  let headResult: DvalinScanSuiteResult;
  if (suppressions.length) {
    const neutral = await neutralizeSuppressions(root, baseCommit, suppressions);
    try {
      headResult = await scan(neutral.root, { scanners, timeoutMs: input.timeoutMs, policy: orgPolicy.policy });
    } finally {
      await neutral.cleanup();
    }
    notes.push(`this change adds ${suppressions.length} suppression(s); the head was judged with them undone: ${suppressions.slice(0, 5).map(describeSuppressionChange).join('; ')}${suppressions.length > 5 ? '; …' : ''}`);
  } else {
    headResult = await scan(root, { scanners, timeoutMs: input.timeoutMs, policy: orgPolicy.policy });
  }

  const baseFindings = baseResult.findings.map(snapshotFinding);
  const headFindings = headResult.findings.map(snapshotFinding);
  const baseCompleted = completedEngines(baseResult);
  const headCompleted = completedEngines(headResult);

  // Which claimed targets existed. A target the base scan did not report is
  // not a repair this change can be credited with; whether that is because the
  // claim invented it or because the engine did not run here, the honest
  // answer is the same — it was not confirmed.
  const baseByTarget = new Map<string, SecurityFindingSnapshot>();
  for (const finding of baseFindings) if (!baseByTarget.has(finding.targetFingerprint)) baseByTarget.set(finding.targetFingerprint, finding);
  const reproduced: SecurityFindingSnapshot[] = [];
  const unreproduced: SecurityFindingSnapshot[] = [];
  // A declared claim's targets are selected from this base scan, so every one
  // of them existed by construction; what can fail is the other half — an id
  // that named nothing. A record's targets are asserted, so each has to be
  // found again here.
  const selection = declared ? selectDeclaredTargets(baseFindings, declared.declaredIds) : undefined;
  const claimedTargetKeys = selection
    ? selection.targets.map(target => target.targetFingerprint)
    : [...new Set(claim!.before.targets.map(target => target.targetFingerprint))];
  if (selection) {
    reproduced.push(...selection.targets);
    for (const id of selection.unmatched) {
      claimFailed = true;
      reasons.push(`declared ${id} names no finding on base ${baseCommit.slice(0, 12)}: it cannot be credited as repaired, whether the id is wrong, the advisory was never in this project, or no configured engine reports it${alsoIn(selection.elsewhere.find(entry => entry.claim === id)?.paths)}`);
    }
  } else {
    for (const key of claimedTargetKeys) {
      const found = baseByTarget.get(key);
      if (found) reproduced.push(found);
      else unreproduced.push(claim!.before.targets.find(target => target.targetFingerprint === key)!);
    }
  }
  for (const target of unreproduced) {
    const engine = target.scanner ?? scannerIdForSource(target.source);
    // An engine that did not run leaves the claim unweighed; a base that
    // demonstrably never had the finding makes the claim false. Same shape of
    // reason, opposite verdicts.
    if (engine && !baseCompleted.has(engine)) {
      claimUndetermined = true;
      reasons.push(`claimed target ${target.ruleId} in ${target.path} could not be confirmed on base: ${engine} did not complete on this runner`);
    } else {
      claimFailed = true;
      reasons.push(`claimed target ${target.ruleId} in ${target.path} does not exist on base ${baseCommit.slice(0, 12)}; the record claims a repair of a finding the base did not have`);
    }
  }

  // FV-22: a target whose engine did not run on head was not looked for, so
  // its absence there is not evidence it was fixed.
  for (const target of reproduced) {
    const engine = target.scanner ?? scannerIdForSource(target.source);
    if (!engine || !headCompleted.has(engine)) {
      claimUndetermined = true;
      reasons.push(`target ${target.ruleId} in ${target.path} is unknown on head: ${engine ?? 'its engine'} did not complete, so its absence is not evidence of a fix`);
    }
  }

  const reproducedKeys = new Set(reproduced.map(target => target.targetFingerprint));
  const threshold = input.threshold
    ?? (basePolicy === 'base' && baseConfig.gate.severity !== 'none' ? baseConfig.gate.severity : 'high');
  if (!input.threshold && threshold !== baseConfig.gate.severity) {
    notes.push(`the base policy sets no blocking gate; regressions were judged at ${threshold}, since a fix verified with nothing able to block it would verify anything`);
  }

  const audit = new AuditSink(`reverify-${randomUUID().slice(0, 8)}`);
  audit.append({
    type: 'run_start',
    task: claim
      ? `security reverify ${claim.recordHash.slice(0, 12)} against ${baseCommit.slice(0, 12)}`
      : `security referee ${declared!.executor} claim of [${declared!.declaredIds.join(' ') || 'nothing'}] against ${baseCommit.slice(0, 12)}`,
    mode: 'security-verify',
    provider: 'none',
    model: 'none',
    cwd: root,
    gitHead: headCommit,
    policyHash: orgPolicy.hash,
  });
  let checks: SecurityCheckEvidence[];
  const failed: FailedCheckOutput[] = [];
  let reproduction: CiReproduction | undefined;
  let fromChange: ChangeReproduction | undefined;
  let replay: FixRecordReplay | null = null;
  let poc: FixRecordPoc[] | undefined;
  let evasionSignals: EvasionSignal[] = [];
  let status: 'done' | 'error' = 'done';
  const withheld = withholdEnv(input.withholdFromChecks ?? SCANNER_CREDENTIAL_ENV);
  try {
    if (input.runChecks) {
      checks = await input.runChecks({ cwd: root, kinds: baseConfig.checks, audit, timeoutMs: input.timeoutMs });
    } else {
      const run = await runProjectVerification({ cwd: root, kinds: baseConfig.checks, timeoutMs: input.timeoutMs, audit, policy: orgPolicy.policy });
      checks = run.evidence;
      failed.push(...failedOutputs(run));
      // A target that is still there settles the verdict, whatever the checks did before.
      if (!headFindings.some(finding => reproducedKeys.has(finding.targetFingerprint))) {
        const prior = await findPriorFailures({ root, baseCommit, run, timeoutMs: input.timeoutMs, audit, policy: orgPolicy.policy });
        checks = prior.checks;
        notes.push(...prior.notes);
      }
    }
    if (claim?.reproduction) {
      // The runner comes from the base policy, or inference; the record only
      // names the tests.
      const runner = await resolveReproRunner(root, { configured: baseConfig.reproduce });
      let last = '';
      reproduction = await rerunReproduction({
        root,
        baseCommit,
        claimed: claim.reproduction,
        runner,
        run: async command => {
          if (input.runRepro) return input.runRepro(root, command);
          const run = await runProjectVerification({ cwd: root, commands: [command], timeoutMs: input.timeoutMs, audit, policy: orgPolicy.policy });
          last = run.outputTails[0] ?? '';
          return { exitCode: run.evidence[0]?.exitCode ?? null, tail: last };
        },
      });
      if (reproduction.command && reproduction.after) {
        if (reproduction.after.exitCode !== 0) {
          failed.push({ command: reproduction.command, exitCode: reproduction.after.exitCode, output: last });
        }
        checks = [...checks, {
          kind: 'reproduce',
          command: reproduction.command,
          exitCode: reproduction.after.exitCode,
          passed: reproduction.after.exitCode === 0,
        }];
      }
    } else if (reproduced.some(target => classifyTarget(target) === 'code')) {
      // Nothing was claimed to have reproduced the finding, so look at the
      // tests the change brought with it.
      fromChange = await reproduceFromChange({ root, baseCommit, timeoutMs: input.timeoutMs, audit, policy: orgPolicy.policy, run: input.runRepro });
      if (fromChange.check) checks = [...checks, fromChange.check];
      if (fromChange.failed) failed.push(fromChange.failed);
    }

    // What the diff shows of hiding a finding rather than fixing it. The claimed
    // reproduction's tests are exempt only if they are tests: exercising the
    // vulnerable call is what they are for.
    const reproTests = Array.isArray(claim?.reproduction?.tests)
      ? claim!.reproduction!.tests.map(test => test?.path).filter((file): file is string => typeof file === 'string' && isTestPath(file))
      : [];
    evasionSignals = await detectEvasion(root, baseCommit, reproduced, {
      exempt: reproTests,
      // The commands came from the base commit's policy; what they run did not.
      checks: checks.map(check => check.command),
    });

    // Only for a repair that holds up so far: it can turn that around, and
    // cannot rescue one with a target left or a check that fails.
    if (checks.length && checks.every(check => check.passed)
      && !headFindings.some(finding => reproducedKeys.has(finding.targetFingerprint))) {
      const runChecks = input.runChecks;
      const replayed = await replayBaseChecks({
        root,
        baseCommit,
        targets: reproduced.map(target => target.path),
        evasion: evasionSignals.map(toRecordEvasion),
        kinds: baseConfig.checks,
        timeoutMs: input.timeoutMs,
        audit,
        policy: orgPolicy.policy,
        ...(runChecks ? { runChecks: async cwd => ({ evidence: await runChecks({ cwd, kinds: baseConfig.checks, audit, timeoutMs: input.timeoutMs }), outputTails: [] }) } : {}),
      });
      replay = replayed.replay;
      notes.push(...replayed.notes);
      failed.push(...replayed.failed);
    }

    if (proofs.length) {
      poc = await runProofsOfConcept({ root, baseCommit, proofs, timeoutMs: input.timeoutMs, audit, policy: orgPolicy.policy });
      notes.push(...poc.map(describeProof));
    }
  } catch (error) {
    status = 'error';
    throw error;
  } finally {
    withheld.restore();
    audit.append({ type: 'run_end', status, iterations: 1, warnings: audit.getWarnings() });
  }
  for (const each of failed) input.onFailedCheck?.(each);

  for (const signal of evasionSignals) {
    notes.push(replayAnswers(toRecordEvasion(signal), replay)
      ? `for a person to accept, since the original still passes on this code: ${describeEvasion(signal)}`
      : `not a fix: ${describeEvasion(signal)}`);
  }

  // Base is a clean checkout and head is the working tree, which may hold build
  // output. Nothing git ignores is part of the change, so what it holds is not
  // new. Only regressions: a target still found on head remains, wherever it is.
  const appeared = introducedSince(baseFindings, headFindings);
  const ignored = await ignoredFiles(root, appeared.map(finding => finding.path));
  if (ignored.size) {
    notes.push(`findings in ${listPaths([...ignored].sort())} were not counted as new: git ignores the file(s), so they are not part of this change`);
  }

  const changes = await changedFiles(root, baseCommit);
  const record = buildFixRecord({
    projectId: securityProjectId(root),
    executor: claim
      ? ((FIX_EXECUTORS as readonly string[]).includes(claim.executor) ? claim.executor as FixExecutor : 'unknown')
      : recordExecutor(declared!.executor),
    before: {
      scanId: baseResult.id,
      completedAt: baseResult.completedAt,
      coverage: deriveCoverage(baseResult),
      targets: reproduced,
    },
    after: {
      scanId: headResult.id,
      completedAt: headResult.completedAt,
      coverage: deriveCoverage(headResult),
      remainingTargets: headFindings.filter(finding => reproducedKeys.has(finding.targetFingerprint)),
    },
    regression: {
      gate: { threshold, mode: baseConfig.gate.mode },
      introduced: appeared.filter(finding => !ignored.has(finding.path)),
    },
    evasion: evasionSignals.map(toRecordEvasion),
    replay,
    ...(poc ? { poc } : {}),
    ...(changes ? { changes } : {}),
    checks,
    ...(reproduction?.command && reproduction.before && reproduction.tests && reproduction.status !== 'not-attempted'
      ? {
          reproduction: {
            status: reproduction.status === 'confirmed' ? 'reproduced' as const : 'failed-before-fix' as const,
            command: reproduction.command,
            tests: reproduction.tests,
            before: reproduction.before,
            ...(reproduction.after ? { after: reproduction.after } : {}),
          },
        }
      : fromChange?.reproduction ? { reproduction: fromChange.reproduction } : {}),
    audit: { runId: audit.runId, headHash: audit.head() },
    policyHash: orgPolicy.hash,
  });

  if (!record.verdict.verified) {
    reasons.push(`re-executed verification did not pass (${record.outcome ?? 'not verified'})`);
  }
  if (claimCheck && !claimCheck.ok) {
    // A record that does not re-derive is a false claim about itself.
    claimFailed = true;
    reasons.push(...claimCheck.reasons.map(reason => `claimed record: ${reason}`));
  }
  if (reproduction && claim?.reproduction?.status === 'reproduced' && reproduction.status !== 'confirmed') {
    claimFailed = true;
    reasons.push(`the claimed reproduction was not confirmed here: ${reproduction.detail.join('; ')}`);
  } else if (reproduction?.status === 'confirmed') {
    notes.push(`reproduction confirmed here: ${reproduction.command} failed with the fix reverted and passed with it in place`);
  }
  if (fromChange) {
    notes.push(fromChange.status === 'confirmed'
      ? `reproduction observed here: ${fromChange.detail}`
      : `no reproduction: ${fromChange.detail}. A code finding is VERIFIED only when the change carries a test that fails without the fix and passes with it`);
  }
  if (claim) {
    if (claim.verdict.verified !== record.verdict.verified) {
      notes.push(`the claimed record said ${VERDICT_LABEL[fixRecordVerdict(claim)]}; re-execution says ${VERDICT_LABEL[fixRecordVerdict(record)]}`);
    }
    const claimedCommands = claim.checks.map(check => check.command).sort();
    const observedCommands = checks.map(check => check.command).sort();
    if (canonicalJSON(claimedCommands) !== canonicalJSON(observedCommands)) {
      notes.push(`the claimed record ran [${claimedCommands.join(', ') || 'nothing'}]; the base policy's checks here ran [${observedCommands.join(', ') || 'nothing'}]`);
    }
  } else {
    notes.push(`nothing was re-derived: a declared claim carries no record, no exit codes and no signature — only the ${declared!.declaredIds.length} identifier(s) read from ${declared!.origin}`);
  }
  for (const { claim: scoped, paths } of selection?.elsewhere ?? []) {
    if (selection!.unmatched.includes(scoped)) continue;
    const { id, path: file } = splitClaim(scoped);
    notes.push(`only ${file} was claimed: base also reports ${id} in ${listPaths(paths)}, which this verdict does not cover`);
  }
  // Repaired one, claimed them all. Say how to claim the one.
  const claimedFiles = new Set(selection?.targets.map(target => target.path));
  if (selection && claimedFiles.size > 1 && record.after.remainingTargets.length && record.after.remainingTargets.length < selection.targets.length) {
    notes.push(`the claim covers findings in ${claimedFiles.size} files, and some remain in ${listPaths([...new Set(record.after.remainingTargets.map(target => target.path))].sort())}; a change that repairs only some of them can name the file: rule:<id>@<path>`);
  }
  // The honest reading of "nothing to look for". A change that declared no
  // repair has not been shown to repair anything, and saying so is the whole
  // difference between this and a green tick.
  //
  // Only when nothing was declared at all. Identifiers that were declared and
  // matched nothing are a different statement, already in `reasons` — saying
  // "declares no finding it repairs" there contradicts the two ids printed
  // directly above it, which is what the first real run of this produced.
  if (!claimedTargetKeys.length && (!declared || declared.declaredIds.length === 0)) {
    notes.push(claim
      ? 'the claimed record names no targets; this run verifies only what it observed about regressions and the checks'
      : 'this change declares no finding it repairs, so whether it repairs anything is NOT DETERMINED; this run says only what it observed about regressions and the checks');
  }

  const determined = claimedTargetKeys.length > 0;
  // The one word every surface renders, folded from the flags above rather
  // than from `ok` and `determined` separately. Leaving a reader to combine
  // two booleans is how `referee-confirmed: true` beside
  // `referee-determined: false` came to mean "verified" on a dashboard.
  const verdict: Verdict = verdictOf({
    verified: reasons.length === 0 && determined && fixRecordVerdict(record) === 'verified',
    failed: claimFailed || fixRecordVerdict(record) === 'failed',
    undetermined: !determined || claimUndetermined || fixRecordVerdict(record) === 'not-determined',
  });

  return {
    kind: REVERIFICATION_KIND,
    schemaVersion: 1,
    ok: reasons.length === 0,
    determined,
    verdict,
    reasons,
    notes,
    claimed: claim
      ? {
          kind: 'record' as const,
          recordHash: claim.recordHash,
          rederived: claimCheck!.ok,
          reasons: claimCheck!.reasons,
          verified: claim.verdict.verified,
          signatures: claimCheck!.signatures ?? [],
        }
      : {
          kind: 'declared' as const,
          declaredIds: declared!.declaredIds,
          matched: selection!.matched,
          unmatched: selection!.unmatched,
          executor: declared!.executor,
          origin: declared!.origin,
          sourceHash: sha256(declared!.sourceText),
        },
    base: { ref: input.base, commit: baseCommit, scanId: baseResult.id, coverage: deriveCoverage(baseResult), policy: basePolicy },
    head: { commit: headCommit, scanId: headResult.id, coverage: deriveCoverage(headResult) },
    suppressions,
    ...(reproduction ? { reproduction } : {}),
    targets: { claimed: claimedTargetKeys.length, reproduced: reproduced.length, unreproduced },
    record,
  };
}

/**
 * Which of `paths` git ignores and does not track. A file committed in spite of
 * an ignore rule is tracked, so a change cannot use one to hide what it adds.
 * If git cannot say, none are, and every finding counts.
 */
async function ignoredFiles(root: string, paths: string[]): Promise<Set<string>> {
  const unique = [...new Set(paths)];
  const ignored = new Set<string>();
  for (let start = 0; start < unique.length; start += 200) {
    const batch = unique.slice(start, start + 200);
    const listed = await git(root, [
      '--literal-pathspecs', 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', ...batch,
    ]).catch(() => '');
    for (const file of listed.split('\0')) if (batch.includes(file)) ignored.add(file);
  }
  return ignored;
}

/**
 * Head findings the base did not have.
 *
 * Exact fingerprints include the line number, so comparing them across two
 * commits reports every pre-existing finding below an inserted line as new.
 * Grouping by target (engine, rule, file) and counting fixes that: a group is
 * only charged with what it grew by, and the charged instances are the ones
 * whose exact fingerprint base did not have. A finding that merely moved is
 * not introduced; a second instance of the same rule in the same file is.
 */
export function introducedSince(base: SecurityFindingSnapshot[], head: SecurityFindingSnapshot[]): SecurityFindingSnapshot[] {
  const baseFingerprints = new Set(base.map(finding => finding.fingerprint));
  const baseCounts = new Map<string, number>();
  for (const finding of base) baseCounts.set(finding.targetFingerprint, (baseCounts.get(finding.targetFingerprint) ?? 0) + 1);
  const groups = new Map<string, SecurityFindingSnapshot[]>();
  for (const finding of head) groups.set(finding.targetFingerprint, [...(groups.get(finding.targetFingerprint) ?? []), finding]);

  const introduced: SecurityFindingSnapshot[] = [];
  for (const [key, group] of groups) {
    const excess = group.length - (baseCounts.get(key) ?? 0);
    if (excess <= 0) continue;
    const unseen = group.filter(finding => !baseFingerprints.has(finding.fingerprint));
    // If fewer instances are unseen than the group grew by, the rest are exact
    // duplicates of base instances; charge them too rather than under-report.
    const seen = group.filter(finding => baseFingerprints.has(finding.fingerprint));
    introduced.push(...[...unseen, ...seen].slice(0, excess));
  }
  return introduced;
}

function withholdEnv(names: string[]): { restore: () => void } {
  const saved = new Map<string, string>();
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) saved.set(name, value);
    delete process.env[name];
  }
  return { restore: () => { for (const [name, value] of saved) process.env[name] = value; } };
}

function completedEngines(result: DvalinScanSuiteResult): Set<DvalinScannerId> {
  return new Set(result.scanners.filter(run => run.status === 'completed').map(run => run.id));
}

/** The base tree is a temporary directory, so name the committed file rather than a path that is about to go. */
function loadBaseOrgPolicy(baseRoot: string, file: string, baseCommit: string): LoadedPolicy {
  try {
    return loadPolicy(baseRoot);
  } catch (error) {
    if (!(error instanceof PolicyLoadError)) throw error;
    throw new PolicyLoadError(error.sources.map(source => source.layer === 'repo'
      ? { ...source, path: `${file} at the base revision ${baseCommit.slice(0, 12)}` }
      : source));
  }
}

/** Null when the tree has no `dvalin.policy.json`, so deleting or adding one counts as an edit. */
function repoPolicyHash(loaded: LoadedPolicy): string | null {
  return loaded.sources.find(source => source.layer === 'repo')?.hash ?? null;
}

async function changedFiles(root: string, baseCommit: string): Promise<{ files: string[]; diffHash: string } | undefined> {
  try {
    const files = (await git(root, ['diff', '--name-only', '--no-color', baseCommit, '--', '.'])).split('\n').map(line => line.trim()).filter(Boolean);
    const diff = await git(root, ['diff', '--no-color', '--no-ext-diff', baseCommit, '--', '.']);
    return { files, diffHash: sha256(diff) };
  } catch {
    return undefined;
  }
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

function listPaths(paths: string[]): string {
  const shown = paths.slice(0, 5).join(', ');
  return paths.length > 5 ? `${shown} and ${paths.length - 5} more` : shown;
}

function alsoIn(paths: string[] | undefined): string {
  return paths?.length ? `; base does report it in ${listPaths(paths)}` : '';
}
