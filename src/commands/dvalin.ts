import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Command } from 'commander';
import { EXIT, UsageError } from '../core/exitCodes.js';
import { loadPolicy } from '../core/policy.js';
import { upsertRemediationCases, updateRemediationCase } from '../remediation/cases.js';
import { resolveDiffScope } from '../remediation/diffScope.js';
import { runProjectVerification } from '../remediation/verify.js';
import { sha256 } from '../audit/hash.js';
import { reproduceFromChange } from '../security/changeReproduction.js';
import { classifyTarget, deriveCoverage, findingTargetFingerprint, securityProjectId, snapshotFinding, type SecurityCoverage, type SecurityThreshold } from '../security/contracts.js';
import { renderCoverage } from '../security/render.js';
import { FIX_EXECUTORS, buildFixRecord, fixRecordVerdict, renderFixRecord, type FixExecutor, type FixRecordEvasion, type FixRecordReplay, type FixRecordReproduction } from '../security/fixRecord.js';
import { VERDICT_LABEL, type Verdict } from '../security/verdict.js';
import { guardedScan } from '../security/guardedScan.js';
import type { SecurityCheckEvidence } from '../security/workflow.js';
import { saveFixRecord } from '../security/fixRecordStore.js';
import {
  EXECUTOR_IDS,
  resolveExecutor,
  type ExecutorEvent,
  type ExecutorId,
  type RemediationExecutor,
} from '../remediation/executor.js';
import { createRemediationWorktree } from '../remediation/worktree.js';
import { runFixLoop, type FixLoopObservation, type FixLoopResult, type FixLoopRound } from '../remediation/fixLoop.js';
import { resolveReproRunner } from '../remediation/reproduce.js';
import { replayBaseChecks } from '../security/baseReplay.js';
import { describeEvasion } from '../remediation/evasion.js';
import { loadSecurityConfig } from '../security/config.js';
import { signFixRecord, takeSigningKey } from '../security/fixRecordSignature.js';
import type { KeyObject } from 'node:crypto';
import { describeSuppressionChange } from '../security/suppressionGuard.js';
import {
  DEFAULT_SCANNER_IDS,
  DVALIN_SCANNER_IDS,
  runDvalinScanSuite,
  type DvalinScannerId,
  type DvalinScanSuiteResult,
} from '../remediation/scannerSuite.js';
import { buildDvalinSarif } from '../remediation/sarifExport.js';
import {
  buildAutomatedFixPrompt,
  buildDraftPrPrompt,
  evaluateVerificationGate,
  extractDraftPrUrl,
} from '../remediation/automate.js';

const execFileAsync = promisify(execFile);

const SCANNER_IDS: DvalinScannerId[] = DVALIN_SCANNER_IDS;
const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
type FailSeverity = typeof SEVERITIES[number] | 'none';

type DvalinOptions = {
  scanners: string;
  timeout: string;
  limit: string;
  json?: boolean;
  failOn: string;
  fix?: boolean;
  verify?: boolean;
  draftPr?: boolean;
  inPlace?: boolean;
  maxFixes: string;
  provider?: string;
  sarif?: string;
  diff?: string | boolean;
  staged?: boolean;
  executor: string;
  verifyCommand?: string[];
  record?: string;
  untilClean?: boolean;
  maxRounds: string;
  reproduce: boolean;
  reproCommand?: string;
  reproRounds: string;
  rebaseOnto?: string;
  conflictRounds: string;
  fullRescan?: boolean;
  signKey?: string;
};

export function parseDvalinScannerIds(value: string): DvalinScannerId[] {
  const ids = value.split(',').map(item => item.trim()).filter(Boolean);
  const invalid = ids.filter(id => !SCANNER_IDS.includes(id as DvalinScannerId));
  if (invalid.length) {
    throw new UsageError(`Unknown scanner(s): ${invalid.join(', ')}. Choose from ${SCANNER_IDS.join(', ')}.`);
  }
  if (!ids.length) throw new UsageError('Select at least one Dvalin scanner.');
  return [...new Set(ids)] as DvalinScannerId[];
}

function positiveInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new UsageError(`${label} must be a positive integer.`);
  return parsed;
}

function parseFailSeverity(value: string): FailSeverity {
  if (value === 'none' || SEVERITIES.includes(value as typeof SEVERITIES[number])) return value as FailSeverity;
  throw new UsageError(`--fail-on must be one of none, ${SEVERITIES.join(', ')}.`);
}

function findingSeverity(finding: DvalinScanSuiteResult['findings'][number]): typeof SEVERITIES[number] {
  const score = Number.parseFloat(finding.securitySeverity ?? '');
  if (score >= 9) return 'critical';
  if (finding.severity === 'error' || score >= 7) return 'high';
  if (finding.severity === 'warning' || score >= 4) return 'medium';
  return 'low';
}

