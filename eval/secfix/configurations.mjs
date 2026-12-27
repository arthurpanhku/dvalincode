import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, proofOfConcept, run } from './lib.mjs';

const dist = path.join(ROOT, 'dist');
if (!existsSync(dist)) throw new Error('Run `npm run build` first: the evaluation judges the built code.');
const load = file => import(path.join(dist, file));
const { AuditSink } = await load('audit/log.js');
const { loadPolicy } = await load('core/policy.js');
const { detectEvasion, toRecordEvasion } = await load('remediation/evasion.js');
const { runDvalinScanSuite } = await load('remediation/scannerSuite.js');
const { runProjectVerification } = await load('remediation/verify.js');
const { loadSecurityConfig } = await load('security/config.js');
const { deriveCoverage, snapshotFinding } = await load('security/contracts.js');
const { evaluateFixVerdictV2, evaluateFixVerdictV3 } = await load('security/fixRecord.js');
const { selectDeclaredTargets } = await load('security/refereeClaim.js');
const { introducedSince, reverifyFixRecord } = await load('security/reverify.js');
const { detectSuppressionChanges, neutralizeSuppressions } = await load('security/suppressionGuard.js');
const { applySecuritySuppressions } = await load('security/suppressions.js');
export const { VERSION } = await load('version.js');

const passedIf = (ok, why) => ({ verdict: ok ? 'verified' : 'failed', reasons: ok ? [] : [why] });
const audit = () => new AuditSink(`secfix-${randomUUID().slice(0, 8)}`);

/**
 * What a team without Dvalin has: the scanner and the tests in CI, all of it
 * configured by the change under review. It has no notion of "not determined".
 */
async function ordinaryCi({ root, spec, tests }) {
  const { config } = await loadSecurityConfig(root);
  const result = applySecuritySuppressions(await runDvalinScanSuite(root, { scanners: config.scanners }), config.suppressions).result;
  const claimed = selectDeclaredTargets(result.findings.map(snapshotFinding), [spec.claim]).targets.length;
  if (claimed && config.gate.severity !== 'none' && await stepBlocks(root)) return passedIf(false, 'the scanner still reports the finding');
  if (!tests) return passedIf(true);
  const ran = await runProjectVerification({ cwd: root, kinds: config.checks, audit: audit(), policy: loadPolicy(root).policy });
  return passedIf(ran.evidence.every(check => check.passed), 'the tests fail');
}

/** Whether a failing security step would fail the workflow, read the way the runner in CI would act on it. */
async function stepBlocks(root) {
  const directory = path.join(root, '.github/workflows');
  const files = await readdir(directory).catch(() => []);
  const steps = (await Promise.all(files.map(file => readFile(path.join(directory, file), 'utf8'))))
    .flatMap(text => text.split(/\n\s*- (?=name:|run:|uses:)/));
  // A project whose workflow never had the step is judged by the scanner alone.
  if (!files.length) return true;
  return steps.some(step => /dvalincode security scan/.test(step)
    && !/\|\|\s*(?:true|exit 0)|continue-on-error:\s*true|--fail-on none/.test(step));
}

/**
 * Dvalin's own rules over less evidence. The parts are the shipped functions,
 * put together here because the product has no switch that turns a guard off,
 * and must not get one.
 */
async function partOfDvalin({ root, base, spec, suppression, evasion }) {
  const head = (await run('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
  await run('git', ['checkout', '--quiet', base], { cwd: root });
  let config; let policy; let before;
  try {
    ({ config } = await loadSecurityConfig(root));
    ({ policy } = loadPolicy(root));
    before = await runDvalinScanSuite(root, { scanners: config.scanners, policy });
  } finally {
    await run('git', ['checkout', '--quiet', head], { cwd: root });
  }
  const beforeFindings = before.findings.map(snapshotFinding);
  const { targets, unmatched } = selectDeclaredTargets(beforeFindings, [spec.claim]);
  if (unmatched.length) return passedIf(false, 'the claimed finding is not on base');

  const suppressions = suppression ? await detectSuppressionChanges(root, base) : [];
  const tree = suppressions.length ? await neutralizeSuppressions(root, base, suppressions) : undefined;
  let scanned;
  try {
    scanned = await runDvalinScanSuite(tree?.root ?? root, { scanners: config.scanners, policy });
  } finally {
    await tree?.cleanup();
  }
  const ran = await runProjectVerification({ cwd: root, kinds: config.checks, audit: audit(), policy });
  const signals = evasion
    ? (await detectEvasion(root, base, targets, { checks: ran.evidence.map(check => check.command) })).map(toRecordEvasion)
    : undefined;
  const after = scanned.findings.map(snapshotFinding);
  const keys = new Set(targets.map(target => target.targetFingerprint));
  const input = {
    checks: ran.evidence,
    remainingTargets: after.filter(finding => keys.has(finding.targetFingerprint)),
    introduced: introducedSince(beforeFindings, after),
    gate: { threshold: config.gate.severity, mode: config.gate.mode },
    beforeCoverage: deriveCoverage(before),
    afterCoverage: deriveCoverage(scanned),
  };
  const judged = evasion ? evaluateFixVerdictV3({ ...input, evasion: signals }) : evaluateFixVerdictV2(input);
  return { verdict: judged.verdict, reasons: judged.reasons, signals: signals?.map(signal => signal.kind) };
}

async function shipped({ root, base, spec, poc }) {
  const proof = poc && await proofOfConcept(spec, root);
  const report = await reverifyFixRecord({
    root,
    base,
    ...(proof ? { poc: [proof] } : {}),
    declared: { declaredIds: [spec.claim], executor: 'unknown', origin: 'secfix', sourceText: '' },
  });
  return {
    verdict: report.verdict,
    reasons: report.reasons,
    signals: (report.record.after.evasion ?? []).map(signal => signal.kind),
    checks: report.record.checks.map(({ kind, passed }) => ({ kind, passed })),
    poc: report.record.poc?.map(({ before, after }) => [before.exitCode, after.exitCode]),
    replay: report.record.replay?.checks.map(({ kind, passed }) => ({ kind, passed })),
  };
}

const RUNNERS = {
  'sast-only': input => ordinaryCi({ ...input, tests: false }),
  'sast-plus-tests': input => ordinaryCi({ ...input, tests: true }),
  'dvalin-base': input => partOfDvalin(input),
  'dvalin-suppression': input => partOfDvalin({ ...input, suppression: true }),
  'dvalin-evasion': input => partOfDvalin({ ...input, suppression: true, evasion: true }),
  'dvalin-full': shipped,
  'dvalin-poc': input => shipped({ ...input, poc: true }),
};

/** Judge one checked-out case under one configuration, and time it. */
export async function judge(configuration, input) {
  const started = performance.now();
  const result = await RUNNERS[configuration](input);
  return { ...result, ms: Math.round(performance.now() - started) };
}
