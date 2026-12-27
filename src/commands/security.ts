import { access, mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { EXIT, UsageError } from '../core/exitCodes.js';
import { FIX_EXECUTORS, fixRecordVerdict, renderFixRecord, type FixExecutor } from '../security/fixRecord.js';
import { VERDICT_EXIT, VERDICT_LABEL, VERDICT_MERGE_ADVICE } from '../security/verdict.js';
import { renderCoverage, renderSecurityGate } from '../security/render.js';
import { renderFixRecordVerification, renderSignatureSummary, verifyFixRecordFile } from '../security/fixRecordFile.js';
import {
  generateSigningKeyPair,
  resolveSigningKey,
  resolveTrustedKeys,
  signFixRecord,
  takeSigningKey,
} from '../security/fixRecordSignature.js';
import type { KeyObject } from 'node:crypto';
import { printFailedCheck } from '../security/checkOutput.js';
import { reverifyFixRecord, type ReverificationReport } from '../security/reverify.js';
import { currentHead } from '../security/guardedScan.js';
import { runWorkflowVerification } from '../security/verifyRun.js';
import { resolveWorkspaceRoot } from '../core/workspace.js';
import {
  claimOrigin,
  DECLARED_EXECUTORS,
  isDeclaredExecutor,
  normalizeDeclaredIds,
  DECLARATION_TRAILER,
  parseDeclarationTrailers,
  parseDeclaredIds,
} from '../security/refereeClaim.js';
import { parseDvalinScannerIds, renderDvalinResult } from './dvalin.js';
import {
  DVALIN_SCANNER_IDS,
  dvalinScannerInstallPlan,
  installDvalinScanner,
  listDvalinScanners,
  runDvalinScanSuite,
  type DvalinScannerId,
  type DvalinScanSuiteResult,
} from '../remediation/scannerSuite.js';
import { buildDvalinSarif } from '../remediation/sarifExport.js';
import { buildGitlabCodeQuality } from '../remediation/codeQualityExport.js';
import { defaultFixLoopDir } from '../remediation/fixLoop.js';
import { readFixLoopLogs, renderFixLoopStats, summarizeFixLoops } from '../remediation/fixLoopStats.js';
import { parseSarifForRemediation, type RemediationFinding } from '../remediation/sarif.js';
import {
  importCodexSecurityScan,
  type CodexSecurityScanImport,
} from '../remediation/codexSecurity.js';
import { upsertRemediationCases, type RemediationCase } from '../remediation/cases.js';
import { readSecurityBaseline, writeSecurityBaseline } from '../security/baseline.js';
import {
  loadSecurityConfig,
  resolveSecurityPath,
  writeInitialSecurityConfig,
  type DvalinSecurityConfig,
} from '../security/config.js';
import {
  SECURITY_SCHEMA_VERSION,
  compareWithBaseline,
  deriveCoverage,
  evaluateSecurityGate,
  type SecurityFindingDelta,
  type SecurityGateMode,
  type SecurityScanEnvelope,
  type SecurityThreshold,
} from '../security/contracts.js';
import { applySecuritySuppressions } from '../security/suppressions.js';
import {
  CI_PROVIDERS,
  CI_TEMPLATE_PATHS,
  detectCiProvider,
  detectProjectChecks,
  writeCiTemplate,
  type CiProvider,
} from '../security/onboarding.js';
import { VERSION } from '../version.js';
import {
  createSecurityWorkflow,
  loadSecurityWorkflow,
  type SecurityWorkflow,
} from '../security/workflow.js';

type ScanOptions = {
  config?: string;
  scanners?: string;
  timeout: string;
  limit: string;
  json?: boolean;
  sarif?: string;
  gitlabCodequality?: string;
  failOn?: string;
  newOnly?: boolean;
  workflow: boolean;
};

type InitOptions = { force?: boolean; scanners: string; ci: string; baseline: boolean; timeout: string; json?: boolean };
type BaselineOptions ={ config?: string; scanners?: string; timeout: string; output?: string; json?: boolean };
type VerifyOptions = { timeout: string; record?: string; executor?: string; json?: boolean; signKey?: string };
type VerifyFixOptions = { json?: boolean; trustedKey: string[] };
type ReverifyOptions = {
  poc: string[];
  base: string;
  scanners?: string;
  failOn?: string;
  timeout: string;
  record?: string;
  signKey?: string;
  trustedKey: string[];
  json?: boolean;
};
type RefereeOptions = {
  poc: string[];
  base: string;
  claimsFrom?: string;
  trailersOnly?: boolean;
  declare: string[];
  executor: string;
  scanners?: string;
  failOn?: string;
  timeout: string;
  record?: string;
  signKey?: string;
  json?: boolean;
};
type ImportOptions = { json?: boolean; persist: boolean };

export const MAX_SECURITY_SARIF_IMPORT_BYTES = 64 * 1024 * 1024;

export type SecuritySarifImport = {
  schemaVersion: 1;
  kind: 'dvalin-security-import';
  root: string;
  reportPath: string;
  source: string;
  totalResults: number;
  skippedResults: number;
  findings: RemediationFinding[];
  cases: RemediationCase[];
  persisted: boolean;
};

export type SecurityCodexImport = CodexSecurityScanImport & {
  schemaVersion: 1;
  kind: 'dvalin-codex-security-import';
  root: string;
  cases: RemediationCase[];
  persisted: boolean;
};

export type ExecutedSecurityScan = SecurityScanEnvelope & {
  root: string;
  config: DvalinSecurityConfig;
  workflow?: SecurityWorkflow;
  suppressed: number;
  expiredSuppressions: number;
};

export function registerSecurityCommand(program: Command): void {
  const security = program.command('security').description('Deterministic security verification for human- and agent-written code');
  registerSecuritySubcommands(security);
}

/** Shared by `dvalincode security ...` and the focused `dvalin ...` binary. */
export function registerSecuritySubcommands(parent: Command): void {
  parent
    .command('init')
    .description('Set up a project in one step: policy, detected checks, baseline, and a CI gate')
    .argument('[path]', 'workspace path', '.')
    .option('--force', 'replace an existing policy and CI template')
    .option('--scanners <ids>', `engines the policy names: ${DVALIN_SCANNER_IDS.join(', ')}`, 'builtin')
    .option('--ci <provider>', `CI gate to write: auto, ${CI_PROVIDERS.join(', ')}, none`, 'auto')
    .option('--no-baseline', 'do not record the current findings as the accepted backlog')
    .option('--timeout <seconds>', 'timeout for each external scanner during the baseline', '300')
    .option('--json', 'print what was set up as JSON')
    .action(async (inputPath: string, options: InitOptions) => {
      const root = await resolveWorkspaceRoot(path.resolve(process.cwd(), inputPath));
      const scanners = parseDvalinScannerIds(options.scanners);
      const ci = parseCiOption(options.ci);
      const timeoutMs = positiveInteger(options.timeout, '--timeout') * 1000;
      const checks = await detectProjectChecks(root);
      const policy = await writeInitialSecurityConfig(root, Boolean(options.force), { scanners, checks });

      const provider = ci === 'auto' ? await detectCiProvider(root) : ci === 'none' ? undefined : ci;
      const workflow = provider ? await writeCiTemplate(root, provider, VERSION, scanners, Boolean(options.force)) : undefined;

      let baseline: { path: string; findings: number } | undefined;
      if (options.baseline) {
        const loaded = await loadSecurityConfig(root);
        const raw = await runDvalinScanSuite(root, { scanners, timeoutMs });
        const suppressed = applySecuritySuppressions(raw, loaded.config.suppressions);
        const written = await writeSecurityBaseline(root, loaded.config.baseline, suppressed.result);
        baseline = { path: written.path, findings: written.baseline.findings.length };
      }

      const others = (await listDvalinScanners()).filter(scanner => scanner.available && !scanner.remote && !scanners.includes(scanner.id));
      const body = { root, policy, checks, scanners, ci: provider ?? null, workflow: workflow ?? null, baseline: baseline ?? null };
      if (options.json) {
        console.log(JSON.stringify(body, null, 2));
        return;
      }
      console.log(`✓ Policy      ${policy} · gate: new findings at high or above`);
      console.log(`✓ Checks      ${checks.join(', ')} — what Dvalin runs itself before it calls a fix verified`);
      if (baseline) console.log(`✓ Baseline    ${baseline.path} · ${baseline.findings} finding(s) accepted as the existing backlog`);
      else console.log('· Baseline    skipped — run `dvalin baseline` before gating on new findings');
      if (workflow?.written) console.log(`✓ CI gate     ${workflow.path}`);
      else if (workflow) console.log(`· CI gate     ${workflow.path} already exists — left as it was (--force replaces it)`);
      else console.log(`· CI gate     none — pass --ci ${CI_PROVIDERS.join('|')} to write one`);
      if (others.length) {
        console.log(`  Also installed here: ${others.map(scanner => scanner.id).join(', ')}. Add them with --scanners builtin,${others.map(scanner => scanner.id).join(',')} --force.`);
      }
      console.log('');
      console.log('Next:');
      console.log(`  1. Commit ${[policy, baseline?.path, workflow?.written ? workflow.path : undefined].filter(Boolean).map(file => path.relative(root, file!)).join(', ')}.`);
      if (provider === 'gitlab' && workflow?.written) console.log(`  ·  Include it from .gitlab-ci.yml:  include: [{ local: ${CI_TEMPLATE_PATHS.gitlab} }]`);
      console.log('  2. `dvalin scan` fails only on findings your changes add. Fix one, then:');
      console.log('     `dvalin verify <workflow-id> --record fix-record.json` issues your first Verified Fix Record.');
      console.log('  3. Let your agents call it too: `dvalin agents` finds the ones on this machine, `dvalin agents connect` wires Dvalin in.');
    });

  parent
    .command('scan')
    .description('Scan code, apply suppressions/baseline policy, and evaluate the gate')
    .argument('[path]', 'workspace path', '.')
    .option('--config <file>', 'security config path (default: dvalin.security.json)')
    .option('--scanners <ids>', `override scanner set: ${DVALIN_SCANNER_IDS.join(', ')}`)
    .option('--timeout <seconds>', 'timeout for each external scanner', '300')
    .option('--limit <count>', 'maximum findings shown in text output', '20')
    .option('--json', 'print the versioned result envelope as JSON')
    .option('--sarif <file>', 'also write SARIF 2.1.0')
    .option('--gitlab-codequality <file>', 'also write a GitLab Code Quality report (merge request widget, any tier)')
    .option('--fail-on <severity>', 'override gate severity: critical, high, medium, low, none')
    .option('--new-only', 'evaluate only findings not present in the baseline')
    .option('--no-workflow', 'do not persist a resumable security workflow')
    .action(async (inputPath: string, options: ScanOptions) => {
      const execution = await executeSecurityScan({
        root: path.resolve(process.cwd(), inputPath),
        configPath: options.config,
        scanners: options.scanners ? parseDvalinScannerIds(options.scanners) : undefined,
        timeoutMs: positiveInteger(options.timeout, '--timeout') * 1000,
        threshold: options.failOn ? parseThreshold(options.failOn) : undefined,
        mode: options.newOnly ? 'new' : undefined,
        saveWorkflow: options.workflow,
      });
      const limit = positiveInteger(options.limit, '--limit');
      if (options.json) {
        console.log(JSON.stringify({
          schemaVersion: execution.schemaVersion,
          scan: execution.scan,
          coverage: execution.coverage,
          delta: execution.delta,
          gate: execution.gate,
          workflowId: execution.workflow?.id,
          suppressed: execution.suppressed,
          expiredSuppressions: execution.expiredSuppressions,
        }, null, 2));
      } else {
        console.log(renderSecurityExecution(execution, limit));
      }
      if (options.sarif) await writeSarif(execution.scan, execution.root, options.sarif, !options.json);
      if (options.gitlabCodequality) {
        await writeReport(buildGitlabCodeQuality(execution.scan, execution.root), options.gitlabCodequality, 'GitLab Code Quality report', !options.json);
      }
      if (!execution.gate.passed) process.exitCode = EXIT.gateNotMet;
    });

  parent
    .command('import')
    .description('Import a sealed Codex Security scan directory or a SARIF handoff into remediation cases')
    .argument('<handoff>', 'Codex Security scan directory, scan-manifest.json, or SARIF 2.1 report')
    .argument('[path]', 'workspace path used to resolve finding locations', '.')
    .option('--json', 'print the versioned import envelope as JSON')
    .option('--no-persist', 'parse the report without creating remediation cases')
    .action(async (handoff: string, inputPath: string, options: ImportOptions) => {
      const root = path.resolve(process.cwd(), inputPath);
      const handoffPath = path.resolve(process.cwd(), handoff);
      const handoffInfo = await stat(handoffPath).catch(() => undefined);
      const codexDirectory = handoffInfo?.isDirectory()
        ? handoffPath
        : handoffInfo?.isFile() && path.basename(handoffPath) === 'scan-manifest.json'
          ? path.dirname(handoffPath)
          : undefined;
      const imported = codexDirectory
        ? await executeSecurityCodexImport({ root, scanDirectory: codexDirectory, persist: options.persist })
        : await executeSecuritySarifImport({ root, reportPath: handoffPath, persist: options.persist });
      if (options.json) {
        console.log(JSON.stringify(imported, null, 2));
      } else {
        console.log(`Imported ${imported.findings.length}/${imported.totalResults} finding(s) from ${imported.source}.`);
        if (imported.skippedResults) console.log(`Skipped ${imported.skippedResults} result(s) without a safe workspace location.`);
        if (imported.kind === 'dvalin-codex-security-import') {
          console.log(`Verified ${imported.integrity.verifiedArtifacts.length} sealed artifact(s) from scan ${imported.scan.id}.`);
          console.log(`Codex Security coverage: ${imported.coverage.status}.`);
          for (const entry of imported.coverage.deferred) console.log(`  · deferred: ${entry}`);
          for (const entry of imported.coverage.exclusions) console.log(`  · excluded: ${entry}`);
        }
        console.log(imported.persisted
          ? `Created or updated ${imported.cases.length} remediation case(s).`
          : 'Persistence disabled; no remediation cases were changed.');
        console.log('Next: review the external evidence, then run `dvalin scan .` as the independent release gate.');
      }
    });

  parent
    .command('baseline')
    .description('Record the current accepted findings for a new-findings gate')
    .argument('[path]', 'workspace path', '.')
    .option('--config <file>', 'security config path (default: dvalin.security.json)')
    .option('--scanners <ids>', `override scanner set: ${DVALIN_SCANNER_IDS.join(', ')}`)
    .option('--timeout <seconds>', 'timeout for each external scanner', '300')
    .option('--output <file>', 'override baseline output path')
    .option('--json', 'print baseline metadata as JSON')
    .action(async (inputPath: string, options: BaselineOptions) => {
      const root = await resolveWorkspaceRoot(path.resolve(process.cwd(), inputPath));
      const loaded = await loadSecurityConfig(root, options.config);
      const scanners = options.scanners ? parseDvalinScannerIds(options.scanners) : loaded.config.scanners;
      const raw = await runDvalinScanSuite(root, { scanners, timeoutMs: positiveInteger(options.timeout, '--timeout') * 1000 });
      const suppressed = applySecuritySuppressions(raw, loaded.config.suppressions);
      const output = options.output ?? loaded.config.baseline;
      const written = await writeSecurityBaseline(root, output, suppressed.result);
      const body = { path: written.path, scanId: written.baseline.scanId, findings: written.baseline.findings.length, scanners };
      console.log(options.json ? JSON.stringify(body, null, 2) : `Baseline written to ${written.path} · ${body.findings} accepted finding(s)`);
    });

  parent
    .command('verify')
    .description('Resume a workflow, re-scan it, run the project checks, and issue a fix record')
    .argument('<workflow-id>', 'security workflow id returned by scan')
    .option('--timeout <seconds>', 'timeout for each external scanner', '300')
    .option('--record <file>', 'write the Verified Fix Record as JSON')
    .option('--executor <name>', `who performed the repair, recorded but never consulted: ${FIX_EXECUTORS.join(', ')}`)
    .option('--sign-key <file>', 'sign the written record with this Ed25519 private key (default: DVALIN_SIGNING_KEY / DVALIN_SIGNING_KEY_FILE)')
    .option('--json', 'print workflow state as JSON')
    .action(async (workflowId: string, options: VerifyOptions) => {
      // Before the checks run: they are the reviewed change's own code.
      const signingKey = options.record ? takeSigningKey(options.signKey) : undefined;
      const workflow = await loadSecurityWorkflow(workflowId);
      const loaded = await loadSecurityConfig(workflow.root);
      const timeoutMs = positiveInteger(options.timeout, '--timeout') * 1000;
      const updated = await runWorkflowVerification({
        onFailedCheck: printFailedCheck,
        onNote: note => console.error(`Note: ${note}`),
        workflow,
        checks: loaded.config.checks,
        timeoutMs,
        executor: options.executor ? parseExecutor(options.executor) : undefined,
      });
      if (options.record) await writeFixRecord(updated, options.record, !options.json, signingKey);
      if (options.json) console.log(JSON.stringify(updated, null, 2));
      else {
        console.log(`Workflow ${updated.id} · ${updated.state} · ${updated.verification?.assurance} · ${updated.latestScan.findings.length} finding(s)`);
        if (updated.verification?.record) console.log(renderFixRecord(updated.verification.record));
      }
      if (updated.state !== 'passed') process.exitCode = EXIT.gateNotMet;
    });

  parent
    .command('verify-fix')
    .description('Re-derive a Verified Fix Record offline — no workspace, no network, no Dvalin state')
    .argument('<record>', 'fix record JSON issued by `dvalin verify --record`')
    .option('--trusted-key <key>', 'require a valid signature from this key: a public key PEM file or a sha256: key id; repeatable (also DVALIN_TRUSTED_KEYS)', collectRepeatable, [])
    .option('--json', 'print the verification result as JSON')
    .action(async (recordPath: string, options: VerifyFixOptions) => {
      const trustedKeys = resolveTrustedKeys(options.trustedKey);
      const check = await verifyFixRecordFile(recordPath, process.cwd(), { trustedKeys });
      // Two questions, one exit code, in this order. Integrity first: a record
      // that does not re-derive says nothing about the repair, and 5 is the
      // answer "no". A record that does re-derive then answers with its own
      // verdict — so `verify-fix rec.json && merge` can no longer merge on a
      // record whose evidence says the repair failed or established nothing,
      // which it used to do because both of those exited 0.
      const verdict = check.record ? fixRecordVerdict(check.record) : undefined;
      const exitCode = !check.record
        ? EXIT.usageError
        : check.ok ? VERDICT_EXIT[verdict!] : EXIT.gateNotMet;
      if (options.json) {
        // A machine caller gets an answer in every case, including this one;
        // the exit code, not the presence of output, carries the distinction.
        console.log(JSON.stringify({
          schemaVersion: SECURITY_SCHEMA_VERSION,
          ...(verdict ? { verdict } : {}),
          ...check,
        }, null, 2));
        process.exitCode = exitCode;
        return;
      }
      // Pointing at the wrong file is a usage error; a real record that fails
      // to re-derive is a gate result. A pipeline has to tell those apart.
      if (!check.record) throw new UsageError(`Not a Dvalin fix record: ${check.path}`);
      console.log(renderFixRecordVerification(check));
      process.exitCode = exitCode;
    });

  parent
    .command('loop-stats')
    .description('Summarize logged fix loops: how often they reach green, in how many rounds, and where they stall')
    .option('--dir <dir>', 'round log directory (default: DVALINCODE_FIX_LOOP_DIR or ~/.dvalincode/security/fix-loops)')
    .option('--since <date>', 'only loops started on or after this date (ISO 8601, e.g. 2026-10-01)')
    .option('--executor <name>', `only loops run by this executor: ${FIX_EXECUTORS.join(', ')}`)
    .option('--json', 'print the summary as JSON')
    .action(async (options: { dir?: string; since?: string; executor?: string; json?: boolean }) => {
      const since = options.since === undefined ? undefined : new Date(options.since);
      if (since && Number.isNaN(since.getTime())) throw new UsageError(`--since is not a date: ${options.since}`);
      if (options.executor && !(FIX_EXECUTORS as readonly string[]).includes(options.executor)) {
        throw new UsageError(`--executor must be one of: ${FIX_EXECUTORS.join(', ')}`);
      }
      const dir = options.dir ? path.resolve(process.cwd(), options.dir) : defaultFixLoopDir();
      const { logs, unreadable } = await readFixLoopLogs(dir);
      const stats = summarizeFixLoops(logs, { dir, unreadable, since, executor: options.executor });
      console.log(options.json
        ? JSON.stringify({ schemaVersion: SECURITY_SCHEMA_VERSION, ...stats }, null, 2)
        : renderFixLoopStats(stats));
    });

  parent
    .command('keygen')
    .description('Create an Ed25519 key pair for signing fix records')
    .requiredOption('--out <prefix>', 'write <prefix>.key (private, mode 0600) and <prefix>.pub')
    .option('--force', 'replace existing key files')
    .option('--json', 'print the key id and paths as JSON')
    .action(async (options: { out: string; force?: boolean; json?: boolean }) => {
      const privatePath = path.resolve(process.cwd(), `${options.out}.key`);
      const publicPath = path.resolve(process.cwd(), `${options.out}.pub`);
      if (!options.force && (await exists(privatePath) || await exists(publicPath))) {
        throw new UsageError(`${privatePath} or ${publicPath} already exists. Use --force to replace them.`);
      }
      const pair = generateSigningKeyPair();
      await mkdir(path.dirname(privatePath), { recursive: true });
      await writeFile(privatePath, pair.privateKeyPem, { encoding: 'utf8', mode: 0o600 });
      await writeFile(publicPath, pair.publicKeyPem, 'utf8');
      const body = { keyId: pair.keyId, privateKey: privatePath, publicKey: publicPath };
      if (options.json) console.log(JSON.stringify(body, null, 2));
      else {
        console.log(`Key id: ${pair.keyId}`);
        console.log(`Private key: ${privatePath} — keep it secret; in CI, store its contents as DVALIN_SIGNING_KEY.`);
        console.log(`Public key:  ${publicPath} — commit or publish it; readers pass it as --trusted-key.`);
      }
    });

  parent
    .command('sign-fix')
    .description('Sign a fix record that re-derives. The signature vouches for the record; it does not re-run it')
    .argument('<record>', 'fix record JSON')
    .option('--key <file>', 'Ed25519 private key (default: DVALIN_SIGNING_KEY / DVALIN_SIGNING_KEY_FILE)')
    .option('--out <file>', 'write the signed record here instead of in place')
    .action(async (recordPath: string, options: { key?: string; out?: string }) => {
      const key = resolveSigningKey(options.key);
      if (!key) throw new UsageError('No signing key: pass --key, or set DVALIN_SIGNING_KEY or DVALIN_SIGNING_KEY_FILE.');
      const check = await verifyFixRecordFile(recordPath);
      if (!check.record) throw new UsageError(`Not a Dvalin fix record: ${check.path}`);
      // Signing what does not re-derive would put a key's name on a record its
      // own evidence contradicts.
      if (!check.ok) {
        console.log(renderFixRecordVerification(check));
        throw new UsageError('Refusing to sign a record that does not re-derive.');
      }
      const signed = signFixRecord(check.record, key);
      const target = path.resolve(process.cwd(), options.out ?? recordPath);
      await writeFile(target, `${JSON.stringify(signed, null, 2)}\n`, 'utf8');
      console.log(`Signed ${signed.recordHash.slice(0, 12)} with ${signed.signatures!.at(-1)!.keyId} → ${target}`);
    });

  parent
    .command('reverify')
    .description('Re-execute a fix record against a base commit — re-scan base and head, run the checks here, issue a fresh record')
    .argument('<record>', 'the claimed fix record JSON; only its targets and executor are used')
    .argument('[path]', 'workspace holding the change', '.')
    .requiredOption('--base <ref>', 'git revision the change is measured against, e.g. origin/main')
    .option('--scanners <list>', 'replace the base policy\'s scanners; the engines behind the claimed targets are always added')
    .option('--fail-on <severity>', 'replace the base policy\'s regression threshold: critical, high, medium, low, none')
    .option('--timeout <seconds>', 'timeout for each scanner and check', '300')
    .option('--poc <file>', 'a proof of concept that did not come from the change: exit 10 if the attack works, 0 if it does not; repeatable', collectRepeatable, [])
    .option('--record <file>', 'write the fresh fix record issued by this run')
    .option('--sign-key <file>', 'sign the fresh record with this Ed25519 private key (default: DVALIN_SIGNING_KEY / DVALIN_SIGNING_KEY_FILE)')
    .option('--trusted-key <key>', 'check the claimed record\'s signatures against this key; repeatable (also DVALIN_TRUSTED_KEYS)', collectRepeatable, [])
    .option('--json', 'print the reverification report as JSON')
    .action(async (recordPath: string, inputPath: string, options: ReverifyOptions) => {
      const claimPath = path.resolve(process.cwd(), recordPath);
      let claim: unknown;
      try {
        claim = JSON.parse(await readFile(claimPath, 'utf8')) as unknown;
      } catch (error) {
        throw new UsageError(`Cannot read fix record ${claimPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
      // Resolved before minutes of work, so a broken secret fails fast — and
      // taken out of the environment before the checks run, because the checks
      // are the reviewed change's own code and would otherwise inherit the key.
      const signingKey = takeSigningKey(options.signKey);
      const report = await reverifyFixRecord({
        onFailedCheck: printFailedCheck,
        claim,
        root: await resolveWorkspaceRoot(path.resolve(process.cwd(), inputPath)),
        base: options.base,
        poc: options.poc.map(file => path.resolve(process.cwd(), file)),
        scanners: options.scanners ? parseDvalinScannerIds(options.scanners) : undefined,
        threshold: options.failOn ? parseThreshold(options.failOn) : undefined,
        timeoutMs: positiveInteger(options.timeout, '--timeout') * 1000,
        trustedKeys: resolveTrustedKeys(options.trustedKey),
      });
      if (signingKey) report.record = signFixRecord(report.record, signingKey);
      if (options.record) {
        const target = path.resolve(process.cwd(), options.record);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, `${JSON.stringify(report.record, null, 2)}\n`, 'utf8');
        if (!options.json) console.log(`Fresh fix record written to ${target}`);
      }
      if (options.json) console.log(JSON.stringify(report, null, 2));
      else console.log(renderReverification(report));
      process.exitCode = VERDICT_EXIT[report.verdict];
    });

  parent
    .command('referee')
    .description('Verify a fix PR that issued no record — read what it claims from its own text, then observe whether it holds')
    .argument('[path]', 'workspace holding the change', '.')
    .requiredOption('--base <ref>', 'git revision the change is measured against, e.g. origin/main')
    .option('--claims-from <file>', 'text the change wrote about itself — a pull request body or commit message — to read GHSA, CVE and rule: identifiers from')
    .option('--trailers-only', `read only \`${DECLARATION_TRAILER}:\` lines from --claims-from, not its prose — for text a person wrote, where explaining an advisory reads the same as claiming to have fixed it`)
    .option('--declare <id>', 'an identifier the change claims to repair (<id>, or <id>@<path> for one file), in addition to any read from --claims-from; repeatable', collectRepeatable, [])
    .option('--executor <name>', `who wrote the change: ${DECLARED_EXECUTORS.join(', ')}`, 'unknown')
    .option('--scanners <list>', "replace the base policy's scanners")
    .option('--fail-on <severity>', "replace the base policy's regression threshold: critical, high, medium, low, none")
    .option('--timeout <seconds>', 'timeout for each scanner and check', '300')
    .option('--poc <file>', 'a proof of concept that did not come from the change: exit 10 if the attack works, 0 if it does not; repeatable', collectRepeatable, [])
    .option('--record <file>', 'write the fix record issued by this run')
    .option('--sign-key <file>', 'sign the issued record with this Ed25519 private key (default: DVALIN_SIGNING_KEY / DVALIN_SIGNING_KEY_FILE)')
    .option('--json', 'print the referee report as JSON')
    .action(async (inputPath: string, options: RefereeOptions) => {
      if (!isDeclaredExecutor(options.executor)) {
        throw new UsageError(`--executor must be one of ${DECLARED_EXECUTORS.join(', ')}.`);
      }
      if (options.trailersOnly && !options.claimsFrom) {
        throw new UsageError('--trailers-only says how to read --claims-from; give a file to read.');
      }
      let sourceText = '';
      let origin = 'command line';
      if (options.claimsFrom) {
        const claimsPath = path.resolve(process.cwd(), options.claimsFrom);
        try {
          sourceText = await readFile(claimsPath, 'utf8');
        } catch (error) {
          throw new UsageError(`Cannot read ${claimsPath}: ${error instanceof Error ? error.message : String(error)}`);
        }
        origin = claimOrigin(options.claimsFrom, options.trailersOnly);
      }
      // Ids given on the command line come first: a human naming one explicitly
      // is a narrower statement than whatever a bot's prose happened to contain.
      // Normalized together so `rule:dvalin/eval` means the same thing whether
      // it was typed as a flag or read out of the text.
      const fromText = options.trailersOnly ? parseDeclarationTrailers(sourceText) : parseDeclaredIds(sourceText);
      const declaredIds = normalizeDeclaredIds([...options.declare, ...fromText]);
      // Resolved before minutes of work, and taken out of the environment
      // before the checks run — the checks are the reviewed change's own code.
      const signingKey = takeSigningKey(options.signKey);
      const report = await reverifyFixRecord({
        onFailedCheck: printFailedCheck,
        declared: {
          declaredIds,
          executor: options.executor,
          origin,
          sourceText,
        },
        root: await resolveWorkspaceRoot(path.resolve(process.cwd(), inputPath)),
        base: options.base,
        poc: options.poc.map(file => path.resolve(process.cwd(), file)),
        scanners: options.scanners ? parseDvalinScannerIds(options.scanners) : undefined,
        threshold: options.failOn ? parseThreshold(options.failOn) : undefined,
        timeoutMs: positiveInteger(options.timeout, '--timeout') * 1000,
      });
      if (signingKey) report.record = signFixRecord(report.record, signingKey);
      if (options.record) {
        const target = path.resolve(process.cwd(), options.record);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, `${JSON.stringify(report.record, null, 2)}\n`, 'utf8');
        if (!options.json) console.log(`Fix record written to ${target}`);
      }
      if (options.json) console.log(JSON.stringify(report, null, 2));
      else console.log(renderReverification(report));
      process.exitCode = VERDICT_EXIT[report.verdict];
    });

  parent
    .command('doctor')
    .description('Show security policy, baseline, and scanner readiness')
    .argument('[path]', 'workspace path', '.')
    .option('--config <file>', 'security config path')
    .option('--json', 'print diagnostics as JSON')
    .action(async (inputPath: string, options: { config?: string; json?: boolean }) => {
      const root = await resolveWorkspaceRoot(path.resolve(process.cwd(), inputPath));
      const loaded = await loadSecurityConfig(root, options.config);
      const baselinePath = resolveSecurityPath(root, loaded.config.baseline);
      const baselineAvailable = await exists(baselinePath);
      const scanners = await listDvalinScanners();
      const body = { root, configPath: loaded.path, config: loaded.config, baseline: { path: baselinePath, available: baselineAvailable }, scanners };
      if (options.json) console.log(JSON.stringify(body, null, 2));
      else {
        console.log(`Dvalin security doctor · ${root}`);
        console.log(`Policy: ${loaded.path ?? 'defaults (builtin scanner, non-blocking)'}`);
        console.log(`Baseline: ${baselineAvailable ? 'ready' : 'missing'} · ${baselinePath}`);
        for (const scanner of scanners) {
          console.log(`  ${scanner.available ? '✓' : '!'} ${scanner.name}${scanner.available ? '' : ` · ${scanner.installCommand ?? 'install manually'}`}`);
        }
      }
    });

  const scanners = parent.command('scanners').description('Inspect and install optional scanner engines');
  scanners
    .command('list')
    .description('List scanner readiness and install commands')
    .option('--json', 'print scanner descriptors as JSON')
    .action(async (options: { json?: boolean }) => {
      const listed = await listDvalinScanners();
      console.log(options.json ? JSON.stringify(listed, null, 2) : listed.map(scanner =>
        `${scanner.available ? '✓' : '!'} ${scanner.id} · ${scanner.available ? 'ready' : scanner.installCommand ?? 'install manually'}`,
      ).join('\n'));
    });
  scanners
    .command('install')
    .description('Print a fixed install command; execute it only with --yes')
    .argument('<scanner>', `one of ${DVALIN_SCANNER_IDS.join(', ')}`)
    .option('--yes', 'execute the reviewed command under Dvalin policy')
    .action(async (scanner: string, options: { yes?: boolean }) => {
      const id = parseDvalinScannerIds(scanner)[0]!;
      const plan = dvalinScannerInstallPlan(id);
      if (!plan.command) {
        console.log(plan.reason);
        return;
      }
      console.log(`Install plan: ${plan.command}`);
      if (!options.yes) {
        console.log('Review the command, then rerun with --yes to execute it.');
        return;
      }
      await installDvalinScanner(process.cwd(), id);
      console.log(`${id} installation command completed.`);
    });
}

export async function executeSecurityScan(input: {
  root: string;
  configPath?: string;
  scanners?: DvalinScannerId[];
  timeoutMs?: number;
  threshold?: SecurityThreshold;
  mode?: SecurityGateMode;
  saveWorkflow?: boolean;
}): Promise<ExecutedSecurityScan> {
  const root = await resolveWorkspaceRoot(input.root);
  const loaded = await loadSecurityConfig(root, input.configPath);
  const config: DvalinSecurityConfig = {
    ...loaded.config,
    scanners: input.scanners ?? loaded.config.scanners,
    gate: {
      severity: input.threshold ?? loaded.config.gate.severity,
      mode: input.mode ?? loaded.config.gate.mode,
    },
  };
  const raw = await runDvalinScanSuite(root, { scanners: config.scanners, timeoutMs: input.timeoutMs });
  const suppression = applySecuritySuppressions(raw, config.suppressions);
  let delta: SecurityFindingDelta | undefined;
  if (config.gate.mode === 'new') {
    try {
      delta = compareWithBaseline(
        suppression.result,
        await readSecurityBaseline(root, config.baseline),
        { suppressed: suppression.suppressed },
      );
    } catch (error) {
      throw new UsageError(`${error instanceof Error ? error.message : String(error)}. Run \`dvalin baseline\` before using a new-findings gate.`);
    }
  }
  const gate = evaluateSecurityGate({ result: suppression.result, threshold: config.gate.severity, mode: config.gate.mode, delta });
  const coverage = deriveCoverage(suppression.result, { suppressed: suppression.suppressed });
  const workflow = input.saveWorkflow === false
    ? undefined
    : await createSecurityWorkflow({ root, result: suppression.result, gate, delta, coverage, gitHead: await currentHead(root) });
  return {
    schemaVersion: SECURITY_SCHEMA_VERSION,
    scan: suppression.result,
    coverage,
    delta,
    gate,
    root,
    config,
    workflow,
    suppressed: suppression.suppressed.length,
    expiredSuppressions: suppression.expired.length,
  };
}

export async function executeSecuritySarifImport(input: {
  root: string;
  reportPath: string;
  persist?: boolean;
}): Promise<SecuritySarifImport> {
  const root = await resolveWorkspaceRoot(input.root);
  const reportPath = path.resolve(input.reportPath);
  let reportText: string;
  try {
    reportText = await readUtf8FileWithLimit(reportPath, MAX_SECURITY_SARIF_IMPORT_BYTES);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(`Cannot read SARIF report ${reportPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let report: unknown;
  try {
    report = JSON.parse(reportText) as unknown;
  } catch (error) {
    throw new UsageError(`Invalid SARIF JSON in ${reportPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const parsed = await parseSarifForRemediation(report, { cwd: root }).catch(error => {
    throw new UsageError(`Cannot import SARIF report ${reportPath}: ${error instanceof Error ? error.message : String(error)}`);
  });
  const persisted = input.persist !== false;
  const cases = persisted
    ? await upsertRemediationCases({ cwd: root, findings: parsed.findings })
    : [];
  return {
    schemaVersion: 1,
    kind: 'dvalin-security-import',
    root,
    reportPath,
    source: parsed.source,
    totalResults: parsed.totalResults,
    skippedResults: parsed.skippedResults,
    findings: parsed.findings,
    cases,
    persisted,
  };
}

export async function executeSecurityCodexImport(input: {
  root: string;
  scanDirectory: string;
  persist?: boolean;
}): Promise<SecurityCodexImport> {
  const root = await resolveWorkspaceRoot(input.root);
  let imported: CodexSecurityScanImport;
  try {
    imported = await importCodexSecurityScan(input.scanDirectory, root);
  } catch (error) {
    throw new UsageError(`Cannot import Codex Security scan ${path.resolve(input.scanDirectory)}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const persisted = input.persist !== false;
  const cases = persisted
    ? await upsertRemediationCases({ cwd: root, findings: imported.findings })
    : [];
  return {
    schemaVersion: 1,
    kind: 'dvalin-codex-security-import',
    root,
    ...imported,
    cases,
    persisted,
  };
}

async function readUtf8FileWithLimit(file: string, maxBytes: number): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new UsageError(`SARIF report is not a regular file: ${file}`);
    if (info.size > maxBytes) {
      throw new UsageError(`SARIF report exceeds the ${Math.floor(maxBytes / 1024 / 1024)} MiB import limit: ${file}`);
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    while (true) {
      const remaining = maxBytes + 1 - totalBytes;
      if (remaining <= 0) {
        throw new UsageError(`SARIF report exceeds the ${Math.floor(maxBytes / 1024 / 1024)} MiB import limit: ${file}`);
      }
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, remaining));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) {
        throw new UsageError(`SARIF report exceeds the ${Math.floor(maxBytes / 1024 / 1024)} MiB import limit: ${file}`);
      }
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, totalBytes).toString('utf8');
  } finally {
    await handle.close();
  }
}

export function renderSecurityExecution(execution: ExecutedSecurityScan, limit: number): string {
  const lines = [renderDvalinResult(execution.scan, execution.root, limit, execution.coverage)];
  if (execution.delta) {
    const delta = execution.delta;
    const parts = [
      `${delta.new.length} new`,
      `${delta.existing.length} existing`,
      `${delta.resolved.length} resolved`,
    ];
    if (delta.reopened.length) parts.push(`${delta.reopened.length} reopened`);
    if (delta.dismissed.length) parts.push(`${delta.dismissed.length} dismissed`);
    // Never fold this into "resolved": these were not looked for.
    if (delta.unknown.length) parts.push(`${delta.unknown.length} unknown`);
    lines.push('', `Baseline delta · ${parts.join(' · ')}`);
  }
  if (execution.suppressed) lines.push(`Suppressed: ${execution.suppressed}`);
  if (execution.expiredSuppressions) lines.push(`Expired suppressions: ${execution.expiredSuppressions}`);
  lines.push(renderSecurityGate(execution.gate));
  if (execution.workflow) lines.push(`Workflow: ${execution.workflow.id}`);
  return lines.join('\n');
}

/** Shared with `verify-pr`, which takes the same flag and must reject it the same way. */
export function parseThreshold(value: string): SecurityThreshold {
  if (['critical', 'high', 'medium', 'low', 'none'].includes(value)) return value as SecurityThreshold;
  throw new UsageError('--fail-on must be one of critical, high, medium, low, none.');
}

function parseCiOption(value: string): CiProvider | 'auto' | 'none' {
  if (value === 'auto' || value === 'none' || (CI_PROVIDERS as readonly string[]).includes(value)) return value as CiProvider | 'auto' | 'none';
  throw new UsageError(`--ci must be one of auto, ${CI_PROVIDERS.join(', ')}, none.`);
}

/** Shared with `verify-pr`, for the same reason `parseThreshold` is. */
export function positiveInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new UsageError(`${label} must be a positive integer.`);
  return parsed;
}

async function writeSarif(result: DvalinScanSuiteResult, root: string, file: string, announce: boolean): Promise<void> {
  await writeReport(buildDvalinSarif(result, root), file, 'SARIF', announce);
}

async function writeReport(body: unknown, file: string, label: string, announce: boolean): Promise<void> {
  const target = path.resolve(process.cwd(), file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  if (announce) console.log(`${label} written to ${target}`);
}

export function parseExecutor(value: string): FixExecutor {
  if ((FIX_EXECUTORS as readonly string[]).includes(value)) return value as FixExecutor;
  throw new UsageError(`--executor must be one of ${FIX_EXECUTORS.join(', ')}.`);
}

function collectRepeatable(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export type ReverificationRenderOptions = {
  /**
   * Whether to print the merge recommendation.
   *
   * `verify-pr` composes this report under a header that already carries it,
   * and a recommendation printed twice reads as two recommendations.
   */
  advice?: boolean;
};

export function renderReverification(report: ReverificationReport, options: ReverificationRenderOptions = {}): string {
  const claimed = report.claimed;
  // Three states, not two. A run that had nothing to look for has confirmed
  // nothing, and must not borrow the word that means it did. Which of the
  // three this is was decided where the evidence was; this only spells it.
  const verdict = VERDICT_LABEL[report.verdict];
  const lines = claimed.kind === 'record'
    ? [
        `Reverification of ${claimed.recordHash.slice(0, 12)} · ${verdict}`,
      ]
    : [
        // "a unknown fix" turned up in a real comment; the executors are a
        // closed set, so a vowel test settles it.
        `Referee of ${/^[aeiou]/i.test(claimed.executor) ? 'an' : 'a'} ${claimed.executor} claim · ${verdict}`,
        `  declared: ${claimed.declaredIds.length ? claimed.declaredIds.join(', ') : 'nothing'} (from ${claimed.origin} · ${claimed.sourceHash.slice(0, 12)})`,
        `  matched on base: ${claimed.matched.length}/${claimed.declaredIds.length}${claimed.unmatched.length ? ` · unmatched: ${claimed.unmatched.join(', ')}` : ''}`,
      ];
  lines.push(
    ...(options.advice === false ? [] : [`  ${VERDICT_MERGE_ADVICE[report.verdict]}`]),
    `  base: ${report.base.ref} @ ${report.base.commit.slice(0, 12)} (policy: ${report.base.policy === 'base' ? 'dvalin.security.json at base' : 'defaults'})`,
    `  head: ${report.head.commit ? report.head.commit.slice(0, 12) : 'working tree'}`,
    `  targets: ${report.targets.claimed} claimed · ${report.targets.reproduced} reproduced on base`,
    '',
    renderFixRecord(report.record),
  );
  if (claimed.kind === 'record') {
    lines.push(renderSignatureSummary(claimed.signatures).replace(/^/, 'Claimed record: '));
  }
  if (report.reasons.length) {
    lines.push(
      '',
      report.verdict === 'not-determined' ? 'What this run could not determine:' : 'Why it failed:',
      ...report.reasons.map(reason => `  ✗ ${reason}`),
    );
  }
  if (report.notes.length) lines.push('', 'Notes:', ...report.notes.map(note => `  · ${note}`));
  lines.push('', claimed.kind === 'record'
    ? 'The fresh record was issued from what this run observed; the claimed record contributed only its targets and executor.'
    : `The fresh record was issued from what this run observed. The claim contributed only which findings to look for; it carried no evidence, and ${claimed.executor} had no say in the outcome.`);
  return lines.join('\n');
}

async function writeFixRecord(workflow: SecurityWorkflow, file: string, announce: boolean, signingKey?: KeyObject): Promise<void> {
  let record = workflow.verification?.record;
  if (!record) throw new UsageError('This workflow has no fix record to write.');
  if (signingKey) record = signFixRecord(record, signingKey);
  const target = path.resolve(process.cwd(), file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  if (announce) console.log(`Fix record written to ${target}`);
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}