export function dvalinFailureThresholdMet(result: DvalinScanSuiteResult, threshold: FailSeverity): boolean {
  if (threshold === 'none') return false;
  const thresholdIndex = SEVERITIES.indexOf(threshold);
  return result.findings.some(finding => SEVERITIES.indexOf(findingSeverity(finding)) <= thresholdIndex);
}

export function renderDvalinResult(
  result: DvalinScanSuiteResult,
  root: string,
  limit = 20,
  coverage: SecurityCoverage = deriveCoverage(result),
): string {
  const lines = [
    result.scope
      ? `Dvalin security scan · ${root} · changed lines vs ${result.scope.ref}`
      : `Dvalin security scan · ${root}`,
    result.scope
      ? `${result.findings.length} findings in ${result.scope.files} changed file(s) · ${result.metrics.rules} rules`
      : `Health ${result.score}/100 (${result.grade}) · ${result.findings.length} findings · ${result.metrics.files} files · ${result.metrics.rules} rules`,
    `Severity critical ${result.metrics.critical} · high ${result.metrics.high} · medium ${result.metrics.medium} · low ${result.metrics.low}`,
    '',
    'Scanners',
    ...result.scanners.map(scanner => {
      const detail = scanner.status === 'missing'
        ? `missing${scanner.installCommand ? ` · install: ${scanner.installCommand}` : ''}`
        : `${scanner.status} · ${scanner.findings} findings · ${scanner.durationMs}ms${scanner.error ? ` · ${scanner.error}` : ''}`;
      return `  ${scanner.name}: ${detail}`;
    }),
  ];

  if (result.findings.length) {
    lines.push('', `Findings (showing ${Math.min(limit, result.findings.length)} of ${result.findings.length})`);
    for (const finding of result.findings.slice(0, limit)) {
      lines.push(`  [${findingSeverity(finding).toUpperCase()}] ${finding.path}${finding.startLine ? `:${finding.startLine}` : ''} · ${finding.ruleId}`);
      lines.push(`    ${finding.message}`);
    }
  } else {
    lines.push('', result.scope
      ? 'No actionable findings on the changed lines. Pre-existing findings elsewhere were not read.'
      : 'No actionable findings. Review scanner coverage before treating this as assurance.');
  }
  lines.push('', renderCoverage(coverage));
  if (result.skippedResults) lines.push(`Note: ${result.skippedResults} result(s) were skipped or truncated.`);
  return lines.join('\n');
}

export function registerDvalinCommand(program: Command, name = 'remediate', alias?: string): void {
  const command = program
    .command(name)
    .description('Scan, hand findings to your agent, and judge each round until the fix holds');
  // One compiled binary ships, and both of its names run this program, so the
  // command has to answer to the same word under either. `dvalin` is kept as an
  // alias because the docs and the `npx dvalincode dvalin …` lines already out
  // there use it.
  if (alias) command.alias(alias);
  command
    .argument('[path]', 'workspace path', '.')
    .option('--scanners <ids>', `comma-separated scanners: ${SCANNER_IDS.join(', ')} (Snyk engines upload to Snyk and run only when named)`, DEFAULT_SCANNER_IDS.join(','))
    .option('--timeout <seconds>', 'timeout for each external scanner', '300')
    .option('--limit <count>', 'maximum findings shown in text output', '20')
    .option('--json', 'print the complete scan result as JSON')
    .option('--sarif <file>', 'also write the scan result as SARIF 2.1.0 (for GitHub code scanning)')
    .option('--fail-on <severity>', 'exit non-zero at or above: critical, high, medium, low, none', 'none')
    .option('--fix', 'validate and remediate findings with the configured agent in an isolated worktree')
    .option('--verify', 'after fixing, run tests and an independent security re-scan gate')
    .option('--draft-pr', 'after verification passes, commit, push, and create a draft GitHub PR')
    .option('--in-place', 'apply fixes in the selected workspace instead of an isolated worktree')
    .option('--max-fixes <count>', 'maximum findings sent to one remediation run', '20')
    .option('--provider <name>', 'override the configured model provider for remediation')
    .option('--diff [ref]', 'only report on changed lines; optionally against a revision (e.g. origin/main...HEAD)')
    .option('--staged', 'only report on changed lines in the git index')
    .option('--executor <name>', `who performs a --fix: ${EXECUTOR_IDS.join(', ')}`, 'codex')
    .option('--verify-command <cmd>', 'command Dvalin runs to verify a fix; repeatable. Detected from the project when omitted', collectVerifyCommand, [])
    .option('--record <file>', 'write the Verified Fix Record as JSON, whether or not the gate passed')
    .option('--until-clean', 'loop: after each fix, re-scan and re-run the checks, and send only what is still wrong back to the executor')
    .option('--max-rounds <count>', 'with --until-clean, the most fix rounds before stopping', '3')
    .option('--no-reproduce', 'with --until-clean, skip reproduce-then-fix for code findings')
    .option('--repro-command <template>', 'how to run only the reproduction tests, with {files} or {dirs} (default: policy `reproduce`, else inferred)')
    .option('--repro-rounds <count>', 'with --until-clean, attempts at a failing reproduction test before handing the finding to a person', '2')
    .option('--rebase-onto <ref>', 'with --until-clean, keep the fix rebased onto this ref (e.g. origin/main) and judge it there; fetched when it names a remote')
    .option('--conflict-rounds <count>', 'with --rebase-onto, attempts at resolving rebase conflicts before handing them to a person', '2')
    .option('--full-rescan', 'with --until-clean, scan the whole project every round (default: between rounds, per-file engines rescan only changed and target files; every stop is confirmed by a full scan)')
    .option('--sign-key <file>', 'sign the fix record with this Ed25519 private key (default: DVALIN_SIGNING_KEY / DVALIN_SIGNING_KEY_FILE)')
    .action(async (inputPath: string, options: DvalinOptions) => {
      const root = path.resolve(process.cwd(), inputPath);
      const scanners = parseDvalinScannerIds(options.scanners);
      const timeoutMs = positiveInteger(options.timeout, '--timeout') * 1000;
      const limit = positiveInteger(options.limit, '--limit');
      const maxFixes = positiveInteger(options.maxFixes, '--max-fixes');
      const failOn = parseFailSeverity(options.failOn);
      const shouldFix = Boolean(options.fix || options.verify || options.draftPr || options.untilClean);
      const shouldVerify = Boolean(options.verify || options.draftPr || options.untilClean);
      const maxRounds = positiveInteger(options.maxRounds, '--max-rounds');
      const reproRounds = positiveInteger(options.reproRounds, '--repro-rounds');
      const conflictRounds = positiveInteger(options.conflictRounds, '--conflict-rounds');
      if (options.rebaseOnto && !options.untilClean) throw new UsageError('--rebase-onto needs --until-clean.');
      if (options.fullRescan && !options.untilClean) throw new UsageError('--full-rescan needs --until-clean.');
      if (options.rebaseOnto && options.inPlace) {
        throw new UsageError('--rebase-onto rewrites the branch it works on, so it needs the isolated worktree; remove --in-place.');
      }
      // Taken before any check runs: checks are the change's own code.
      const signingKey = shouldVerify ? takeSigningKey(options.signKey) : undefined;
      if (options.reproCommand && !/\{(?:files|dirs)\}/.test(options.reproCommand)) {
        throw new UsageError('--repro-command must contain {files} or {dirs}.');
      }
      if (options.json && shouldFix) throw new UsageError('--json cannot be combined with --fix, --verify, or --draft-pr.');
      if (options.draftPr && options.inPlace) {
        throw new UsageError('--draft-pr requires the default isolated worktree; remove --in-place.');
      }
      if (options.diff && options.staged) throw new UsageError('Use either --diff or --staged, not both.');
      const scoped = Boolean(options.diff || options.staged);
      if (scoped && shouldFix) {
        // A repair may touch lines the diff never named, so verifying it needs
        // to look wider than the scan did. Until that widening exists, refuse
        // rather than verify against the wrong surface.
        throw new UsageError('--diff and --staged scan only; they cannot be combined with --fix, --verify, or --draft-pr.');
      }
      const scope = scoped
        ? await resolveDiffScope(root, {
            staged: Boolean(options.staged),
            ref: typeof options.diff === 'string' ? options.diff : undefined,
          })
        : undefined;
      const executor = shouldFix ? resolveExecutor(parseExecutorId(options.executor)) : undefined;
      if (executor) {
        const unavailable = await executor.unavailableReason();
        if (unavailable) throw new UsageError(`--executor ${executor.id} is unusable: ${unavailable}`);
      }
      const result = await runDvalinScanSuite(root, { scanners, timeoutMs, scope });
      console.log(options.json
        ? JSON.stringify({ ...result, coverage: deriveCoverage(result) }, null, 2)
        : renderDvalinResult(result, root, limit));
      let thresholdResult = result;
      if (shouldFix && result.findings.length) {
        const findings = result.findings.slice(0, maxFixes);
        if (result.findings.length > findings.length) {
          console.log(`\nRemediation limited to ${findings.length}/${result.findings.length} findings by --max-fixes.`);
        }
        thresholdResult = await runAutomatedRemediation({
          root,
          before: result,
          findings,
          baselineFindings: result.findings,
          scanners,
          timeoutMs,
          inPlace: Boolean(options.inPlace),
          verify: shouldVerify,
          draftPr: Boolean(options.draftPr),
          provider: options.provider,
          executor: executor!,
          verifyCommands: options.verifyCommand,
          recordPath: options.record,
          signingKey,
          loop: options.untilClean
            ? {
                maxRounds,
                threshold: failOn === 'none' ? 'high' : failOn,
                reproduce: options.reproduce ? { flag: options.reproCommand, rounds: reproRounds } : undefined,
                rebase: options.rebaseOnto ? { onto: options.rebaseOnto, maxConflictRounds: conflictRounds } : undefined,
                fullScanEveryRound: options.fullRescan,
              }
            : undefined,
        });
      } else if (shouldFix) {
        console.log('\nNo findings require remediation.');
      }
      if (options.sarif) {
        // Reflects the final state, so a --fix run uploads what is left rather
        // than the pre-remediation baseline.
        const sarifPath = path.resolve(process.cwd(), options.sarif);
        await mkdir(path.dirname(sarifPath), { recursive: true });
        await writeFile(sarifPath, `${JSON.stringify(buildDvalinSarif(thresholdResult, root), null, 2)}\n`, 'utf8');
        if (!options.json) console.log(`\nSARIF written to ${sarifPath}`);
      }
      if (dvalinFailureThresholdMet(thresholdResult, failOn)) process.exitCode = EXIT.gateNotMet;
    });
}

async function runAutomatedRemediation(input: {
  root: string;
  /** The scan the repair is answering, kept for the fix record's "before" side. */
  before: DvalinScanSuiteResult;
  findings: DvalinScanSuiteResult['findings'];
  baselineFindings: DvalinScanSuiteResult['findings'];
  scanners: DvalinScannerId[];
  timeoutMs: number;
  inPlace: boolean;
  verify: boolean;
  draftPr: boolean;
  provider?: string;
  executor: RemediationExecutor;
  verifyCommands?: string[];
  recordPath?: string;
  /** Set for --until-clean: loop on the verifier's delta instead of one fix round. */
  loop?: {
    maxRounds: number;
    threshold: SecurityThreshold;
    reproduce?: { flag?: string; rounds: number };
    rebase?: { onto: string; maxConflictRounds: number };
    fullScanEveryRound?: boolean;
  };
  signingKey?: KeyObject;
}): Promise<DvalinScanSuiteResult> {
  const { executor } = input;
  // The policy the scan being answered ran under. Read once, before the executor
  // edits anything; a worktree would also miss a file that is not committed.
  const { policy } = loadPolicy(input.root);
  const cases = await upsertRemediationCases({ cwd: input.root, findings: input.findings });
  let cwd = input.root;
  let worktreeContext: string | undefined;
  if (!input.inPlace) {
    const worktree = await createRemediationWorktree(input.root, input.findings[0]!);
    cwd = worktree.cwd;
    worktreeContext = `Use the prepared isolated worktree ${worktree.cwd} on branch ${worktree.branch}. The original workspace is ${worktree.baseCwd}.`;
    for (const remediationCase of cases) {
      await updateRemediationCase(remediationCase.id, {
        status: 'worktree_ready',
        worktreeCwd: worktree.cwd,
        branch: worktree.branch,
      });
    }
    console.log(`\nIsolated worktree: ${worktree.cwd}\nBranch: ${worktree.branch}`);
  } else {
    const { stdout: initialStatus } = await execFileAsync('git', ['status', '--porcelain'], { cwd });
    if (initialStatus.trim()) throw new Error('--in-place requires a clean git worktree. Commit or stash existing changes first.');
    console.log(`\nApplying remediation in place: ${cwd}`);
  }

  for (const remediationCase of cases) await updateRemediationCase(remediationCase.id, { status: 'fixing' });

  if (input.loop) {
    const { stdout: head } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd });
    // The runner comes from the person (flag) or the policy, read before the
    // executor has touched anything — never from the executor.
    let reproduce: Parameters<typeof runFixLoop>[0]['reproduce'];
    if (input.loop.reproduce && input.findings.some(finding => classifyTarget(finding) === 'code')) {
      const configured = (await loadSecurityConfig(cwd).catch(() => undefined))?.config.reproduce;
      const runner = await resolveReproRunner(cwd, { flag: input.loop.reproduce.flag, configured });
      if (runner) {
        reproduce = { runner, rounds: input.loop.reproduce.rounds };
        console.log(`\nReproduce-then-fix: code findings must first be shown failing with \`${runner.template}\` (${runner.source}).`);
      } else {
        console.log('\nReproduce-then-fix skipped: no test runner was detected. Pass --repro-command or set `reproduce` in dvalin.security.json. Without a reproduction a code finding cannot be VERIFIED, only NOT DETERMINED.');
      }
    }
    console.log(`\n${executor.name}: fixing, then Dvalin judges — at most ${input.loop.maxRounds} round(s)…`);
    const loop = await runFixLoop({
      cwd,
      policy,
      baseCommit: head.trim(),
      before: input.before,
      targets: input.findings,
      baseline: input.baselineFindings,
      scanners: input.scanners,
      threshold: input.loop.threshold,
      maxRounds: input.loop.maxRounds,
      executor,
      executorLabel: fixExecutorFor(executor.id),
      provider: input.provider,
      timeoutMs: input.timeoutMs,
      verifyCommands: input.verifyCommands,
      worktreeContext,
      reproduce,
      rebase: input.loop.rebase,
      fullScanEveryRound: input.loop.fullScanEveryRound,
      onRound: renderLoopRound,
      onReproduceRound: renderReproduceRound,
      onExecutorEvent: renderAutomationEvent,
    });
    console.log(renderLoopResult(loop));
    if (loop.record && input.signingKey) loop.record = signFixRecord(loop.record, input.signingKey);
    if (loop.record) {
      saveFixRecord(loop.record);
      if (input.recordPath) {
        const target = path.resolve(process.cwd(), input.recordPath);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, `${JSON.stringify(loop.record, null, 2)}\n`, 'utf8');
        console.log(`Fix record written to ${target}`);
      }
      console.log(renderFixRecord(loop.record));
    }
    if (loop.outcome !== 'verified') {
      throw new Error(`Dvalin fix loop stopped: ${loop.outcome} — ${loop.reason}`);
    }
    for (const remediationCase of cases) await updateRemediationCase(remediationCase.id, { status: 'verified' });
    const after = loop.final!.scan;
    if (!input.draftPr) return after;
    // The record travels with the branch, so CI can re-execute it with
    // `reverify` instead of taking this machine's word for it.
    await mkdir(path.join(cwd, '.dvalin'), { recursive: true });
    await writeFile(path.join(cwd, PR_RECORD_PATH), `${JSON.stringify(loop.record, null, 2)}\n`, 'utf8');
    console.log(`\n${executor.name}: publishing verified remediation as a draft PR…`);
    const publishTurn = await executor.run({
      prompt: buildDraftPrPrompt(input.findings, PR_RECORD_PATH),
      resume: loop.session,
      cwd,
      provider: input.provider,
    }, renderAutomationEvent);
    console.log(`\n${publishTurn.output}\n`);
    const url = extractDraftPrUrl(publishTurn.output);
    if (!url) throw new Error('Draft PR publication did not return a GitHub pull request URL.');
    console.log(`Draft PR: ${url}`);
    return after;
  }

  // Taken before the executor edits anything: what the repair is measured against.
  const { stdout: startHead } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd });
  console.log(`\n${executor.name}: validating and fixing findings…`);
  const fixTurn = await executor.run({
    prompt: buildAutomatedFixPrompt(input.findings, worktreeContext),
    cwd,
    provider: input.provider,
  }, renderAutomationEvent);
  console.log(`\n${fixTurn.output}\n`);

  if (!input.verify) {
    console.log('Fix phase complete. Run again with --verify before publishing.');
    return await runDvalinScanSuite(cwd, { scanners: input.scanners, timeoutMs: input.timeoutMs, policy });
  }

  // Dvalin runs the checks. The executor is not asked whether its own patch
  // works, because that is the one question it cannot answer against interest.
  console.log('Dvalin: running the project checks…');
  const verification = await runProjectVerification({
    cwd,
    commands: input.verifyCommands?.length ? input.verifyCommands : undefined,
    timeoutMs: input.timeoutMs,
    policy,
  });
  for (const check of verification.evidence) {
    console.log(`  ${check.passed ? '✓' : '✗'} ${check.kind}: ${check.command}${check.exitCode === null ? '' : ` (exit ${check.exitCode})`}`);
  }
  if (verification.skipped.length) {
    console.log(`  · not detected in this project: ${verification.skipped.join(', ')}. Use --verify-command to name them.`);
  }

  console.log('Dvalin gate: independently re-running scanners…');
  // Suppressions the repair added are undone for this scan, and its evasions
  // recorded — the same judgement the fix loop, `dvalin verify` and CI apply.
  const guarded = await guardedScan({
    root: cwd,
    baseCommit: startHead.trim(),
    scanners: input.scanners,
    timeoutMs: input.timeoutMs,
    targets: input.findings.map(snapshotFinding),
    policy,
    // The checks already ran above, so their commands are known exactly.
    checks: verification.evidence.map(check => check.command),
  });
  const after = guarded.result;
  for (const change of guarded.suppressions) console.log(`  ! ${describeSuppressionChange(change)} — undone for this scan`);
  for (const signal of guarded.signals) console.log(`  ! ${describeEvasion(signal)}`);
  const reproduced = input.findings.some(finding => classifyTarget(finding) === 'code')
    ? await reproduceFromChange({ root: cwd, baseCommit: startHead.trim(), timeoutMs: input.timeoutMs, policy })
    : undefined;
  if (reproduced) console.log(`Dvalin: reproduction ${reproduced.status} — ${reproduced.detail}`);
  const replayed = guarded.base && verification.evidence.length && verification.evidence.every(check => check.passed) && !remainingTargets(input.findings, after).length
    ? await replayBaseChecks({
        root: cwd,
        baseCommit: guarded.base,
        targets: input.findings.map(finding => finding.path),
        evasion: guarded.evasion ?? [],
        commands: input.verifyCommands,
        timeoutMs: input.timeoutMs,
        policy,
      })
    : undefined;
  for (const note of replayed?.notes ?? []) console.log(`Dvalin: ${note}`);
  const { stdout: status } = await execFileAsync('git', ['status', '--porcelain'], { cwd });
  const gate = evaluateVerificationGate({
    originals: input.findings,
    baseline: input.baselineFindings,
    after,
    agentOutput: fixTurn.output,
    hasChanges: Boolean(status.trim()),
    checkEvidence: verification.evidence,
  });

  // Issued whether or not the gate passed: a record that says a repair did not
  // verify is exactly as useful as one that says it did, and dropping it on
  // failure would leave the only unrecorded outcome the one worth recording.
  let record = buildRunFixRecord({
    root: input.root,
    executor: fixExecutorFor(executor.id),
    before: input.before,
    after,
    targets: input.findings,
    baseline: input.baselineFindings,
    checks: [...verification.evidence, ...(reproduced?.check ? [reproduced.check] : [])],
    changes: await changesFrom(cwd),
    evasion: guarded.evasion,
    reproduction: reproduced?.reproduction,
    replay: replayed?.replay ?? null,
  });
  if (input.signingKey) record = signFixRecord(record, input.signingKey);
  saveFixRecord(record);
  if (input.recordPath) {
    const target = path.resolve(process.cwd(), input.recordPath);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    console.log(`Fix record written to ${target}`);
  }
  console.log(renderFixRecord(record));

  // The record decides, as it does for `dvalin verify`: a repair the record
  // does not verify — an evasion, a suppression that left the target in
  // place — does not pass here because an older gate happened to.
  if (!gate.passed || !record.verdict.verified) {
    const reasons = [...new Set([...gate.reasons, ...(record.verdict.verified ? [] : record.verdict.reasons)])];
    // Named in the shared vocabulary, so a loop that stopped because nothing
    // could be checked does not report the same word as one that stopped
    // because the repair broke something. A gate the overall scan failed is a
    // concrete negative whatever the record says about its own targets.
    const verdict: Verdict = gate.passed ? fixRecordVerdict(record) : 'failed';
    throw new Error(`Dvalin verification ${VERDICT_LABEL[verdict]}: ${reasons.join('; ')}`);
  }
  for (const remediationCase of cases) await updateRemediationCase(remediationCase.id, { status: 'verified' });
  console.log(`Verification passed · health ${after.score}/100 (${after.grade}) · ${after.findings.length} remaining finding(s)`);

  if (!input.draftPr) return after;
  console.log(`\n${executor.name}: publishing verified remediation as a draft PR…`);
  const publishTurn = await executor.run({
    prompt: buildDraftPrPrompt(input.findings),
    resume: fixTurn.session,
    cwd,
    provider: input.provider,
  }, renderAutomationEvent);
  console.log(`\n${publishTurn.output}\n`);
  const url = extractDraftPrUrl(publishTurn.output);
  if (!url) throw new Error('Draft PR publication did not return a GitHub pull request URL.');
  console.log(`Draft PR: ${url}`);
  return after;
}

/** The original targets still present after the re-scan. */
function remainingTargets(
  originals: DvalinScanSuiteResult['findings'],
  after: DvalinScanSuiteResult,
): ReturnType<typeof snapshotFinding>[] {
  const present = new Set(after.findings.map(finding => findingTargetFingerprint(finding)));
  return originals
    .map(snapshotFinding)
    .filter(target => present.has(target.targetFingerprint));
}

/**
 * Assemble the record for one `--fix --verify` run.
 *
 * Extracted from the run so the evidence it carries can be asserted without
 * standing up an executor, a worktree, and a git tree. The gap that made this
 * worth extracting: with the assembly inline, a change that stopped supplying
 * the regression evidence broke nothing any test could see.
 */
export function buildRunFixRecord(input: {
  root: string;
  executor: FixExecutor;
  before: DvalinScanSuiteResult;
  after: DvalinScanSuiteResult;
  targets: DvalinScanSuiteResult['findings'];
  baseline: DvalinScanSuiteResult['findings'];
  checks: SecurityCheckEvidence[];
  changes?: { files: string[]; diffHash: string };
  /** Evasion evidence from a guarded scan. */
  evasion?: FixRecordEvasion[];
  /** A test observed failing without the repair and passing with it. */
  reproduction?: FixRecordReproduction;
  /** The base commit's checks on the repair's code; `null` when they were not run. */
  replay?: FixRecordReplay | null;
}) {
  return buildFixRecord({
    projectId: securityProjectId(input.root),
    executor: input.executor,
    before: {
      scanId: input.before.id,
      completedAt: input.before.completedAt,
      coverage: deriveCoverage(input.before),
      targets: input.targets.map(snapshotFinding),
    },
    after: {
      scanId: input.after.id,
      completedAt: input.after.completedAt,
      coverage: deriveCoverage(input.after),
      remainingTargets: remainingTargets(input.targets, input.after),
    },
    regression: {
      // `high` and `new` encode the rule this path already applied through
      // `evaluateVerificationGate`, which failed on findings scoring 7 or more
      // that the baseline did not have. Recording it makes that rule part of
      // the record instead of a property of whichever command issued it.
      gate: { threshold: 'high', mode: 'new' },
      introduced: introducedSince(input.baseline, input.after),
    },
    // `null`, not absent: a code finding must not fall back to v2, which would verify it with no reproduction.
    ...(input.evasion || input.targets.some(finding => classifyTarget(finding) === 'code') ? { evasion: input.evasion ?? null } : {}),
    ...(input.reproduction ? { reproduction: input.reproduction } : {}),
    ...(input.changes ? { changes: input.changes } : {}),
    checks: input.checks,
  });
}

/**
 * What the re-scan sees that the baseline did not — the repair's side effects.
 *
 * Compared against the baseline rather than the targets, so a finding that was
 * already in the repository before the repair is not blamed on it. Unfiltered
 * by severity: the record keeps the observation, and the recorded threshold
 * decides what blocks.
 */
export function introducedSince(
  baseline: DvalinScanSuiteResult['findings'],
  after: DvalinScanSuiteResult,
): ReturnType<typeof snapshotFinding>[] {
  const known = new Set(baseline.map(finding => snapshotFinding(finding).fingerprint));
  return after.findings
    .map(snapshotFinding)
    .filter(finding => !known.has(finding.fingerprint));
}

/**
 * The changed files and a hash of the change itself.
 *
 * The hash covers the diff text, not the file list: two different patches over
 * the same files are different repairs, and a hash that could not tell them
 * apart would be worse than no hash, because it would look like one.
 */
async function changesFrom(cwd: string): Promise<{ files: string[]; diffHash: string } | undefined> {
  // -z gives NUL-separated names, so a rename or a path with a space or a quote
  // survives intact instead of arriving as `old -> new` or with its quotes.
  const { stdout: named } = await execFileAsync('git', ['status', '--porcelain', '-z'], { cwd });
  const files = parsePorcelainZ(named).sort();
  if (!files.length) return undefined;

  // Tracked changes plus the content of anything new, so a repair that only
  // adds a file still hashes to something specific to that file's content.
  const { stdout: tracked } = await execFileAsync('git', ['diff', 'HEAD'], { cwd, maxBuffer: 64 * 1024 * 1024 });
  const { stdout: untracked } = await execFileAsync(
    'git',
    ['diff', '--no-index', '--', '/dev/null', '.'],
    { cwd, maxBuffer: 64 * 1024 * 1024 },
  ).catch(() => ({ stdout: '' }));

  return { files, diffHash: sha256(`${tracked}\n${untracked}`) };
}

/**
 * Parse `git status --porcelain -z`.
 *
 * Rename and copy entries carry two NUL-separated paths; the second is the
 * current one. Everything else is a two-character status, a space, then the path.
 */
export function parsePorcelainZ(output: string): string[] {
  const fields = output.split('\0').filter(Boolean);
  const files: string[] = [];
  for (let index = 0; index < fields.length; index++) {
    const entry = fields[index]!;
    const status = entry.slice(0, 2);
    const current = entry.slice(3);
    if (status.includes('R') || status.includes('C')) {
      // The origin path follows as its own field; the destination is what exists now.
      files.push(current);
      index += 1;
      continue;
    }
    if (current) files.push(current);
  }
  return files;
}

/** Map a remediation executor id onto the record's vocabulary. */
function fixExecutorFor(id: string): FixExecutor {
  return (FIX_EXECUTORS as readonly string[]).includes(id) ? (id as FixExecutor) : 'unknown';
}

function collectVerifyCommand(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseExecutorId(value: string): ExecutorId {
  if ((EXECUTOR_IDS as string[]).includes(value)) return value as ExecutorId;
  throw new UsageError(`Unknown --executor '${value}'. Expected one of: ${EXECUTOR_IDS.join(', ')}.`);
}

/** Where a draft PR carries its fix record; the CI example reads it from here. */
export const PR_RECORD_PATH = '.dvalin/fix-record.json';

function renderReproduceRound(round: FixLoopRound): void {
  console.log(`\nDvalin · reproduce ${round.round}: ${round.problems?.length ? `not yet — ${round.problems.join('; ')}` : 'tests fail on the vulnerable code ✓'} (${Math.round(round.durationMs / 1000)}s)`);
}

function renderLoopRound(round: FixLoopRound, observation: FixLoopObservation): void {
  const parts = [
    `${round.fixed} fixed`,
    `${round.remaining} remaining`,
    `${round.blockingIntroduced} introduced`,
    round.failedChecks.length ? `checks failing: ${round.failedChecks.join(', ')}` : `checks ${observation.checks.length ? 'pass' : 'not run'}`,
    ...(round.suppressions ? [`${round.suppressions} suppression(s) added — undone for the scan`] : []),
    ...(round.evasion ? [`${round.evasion} evasion signal(s)`] : []),
  ];
  if (round.rebased) {
    console.log(`\nDvalin · rebased onto ${round.rebased.to.slice(0, 12)}${round.rebased.conflicts.length ? ` (resolved conflicts in ${round.rebased.conflicts.join(', ')})` : ''}; baseline re-scanned there`);
  }
  console.log(`\nDvalin · round ${round.round}: ${parts.join(' · ')} (${Math.round(round.durationMs / 1000)}s${round.scan ? `, scan ${scanLabel(round.scan)}` : ''})`);
  for (const change of observation.suppressions.slice(0, 5)) console.log(`  ! ${describeSuppressionChange(change)}`);
  for (const signal of observation.evasion.slice(0, 5)) console.log(`  ! ${describeEvasion(signal)}`);
  for (const file of observation.reproTampered) console.log(`  ! reproduction test changed: ${file}`);
}

function scanLabel(scan: NonNullable<FixLoopRound['scan']>): string {
  const seconds = `${Math.round(scan.durationMs / 1000)}s`;
  if (!scan.confirmed) return `${scan.mode} ${seconds}`;
  return `${seconds}, confirmed by a full scan${scan.decisionChanged ? ' — which changed the decision' : ''}`;
}

export function renderLoopResult(loop: FixLoopResult): string {
  const reproduceRounds = loop.rounds.filter(round => round.phase === 'reproduce').length;
  const fixRounds = loop.rounds.length - reproduceRounds;
  const lines = [`\nFix loop ${loop.outcome.toUpperCase()} after ${fixRounds} fix round(s)${reproduceRounds ? ` and ${reproduceRounds} reproduce attempt(s)` : ''}: ${loop.reason}`];
  if (loop.reproduction) lines.push(`Reproduction: ${loop.reproduction.status} · ${loop.reproduction.tests.map(test => test.path).join(', ')}`);
  if (loop.needsHuman.length) {
    lines.push(`Needs a person (${loop.needsHuman.length}):`);
    for (const entry of loop.needsHuman) lines.push(`  · ${entry.finding.ruleId} in ${entry.finding.path} — ${entry.reason}`);
  }
  if (loop.outcome !== 'verified' && loop.final) {
    for (const finding of loop.final.remaining.slice(0, 10)) lines.push(`  ✗ still present: ${finding.ruleId} at ${finding.path}${finding.startLine ? `:${finding.startLine}` : ''}`);
    for (const finding of loop.final.blocking.slice(0, 10)) lines.push(`  ✗ introduced: ${finding.ruleId} at ${finding.path}${finding.startLine ? `:${finding.startLine}` : ''}`);
    for (const check of loop.final.checks.filter(check => !check.passed)) lines.push(`  ✗ check failing: ${check.command}`);
    for (const signal of loop.final.evasion) lines.push(`  ✗ not a fix: ${describeEvasion(signal)}`);
    for (const file of loop.final.reproTampered) lines.push(`  ✗ reproduction test changed: ${file}`);
  }
  if (loop.logPath) lines.push(`Round log: ${loop.logPath}`);
  return lines.join('\n');
}

function renderAutomationEvent(event: ExecutorEvent): void {
  if (event.type === 'tool_call') console.log(`  → ${event.name}`);
  if (event.type === 'tool_error') console.log(`  ✗ ${event.name}: ${event.error}`);
}
