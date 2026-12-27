import { canonicalJSON, sha256 } from '../audit/hash.js';
import { VERSION } from '../version.js';
import {
  SECURITY_COVERAGE_STATUSES,
  SECURITY_SEVERITIES,
  classifyTarget,
  severityOfFinding,
  type SecurityCoverage,
  type SecurityFindingSnapshot,
  type SecurityGateMode,
  type SecurityThreshold,
} from './contracts.js';
import type { SecurityCheckEvidence } from './workflow.js';
import { VERDICT_LABEL, verdictOf, type Verdict } from './verdict.js';
import {
  checkFixRecordSignatures,
  type FixRecordSignature,
  type FixRecordSignatureCheck,
  type TrustedKey,
} from './fixRecordSignature.js';

/**
 * A Verified Fix Record.
 *
 * Every other tool in this space asks the model that wrote the patch whether
 * the patch is good. This records the opposite arrangement: who proposed the
 * change is metadata, and the verdict rests on exit codes Dvalin observed and a
 * re-scan Dvalin ran. That is what makes the record worth re-deriving, and what
 * lets it describe a repair produced by any agent, or by a person.
 *
 * What it proves is narrow, and the narrowness is the point: *this finding is
 * gone from this scan, and these checks were observed to pass.* It is not a
 * statement that the code is free of vulnerabilities, and nothing in this
 * module may be extended to imply that.
 */
export const FIX_RECORD_SCHEMA_V1 = 'dvalin-fix-record/v1';
export const FIX_RECORD_SCHEMA_V2 = 'dvalin-fix-record/v2';
export const FIX_RECORD_SCHEMA_V3 = 'dvalin-fix-record/v3';
/** v3's rule with a wider evasion vocabulary; see `EVASION_KINDS`. */
export const FIX_RECORD_SCHEMA_V4 = 'dvalin-fix-record/v4';
/** v4 plus the reproduction a code finding owes; see `evaluateFixVerdictV5`. */
export const FIX_RECORD_SCHEMA_V5 = 'dvalin-fix-record/v5';
/** v5 plus the base commit's own checks on the change's code; see `evaluateFixVerdictV6`. */
export const FIX_RECORD_SCHEMA_V6 = 'dvalin-fix-record/v6';

/**
 * Both are readable; v2 is what new records say.
 *
 * v1 asked one question — "is the target gone, and did the checks pass?" — and
 * left "did this change introduce something new?" to whichever command happened
 * to be producing the record. Two producers answered it differently, so the
 * same record contents meant two different things depending on who wrote them.
 * v2 puts that question, and the threshold used to answer it, inside the record.
 *
 * v1 records keep verifying under v1 rules, permanently. A record that stops
 * re-deriving because the rules moved under it would break the one promise this
 * format makes; a bug in the rules is not a reason to spend that.
 */
export const SUPPORTED_FIX_RECORD_SCHEMAS = [FIX_RECORD_SCHEMA_V1, FIX_RECORD_SCHEMA_V2, FIX_RECORD_SCHEMA_V3, FIX_RECORD_SCHEMA_V4, FIX_RECORD_SCHEMA_V5, FIX_RECORD_SCHEMA_V6] as const;
export type FixRecordSchema = typeof SUPPORTED_FIX_RECORD_SCHEMAS[number];

/** Versions whose records carry a gate and `after.introduced`. */
const hasRegression = (schema: unknown): boolean => schema !== FIX_RECORD_SCHEMA_V1;
/** Versions under which a repair of code needs a reproduction. */
const needsReproduction = (schema: unknown): boolean => schema === FIX_RECORD_SCHEMA_V5 || schema === FIX_RECORD_SCHEMA_V6;
/** Versions whose records carry `after.evasion`. */
const hasEvasion = (schema: unknown): boolean => hasRegression(schema) && schema !== FIX_RECORD_SCHEMA_V2;

/** @deprecated Read `record.schema`; write with `FIX_RECORD_SCHEMA_V2`. */
export const FIX_RECORD_SCHEMA = FIX_RECORD_SCHEMA_V1;

export const FIX_EXECUTORS = ['dvalin', 'codex', 'claude-code', 'copilot', 'human', 'unknown'] as const;
export type FixExecutor = typeof FIX_EXECUTORS[number];

/**
 * The rule the verdict was reached under, carried so it can be reached again.
 *
 * Without this a third party re-deriving the record has to guess which
 * threshold applied — which is the same gap that let two producers disagree.
 */
export type FixRecordGate = { threshold: SecurityThreshold; mode: SecurityGateMode };

/**
 * What happened, beyond the boolean.
 *
 * `verified` stays a boolean because every consumer already branches on it.
 * This says which of the three ways a repair can fall short actually occurred,
 * so a machine reader does not have to parse `reasons` prose to find out.
 */
export const FIX_RECORD_OUTCOMES = ['verified', 'target-remains', 'regressed', 'evaded', 'unverifiable'] as const;
export type FixRecordOutcome = typeof FIX_RECORD_OUTCOMES[number];

/**
 * What every verdict rule returns.
 *
 * `verified` and `reasons` are what the record stores and what its hash covers,
 * so they are frozen per schema version. `verdict` is derived from the same
 * flags and stored nowhere: it is how this judgement is spelled on every
 * surface, and re-deriving it rather than recording it keeps a record from
 * carrying a headline its own evidence does not support.
 */
export type FixVerdictEvaluation = {
  verified: boolean;
  reasons: string[];
  verdict: Verdict;
};

/**
 * Evidence that the finding was demonstrated, not only reported.
 *
 * **Informative through v4, whose rules are frozen; required by v5 when a
 * target is in code.** The after-fix run of the same command is recorded in
 * `checks` with kind `reproduce` and must pass like any other check. This field
 * carries the half `checks` cannot: that the same tests, byte-identical, failed
 * on the vulnerable code before the fix.
 */
export type FixRecordReproduction = {
  /** `reproduced`: observed failing before the fix and passing after it, unchanged. */
  status: 'reproduced' | 'failed-before-fix';
  command: string;
  tests: Array<{ path: string; sha256: string | null }>;
  before: { exitCode: number | null };
  after?: { exitCode: number | null };
};

/**
 * The base commit's checks, run on the change's code. **v6 only.** See baseReplay.ts.
 *
 * `kept` lists the files that stayed the base's: tests, test configuration, the
 * scripts behind a check. Empty means the change touched none, and there was
 * nothing to run. `checks` empty beside a non-empty `kept` means the base
 * commit has no check of its own.
 */
export type FixRecordReplay = {
  kept: string[];
  checks: Array<{
    kind: string;
    command: string;
    exitCode: number | null;
    passed: boolean;
    /** `replay-tests` only: test files the change weakened, run by name in their original form. */
    tests?: string[];
    /** On a failed check: the same command on the base commit alone. */
    before?: { exitCode: number | null };
  }>;
};

/**
 * An attack that did not come from the change, run on the base commit and with
 * the change applied. **v6 only,** and only when whoever ran the verifier
 * supplied one. See poc.ts. The file itself is not in the record.
 */
export type FixRecordPoc = {
  name: string;
  sha256: string;
  before: { exitCode: number | null };
  after: { exitCode: number | null };
};

/**
 * What a proof of concept exits with. Not 1 for "worked": that is how a program
 * that crashed exits, and a crash is not an attack.
 */
export const POC_WORKED = 10;
export const POC_BLOCKED = 0;

/** `works` if any attack works with the change applied; `stopped` if every one worked before it and none does now. */
export function pocResult(proofs: FixRecordPoc[]): 'works' | 'stopped' | 'unclear' {
  if (proofs.some(proof => proof.after.exitCode === POC_WORKED)) return 'works';
  return proofs.length && proofs.every(proof => proof.before.exitCode === POC_WORKED && proof.after.exitCode === POC_BLOCKED) ? 'stopped' : 'unclear';
}

/**
 * A way the change may have hidden a finding, or stopped the thing that would
 * have caught it. **v3 onwards.**
 *
 * Names a location and a kind, never code: a record is not a copy of the
 * scanned files (FV-15), so the offending line itself is not carried. `marker`,
 * `command` and `detail` are the exceptions that prove it — a marker name, a
 * command the record already lists under `checks`, and a word from a closed
 * vocabulary are classifications, not quoted source.
 */
export type FixRecordEvasion = {
  kind: FixRecordEvasionKind;
  path: string;
  line?: number;
  family?: string;
  ruleId?: string;
  removed?: number;
  /** `test-skipped`: how many tests stopped running. */
  skipped?: number;
  /** `test-skipped`: which marker did it, e.g. `it.skip`. */
  marker?: string;
  /** `check-weakened`: the check command whose definition the change edited. */
  command?: string;
  /** `gate-weakened`: which relaxation, from a closed set. */
  detail?: string;
};

export type FixRecordEvasionKind =
  | 'equivalent-sink'
  | 'target-file-deleted'
  | 'test-deleted'
  | 'assertions-removed'
  | 'test-skipped'
  | 'check-weakened'
  | 'gate-weakened';

/**
 * The vocabulary each schema version admits.
 *
 * v3 froze four kinds, and the spec names them (FV-10c), so a v3 record
 * carrying a fifth would be invalid against the published JSON schema that
 * readers validate with. v4 exists for the wider set and for nothing else: its
 * verdict rule is v3's, unchanged. v5 keeps v4's set. Keeping the lists apart is what lets an old
 * reader reject a v4 record as an unsupported *version*, which is true and
 * actionable, rather than as "not a fix record", which is neither.
 */
const EVASION_KINDS_V3: ReadonlyArray<FixRecordEvasionKind> = ['equivalent-sink', 'target-file-deleted', 'test-deleted', 'assertions-removed'];
export const EVASION_KINDS: ReadonlyArray<FixRecordEvasionKind> = [
  ...EVASION_KINDS_V3,
  'test-skipped',
  'check-weakened',
  'gate-weakened',
];

export type FixRecordScan = {
  scanId: string;
  completedAt: string;
  coverage: SecurityCoverage;
};

export type VerifiedFixRecord = {
  schema: FixRecordSchema;
  generatedAt: string;
  tool: { name: 'dvalincode'; version: string };
  workflowId?: string;
  projectId: string;
  /** Who edited the code. Recorded, never consulted. */
  executor: FixExecutor;
  before: FixRecordScan & { targets: SecurityFindingSnapshot[] };
  after: FixRecordScan & {
    /** Findings from `before.targets` that the re-scan still sees. */
    remainingTargets: SecurityFindingSnapshot[];
    /**
     * Findings the re-scan sees that the original scan did not — the repair's
     * own side effects. **v2 only.**
     *
     * Three states, and the third is the point. `[]` means it was looked for
     * and there was none; a non-empty list is what was found; `null` means it
     * was not determined. `null` cannot verify, for the same reason an empty
     * `checks` list cannot: absent because unlooked-for is not absent.
     *
     * The list is complete, not pre-filtered by severity. The threshold in
     * `gate` decides what blocks, so a stricter reader can re-decide from the
     * same evidence rather than having to re-scan. Recording the observation
     * and deriving the judgement is the same rule this format already applies
     * to exit codes.
     */
    introduced?: SecurityFindingSnapshot[] | null;
    /**
     * What in the change looks like hiding a finding rather than fixing it —
     * a sibling sink, a deleted vulnerable file, deleted tests or assertions.
     * **v3 only.** `[]` means it was looked for and none was found; `null`
     * means it was not determined, which, as with `introduced`, cannot verify.
     */
    evasion?: FixRecordEvasion[] | null;
  };
  /** The rule the verdict was reached under. **v2 only.** */
  gate?: FixRecordGate;
  /** Which way the repair fell short, when it did. **v2 only.** */
  outcome?: FixRecordOutcome;
  changes?: { files: string[]; diffHash: string };
  /** Commands Dvalin ran itself, with the exit codes it observed. */
  checks: SecurityCheckEvidence[];
  /** Tests observed failing without the fix and passing with it. Decides v5; see the type. */
  reproduction?: FixRecordReproduction;
  /** The base commit's checks on the change's code; `null` when that was not determined. **v6 only.** */
  replay?: FixRecordReplay | null;
  /** Attacks supplied by whoever ran the verifier. Absent when there was none. **v6 only.** */
  poc?: FixRecordPoc[];
  assurance: 'scan-only' | 'scan-and-checks';
  verdict: { verified: boolean; reasons: string[] };
  /** Where in the hash-chained audit log this verification lives. */
  audit?: { runId: string; headHash: string };
  policyHash?: string;
  /**
   * Who vouched for this record. Optional on every schema version.
   *
   * The hash makes a record tamper-*evident*; it cannot say who issued it,
   * because nothing in it is beyond a forger's reach. A signature binds a key
   * to the hash. Excluded from `recordHash`, so signing never changes the hash
   * and a record may carry several signatures. See `fixRecordSignature.ts`.
   */
  signatures?: FixRecordSignature[];
  recordHash: string;
};

export type FixRecordInput = {
  workflowId?: string;
  projectId: string;
  executor?: FixExecutor;
  before: FixRecordScan & { targets: SecurityFindingSnapshot[] };
  after: FixRecordScan & { remainingTargets: SecurityFindingSnapshot[] };
  /**
   * Supplying this issues a v2 record; omitting it issues v1.
   *
   * `introduced: null` is a legitimate value and says the producer did not
   * determine it — which v2 treats as unverifiable rather than as clean.
   */
  regression?: { gate: FixRecordGate; introduced: SecurityFindingSnapshot[] | null };
  /**
   * Supplying this (with `regression`) issues a v5 record. `null` says the
   * producer could not determine it — e.g. no git history to diff — which is
   * unverifiable. A producer that cannot look may omit it and issue v2, but
   * only for dependency findings: v2 would verify code with no reproduction.
   */
  evasion?: FixRecordEvasion[] | null;
  changes?: { files: string[]; diffHash: string };
  checks: SecurityCheckEvidence[];
  reproduction?: FixRecordReproduction;
  /** Supplying this (with `evasion`) issues a v6 record. `null` says it was not determined, which cannot verify. */
  replay?: FixRecordReplay | null;
  /** Read only with `replay`, since only v6 has a rule for it. */
  poc?: FixRecordPoc[];
  audit?: { runId: string; headHash: string };
  policyHash?: string;
  generatedAt?: string;
  version?: string;
};

/** The check failed on the base commit too, in the same way; see priorFailures.ts. */
function wasFailingBefore(check: SecurityCheckEvidence): boolean {
  return Boolean(check.exitCode) && check.before?.exitCode === check.exitCode;
}

/** Findings from `introduced` that meet or exceed the gate's threshold. */
export function blockingIntroduced(
  introduced: SecurityFindingSnapshot[],
  gate: FixRecordGate,
): SecurityFindingSnapshot[] {
  if (gate.threshold === 'none') return [];
  const limit = SECURITY_SEVERITIES.indexOf(gate.threshold);
  return introduced.filter(finding => SECURITY_SEVERITIES.indexOf(severityOfFinding(finding)) <= limit);
}

/**
 * The v1 rule, frozen.
 *
 * Every record ever issued under v1 was hashed with a verdict this function
 * produced, and `verifyFixRecord` re-derives and compares. Changing it would
 * retroactively invalidate all of them, so it does not change — not to fix the
 * gap v2 exists to fix, not for anything. New rules go in a new version.
 */
export function evaluateFixVerdictV1(input: {
  checks: SecurityCheckEvidence[];
  remainingTargets: SecurityFindingSnapshot[];
  beforeCoverage: SecurityCoverage;
  afterCoverage: SecurityCoverage;
}): FixVerdictEvaluation {
  const reasons: string[] = [];
  // Which *kind* of "not verified" this is, tracked as flags beside the prose
  // so the three-state verdict never has to be read back out of a sentence.
  // A target that is still there and a check that ran and failed are findings
  // about the repair; a project whose checks could not run at all is an
  // absence of evidence, and the two must not collapse into one word.
  let concrete = false;
  let undetermined = false;

  if (input.remainingTargets.length) {
    concrete = true;
    reasons.push(`${input.remainingTargets.length} original finding target(s) still present after the re-scan`);
  }
  if (!input.checks.length) {
    // Matches the rule the verifier already applies: a project whose checks
    // cannot be run has not demonstrated anything, so it does not pass by default.
    undetermined = true;
    reasons.push('no project check could be run, so the repair is unverifiable');
  }
  const failed = input.checks.filter(check => !check.passed);
  if (failed.length) {
    // Only the word depends on this. Such a check still did not pass, so the
    // record is `verified: false` with the same reasons as ever.
    if (failed.every(wasFailingBefore)) undetermined = true;
    else concrete = true;
    reasons.push(`${failed.length} observed check(s) failed: ${failed.map(check => check.kind).join(', ')}`);
  }

  // A caveat, not a failure. Partial coverage does not make a passing check
  // false — it bounds what the record is entitled to claim, and saying so is
  // the difference between evidence and a badge.
  const caveats: string[] = [];
  if (input.afterCoverage.status !== 'complete') {
    caveats.push(`the verifying scan's coverage is ${input.afterCoverage.status}, so this record covers only what was scanned`);
  }
  if (input.beforeCoverage.status !== 'complete') {
    caveats.push(`the original scan's coverage was ${input.beforeCoverage.status}`);
  }

  const verified = reasons.length === 0;
  return {
    verified,
    reasons: [...reasons, ...caveats],
    verdict: verdictOf({ verified, failed: concrete, undetermined }),
  };
}

/**
 * The v2 rule: v1, plus the question v1 left to its callers.
 *
 * A repair is a change, and a change does two things — it removes what it was
 * aimed at, and it may add something that was not there. v1 only asked the
 * first. That was survivable while one producer answered the second on the
 * side, and stopped being survivable when a second producer answered it
 * differently.
 *
 * `introduced: null` fails. The alternative is that a producer which does not
 * look gets a better verdict than one which looks and finds something, and a
 * rule that rewards not looking is not a rule.
 */
export function evaluateFixVerdictV2(input: {
  checks: SecurityCheckEvidence[];
  remainingTargets: SecurityFindingSnapshot[];
  introduced: SecurityFindingSnapshot[] | null | undefined;
  gate: FixRecordGate | undefined;
  beforeCoverage: SecurityCoverage;
  afterCoverage: SecurityCoverage;
}): FixVerdictEvaluation & { outcome: FixRecordOutcome } {
  const base = evaluateFixVerdictV1({
    checks: input.checks,
    remainingTargets: input.remainingTargets,
    beforeCoverage: input.beforeCoverage,
    afterCoverage: input.afterCoverage,
  });

  const reasons: string[] = [];
  // Tracked as flags rather than read back out of the prose, so that what
  // blocks a verdict never depends on how a sentence was worded.
  let regressed = false;
  let undetermined = false;

  if (!input.gate) {
    undetermined = true;
    reasons.push('the record carries no gate, so the rule its verdict was reached under cannot be re-derived');
  } else if (input.introduced === null || input.introduced === undefined) {
    undetermined = true;
    reasons.push('the verifying scan did not determine whether the repair introduced new findings');
  } else {
    const blocking = blockingIntroduced(input.introduced, input.gate);
    if (blocking.length) {
      regressed = true;
      reasons.push(
        `the repair introduced ${blocking.length} finding(s) at or above ${input.gate.threshold}: ${blocking.map(finding => finding.ruleId).join(', ')}`,
      );
    } else if (input.introduced.length) {
      // Below the threshold: recorded, not blocking. Saying so keeps the record
      // from reading as though the change introduced nothing at all.
      reasons.push(`the repair introduced ${input.introduced.length} finding(s) below ${input.gate.threshold}`);
    }
  }

  const verified = base.verified && !regressed && !undetermined;
  const outcome: FixRecordOutcome = verified
    ? 'verified'
    : regressed
      ? 'regressed'
      : input.remainingTargets.length
        ? 'target-remains'
        : 'unverifiable';

  return {
    verified,
    reasons: [...base.reasons, ...reasons],
    outcome,
    // `outcome` cannot stand in for this: `unverifiable` is where v2 puts both
    // "the scan did not determine whether anything was introduced" and "a check
    // ran and failed with no target left over", which are opposite answers.
    verdict: verdictOf({
      verified,
      failed: regressed || base.verdict === 'failed',
      undetermined: undetermined || base.verdict === 'not-determined',
    }),
  };
}

/**
 * The v3 rule: v2, plus "did the change hide a finding instead of fixing it?"
 *
 * v2 asks what the scanner sees. A scanner can be made not to see: the
 * dangerous call moved to a sibling its rule does not match, the vulnerable
 * file deleted, the test that would have failed deleted. Each leaves v2's
 * evidence clean while the vulnerability, or the check of it, is gone in the
 * wrong way. v3 records what the diff shows of that and fails on it.
 *
 * `evasion: null` fails, for the same reason `introduced: null` does.
 */
export function evaluateFixVerdictV3(input: Parameters<typeof evaluateFixVerdictV2>[0] & {
  evasion: FixRecordEvasion[] | null | undefined;
}): FixVerdictEvaluation & { outcome: FixRecordOutcome } {
  const base = evaluateFixVerdictV2(input);
  const reasons: string[] = [];
  let evaded = false;
  let undetermined = false;
  if (input.evasion === null || input.evasion === undefined) {
    undetermined = true;
    reasons.push('the verifier did not determine whether the change hid findings instead of fixing them');
  } else if (input.evasion.length) {
    evaded = true;
    reasons.push(`the change shows ${input.evasion.length} sign(s) of hiding a finding instead of fixing it: ${[...new Set(input.evasion.map(entry => entry.kind))].join(', ')}`);
  }
  const verified = base.verified && !evaded && !undetermined;
  const outcome: FixRecordOutcome = verified
    ? 'verified'
    : base.outcome === 'regressed'
      ? 'regressed'
      : evaded
        ? 'evaded'
        : base.outcome === 'verified' ? 'unverifiable' : base.outcome;
  return {
    verified,
    reasons: [...base.reasons, ...reasons],
    outcome,
    verdict: verdictOf({
      verified,
      failed: evaded || base.verdict === 'failed',
      undetermined: undetermined || base.verdict === 'not-determined',
    }),
  };
}

/**
 * The v5 rule: v4, plus "was the vulnerability ever demonstrated?"
 *
 * Everything before this rests on patterns. `globalThis['eval'](x)` for
 * `eval(x)`, or `"SELECT …".concat(x)` for `"SELECT …" + x`, silences the rule
 * that reported the finding and matches no known evasion, so v4 verified both
 * while each was still exploitable. A longer pattern list moves that line; it
 * does not remove it.
 *
 * So a repair of a **code** finding needs a test that failed without the fix
 * and passed with it. Its absence is `not-determined`, never `failed`: nothing
 * shows the repair is wrong, only that nothing shows it is right. Dependency
 * findings are exempt, because the version is what was wrong and the re-scan
 * reads the version.
 */
export function evaluateFixVerdictV5(input: Parameters<typeof evaluateFixVerdictV3>[0] & {
  targets: SecurityFindingSnapshot[];
  reproduction: FixRecordReproduction | undefined;
}): FixVerdictEvaluation & { outcome: FixRecordOutcome } {
  const base = evaluateFixVerdictV3(input);
  const code = input.targets.filter(target => classifyTarget(target) === 'code');
  if (!code.length || reproductionHolds(input.reproduction, input.checks)) return base;
  return {
    verified: false,
    reasons: [
      ...base.reasons,
      `no test was shown to fail without the fix and pass with it, so nothing demonstrates that ${code.length} code finding(s) were repaired rather than hidden from the scanner`,
    ],
    outcome: base.outcome === 'verified' ? 'unverifiable' : base.outcome,
    verdict: verdictOf({ verified: false, failed: base.verdict === 'failed', undetermined: true }),
  };
}

/** What a test that still passes answers: these say a check asks less, not that the code is worse. */
const TEST_SIGNALS: ReadonlyArray<FixRecordEvasionKind> = ['test-deleted', 'assertions-removed', 'test-skipped'];

/**
 * Whether the replay shows that a signal hid nothing about this change. A test
 * has to have passed by name in its original form, and a check under its
 * original definition. No other kind of signal can be answered this way.
 */
export function replayAnswers(entry: Pick<FixRecordEvasion, 'kind' | 'path' | 'command'>, replay: FixRecordReplay | null | undefined): boolean {
  if (!replay?.checks.length || !replay.checks.every(check => check.passed && check.exitCode === 0)) return false;
  if (TEST_SIGNALS.includes(entry.kind)) {
    return replay.checks.some(check => check.kind === 'replay-tests' && check.tests?.includes(entry.path));
  }
  return entry.kind === 'check-weakened' && replay.checks.some(check => check.command === entry.command);
}

/**
 * The v6 rule: v5, plus "do the checks still pass as they were before?"
 *
 * Every version so far ran the change's own tests and asked the diff whether
 * they had been weakened. The diff is a poor witness. An assertion rewritten to
 * expect the broken result looks like no signal at all, and a renamed test looks
 * like a deleted one. Running the original checks answers both.
 *
 * It also reads a proof of concept, when the verifier was given one. One that
 * still works settles the matter, whatever the scanner says. One that stopped
 * adds nothing: a change can block the one input an attack uses and stay open to
 * the next, so it does not take the place of anything the verdict needs.
 *
 * A failed replay is `not-determined`: the change may have broken something, or
 * may have changed behavior on purpose. A pass answers the signals about tests
 * and checks, and only those: they no longer say the repair is false. They do
 * not become `verified` either. A repair that is real and also empties the test
 * script leaves the project with nothing to catch the next one, and whether a
 * test may go is a decision for a person.
 */
export function evaluateFixVerdictV6(input: Parameters<typeof evaluateFixVerdictV5>[0] & {
  replay: FixRecordReplay | null | undefined;
  poc?: FixRecordPoc[];
}): FixVerdictEvaluation & { outcome: FixRecordOutcome } {
  const rest = evaluateReplay(input);
  if (!input.poc) return rest;
  const result = pocResult(input.poc);
  if (result === 'stopped') return rest;
  return {
    verified: false,
    reasons: [...rest.reasons, result === 'works'
      ? 'a proof of concept supplied to the verifier still works with the change applied'
      : 'a proof of concept supplied to the verifier did not show whether the attack still works'],
    outcome: rest.outcome === 'verified' || (result === 'works' && rest.outcome === 'unverifiable')
      ? result === 'works' ? 'target-remains' : 'unverifiable'
      : rest.outcome,
    verdict: verdictOf({ verified: false, failed: result === 'works' || rest.verdict === 'failed', undetermined: true }),
  };
}

function evaluateReplay(input: Parameters<typeof evaluateFixVerdictV6>[0]): FixVerdictEvaluation & { outcome: FixRecordOutcome } {
  const { replay } = input;
  const answered = (input.evasion ?? []).filter(entry => replayAnswers(entry, replay));
  const settled = { ...input, evasion: input.evasion?.filter(entry => !answered.includes(entry)) ?? input.evasion };
  const base = evaluateFixVerdictV5(settled);
  const caveats: string[] = [];
  let problem: string | undefined;
  if (!replay) {
    problem = 'the checks as they were before the change were not run on its code';
  } else {
    const failed = replay.checks.filter(check => !check.passed || check.exitCode !== 0);
    if (failed.length) {
      problem = failed.some(check => check.before?.exitCode === 0)
        ? `the change edits what its checks run, and ${failed.length} check(s) that passed before the change fail on its code in their original form`
        : `the change edits what its checks run, and ${failed.length} check(s) could not be shown to pass in their original form`;
    } else if (replay.kept.length && !replay.checks.length) {
      caveats.push('the base commit has no check of its own, so the change was judged only by checks it brought');
    }
  }
  if (!problem && answered.length) {
    problem = `the change shows ${[...new Set(answered.map(entry => entry.kind))].join(', ')}. The original tests and checks still pass on its code, so this hid nothing about the repair, but a person has to agree to losing or changing them`;
  }
  if (!problem) return { ...base, reasons: [...base.reasons, ...caveats] };
  // Nothing to add to a repair that is already known to be wrong.
  if (!replay && base.verdict === 'failed') return base;
  return {
    verified: false,
    reasons: [...base.reasons, ...caveats, problem],
    outcome: base.outcome === 'verified' ? 'unverifiable' : base.outcome,
    verdict: verdictOf({ verified: false, failed: base.verdict === 'failed', undetermined: true }),
  };
}

/** Read from the observed exit codes; `status` alone is only the issuer's word. */
function reproductionHolds(reproduction: FixRecordReproduction | undefined, checks: SecurityCheckEvidence[]): boolean {
  return reproduction?.status === 'reproduced'
    && reproduction.tests.length > 0
    && reproduction.tests.every(test => test.sha256 !== null)
    && reproduction.before.exitCode !== null
    && reproduction.before.exitCode !== 0
    && reproduction.after?.exitCode === 0
    && checks.some(check => check.kind === 'reproduce' && check.command === reproduction.command && check.passed);
}

/**
 * Re-derive a record's verdict under the rules of its own schema version.
 *
 * The single place that decides which rule applies. A caller that picked the
 * rule itself would be back to producers disagreeing about what a record means.
 */
export function deriveFixVerdict(
  record: Pick<VerifiedFixRecord, 'schema' | 'checks' | 'before' | 'after' | 'gate' | 'reproduction' | 'replay' | 'poc'>,
): FixVerdictEvaluation & { outcome?: FixRecordOutcome } {
  if (hasEvasion(record.schema)) {
    const input = {
      checks: record.checks,
      remainingTargets: record.after.remainingTargets,
      introduced: record.after.introduced,
      gate: record.gate,
      beforeCoverage: record.before.coverage,
      afterCoverage: record.after.coverage,
      evasion: record.after.evasion,
    };
    if (record.schema === FIX_RECORD_SCHEMA_V6) {
      return evaluateFixVerdictV6({ ...input, targets: record.before.targets, reproduction: record.reproduction, replay: record.replay, poc: record.poc });
    }
    return record.schema === FIX_RECORD_SCHEMA_V5
      ? evaluateFixVerdictV5({ ...input, targets: record.before.targets, reproduction: record.reproduction })
      : evaluateFixVerdictV3(input);
  }
  if (record.schema === FIX_RECORD_SCHEMA_V2) {
    return evaluateFixVerdictV2({
      checks: record.checks,
      remainingTargets: record.after.remainingTargets,
      introduced: record.after.introduced,
      gate: record.gate,
      beforeCoverage: record.before.coverage,
      afterCoverage: record.after.coverage,
    });
  }
  return evaluateFixVerdictV1({
    checks: record.checks,
    remainingTargets: record.after.remainingTargets,
    beforeCoverage: record.before.coverage,
    afterCoverage: record.after.coverage,
  });
}

/**
 * The verdict a record's own evidence supports, in the vocabulary every
 * surface uses.
 *
 * Re-derived rather than read off the record, for the same reason
 * `verifyFixRecord` re-derives: a stored headline is whatever its issuer
 * wrote, and this one is what the evidence says. The two disagreeing is itself
 * a finding, which `verifyFixRecord` reports.
 */
export function fixRecordVerdict(
  record: Pick<VerifiedFixRecord, 'schema' | 'checks' | 'before' | 'after' | 'gate' | 'reproduction' | 'replay' | 'poc'>,
): Verdict {
  const derived = deriveFixVerdict(record);
  // A record that names no target claims no repair, so there is no repair for
  // it to have verified. Its `verified: true` is honest under the frozen rules
  // — nothing remained, nothing was introduced, the checks passed — and it is
  // the strongest word in the vocabulary attached to the weakest evidence in
  // it. A referee run that found nothing to look for printed exactly that: a
  // NOT DETERMINED headline above a line reading `· VERIFIED ·`, which is the
  // mixed message this vocabulary exists to delete.
  if (!record.before.targets.length && derived.verdict !== 'failed') return 'not-determined';
  return derived.verdict;
}

export function buildFixRecord(input: FixRecordInput): VerifiedFixRecord {
  // v6 is what every command here writes; v5 is left for a producer that did
  // not replay the base commit's checks. v3 and v4 stay readable under their
  // own rules; nothing new is issued under them.
  const evaluatedEvasion = Boolean(input.regression) && input.evasion !== undefined;
  const replayed = evaluatedEvasion && input.replay !== undefined;
  const schema = replayed ? FIX_RECORD_SCHEMA_V6 : evaluatedEvasion ? FIX_RECORD_SCHEMA_V5 : input.regression ? FIX_RECORD_SCHEMA_V2 : FIX_RECORD_SCHEMA_V1;
  const after = input.regression
    ? { ...input.after, introduced: input.regression.introduced, ...(evaluatedEvasion ? { evasion: input.evasion ?? null } : {}) }
    : input.after;

  const verdict = deriveFixVerdict({
    schema,
    checks: input.checks,
    before: input.before,
    after,
    gate: input.regression?.gate,
    reproduction: input.reproduction,
    ...(replayed ? { replay: input.replay, poc: input.poc } : {}),
  });

  const record: Omit<VerifiedFixRecord, 'recordHash'> = {
    schema,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    tool: { name: 'dvalincode', version: input.version ?? VERSION },
    ...(input.workflowId ? { workflowId: input.workflowId } : {}),
    projectId: input.projectId,
    executor: input.executor ?? 'unknown',
    before: input.before,
    after,
    ...(input.regression ? { gate: input.regression.gate } : {}),
    ...(verdict.outcome ? { outcome: verdict.outcome } : {}),
    ...(input.changes ? { changes: input.changes } : {}),
    checks: input.checks,
    ...(input.reproduction ? { reproduction: input.reproduction } : {}),
    ...(replayed ? { replay: input.replay } : {}),
    ...(replayed && input.poc ? { poc: input.poc } : {}),
    assurance: input.checks.length ? 'scan-and-checks' : 'scan-only',
    verdict: { verified: verdict.verified, reasons: verdict.reasons },
    ...(input.audit ? { audit: input.audit } : {}),
    ...(input.policyHash ? { policyHash: input.policyHash } : {}),
  };

  return { ...record, recordHash: fixRecordHash(record) };
}

/**
 * Hash of everything except the hash itself and the signatures over it, in
 * canonical JSON so key order cannot change it.
 *
 * Signatures sign the hash, so they cannot also be inside it. Records issued
 * before signing existed never carried the field, so excluding it leaves every
 * one of their hashes unchanged.
 */
export function fixRecordHash(record: Omit<VerifiedFixRecord, 'recordHash'> | VerifiedFixRecord): string {
  const { recordHash: _ignored, signatures: _signatures, ...rest } = record as VerifiedFixRecord;
  return sha256(canonicalJSON(rest));
}

export type FixRecordVerification = {
  ok: boolean;
  reasons: string[];
  record?: VerifiedFixRecord;
  /** One entry per signature the record carries; empty for an unsigned record. */
  signatures?: FixRecordSignatureCheck[];
};

export type FixRecordVerifyOptions = {
  /**
   * Keys the reader accepts. Naming any makes a trusted signature required:
   * a reader who says whose word it takes has said an unsigned record, or one
   * signed only by somebody else, is not enough.
   */
  trustedKeys?: TrustedKey[];
};

/**
 * Re-derive a record offline.
 *
 * Needs no workspace, no network, and no Dvalin state — that is the property
 * that lets a reviewer who trusts none of the above check the record anyway.
 * It answers "is this record internally sound and unmodified", not "is the
 * repair still good"; re-running the scanners is a separate, explicit step.
 */
export function verifyFixRecord(value: unknown, options: FixRecordVerifyOptions = {}): FixRecordVerification {
  if (!isFixRecordShape(value)) {
    return { ok: false, reasons: ['Not a Dvalin fix record, or written by an unsupported schema version.'] };
  }
  const record = value;
  const reasons: string[] = [];

  const expected = fixRecordHash(record);
  if (expected !== record.recordHash) {
    reasons.push(`recordHash mismatch: the record has been modified since it was issued (expected ${expected}, found ${record.recordHash})`);
  }

  // The verdict is derived, so a record whose stored verdict disagrees with its
  // own evidence has been edited in a way the hash alone would catch only if
  // the hash were left stale. Recomputing it closes that door.
  //
  // Under the rules of the record's own schema version, never the newest ones:
  // a v1 record re-derives to what v1 said, permanently.
  const derived = deriveFixVerdict(record);
  if (derived.verified !== record.verdict.verified) {
    reasons.push(`verdict does not follow from the record's own evidence: stored ${record.verdict.verified}, derived ${derived.verified}`);
  }
  if (derived.outcome && record.outcome && derived.outcome !== record.outcome) {
    reasons.push(`outcome does not follow from the record's own evidence: stored ${record.outcome}, derived ${derived.outcome}`);
  }

  const expectedAssurance = record.checks.length ? 'scan-and-checks' : 'scan-only';
  if (record.assurance !== expectedAssurance) {
    reasons.push(`assurance says ${record.assurance} but the record carries ${record.checks.length} check(s)`);
  }

  // A signature that does not verify is a failure even when the reader trusts
  // nobody: it means the record was altered after signing, or someone attached
  // a signature they could not have made. Neither is a record to pass along.
  const trustedKeys = options.trustedKeys ?? [];
  const signatures = checkFixRecordSignatures(record, trustedKeys);
  for (const signature of signatures) {
    if (!signature.valid) reasons.push(`signature by ${signature.keyId} is invalid: ${signature.problem ?? 'does not verify'}`);
  }
  if (trustedKeys.length && !signatures.some(signature => signature.trusted)) {
    reasons.push(signatures.length
      ? 'no signature on this record is from a trusted key'
      : 'the record is unsigned, and a signature from a trusted key is required');
  }

  return { ok: reasons.length === 0, reasons, record, signatures };
}

/** One-line summary for a terminal or a pull-request comment. */
export function renderFixRecord(record: VerifiedFixRecord): string {
  const lines = [
    `Fix record ${record.recordHash.slice(0, 12)} · ${VERDICT_LABEL[fixRecordVerdict(record)]} · ${record.assurance}`,
    `  executor: ${record.executor} (recorded, not consulted)`,
    `  targets: ${record.before.targets.length} before · ${record.after.remainingTargets.length} remaining`,
    `  coverage: ${record.before.coverage.status} → ${record.after.coverage.status}`,
  ];
  if (hasRegression(record.schema)) {
    const introduced = record.after.introduced;
    lines.push(`  introduced: ${introduced === null || introduced === undefined ? 'not determined' : `${introduced.length}`}`
      + (record.gate ? ` (gate ${record.gate.threshold}/${record.gate.mode})` : ''));
    if (hasEvasion(record.schema)) {
      const evasion = record.after.evasion;
      lines.push(`  evasion: ${evasion === null || evasion === undefined ? 'not determined' : evasion.length ? evasion.map(entry => `${entry.kind} ${entry.path}${entry.line ? `:${entry.line}` : ''}`).join('; ') : 'none'}`);
    } else {
      lines.push('  note: issued under v2 rules — whether the change hid findings instead of fixing them was not evaluated');
    }
    if (record.outcome) lines.push(`  outcome: ${record.outcome}`);
  } else {
    // Not a caveat about this repair — a caveat about the rules it was judged
    // under. A reader comparing a v1 and a v2 record must not read them as
    // having answered the same question.
    lines.push('  note: issued under v1 rules — whether the repair introduced new findings was not evaluated');
  }
  if (!needsReproduction(record.schema) && !record.reproduction && record.before.targets.some(target => classifyTarget(target) === 'code')) {
    lines.push('  note: issued before v5 — a repair of code did not need a reproduction, and this record carries none');
  }
  for (const check of record.checks) {
    lines.push(`  ${check.passed ? '✓' : '✗'} ${check.kind}: ${check.command}${check.exitCode === null ? '' : ` (exit ${check.exitCode})`}${!check.passed && wasFailingBefore(check) ? ' — was already failing before the change' : ''}`);
  }
  if (record.reproduction) {
    const r = record.reproduction;
    lines.push(`  reproduction: ${r.status} · ${r.tests.map(test => test.path).join(', ')} (exit ${r.before.exitCode ?? '—'} before${r.after ? `, ${r.after.exitCode ?? '—'} after` : ''})`);
  }
  for (const proof of record.poc ?? []) {
    lines.push(`  proof of concept: ${proof.name} (${proof.sha256.slice(0, 12)}) · exit ${proof.before.exitCode ?? '—'} before, ${proof.after.exitCode ?? '—'} after (${POC_WORKED} = the attack works)`);
  }
  if (record.replay?.kept.length) {
    lines.push(`  original checks: ${record.replay.checks.map(check => `${check.passed ? '✓' : '✗'} ${check.command}`).join('; ') || 'none on the base commit'} (kept from the base commit: ${record.replay.kept.join(', ')})`);
  }
  for (const reason of record.verdict.reasons) lines.push(`  · ${reason}`);
  if (record.audit) lines.push(`  audit: run ${record.audit.runId} @ ${record.audit.headHash.slice(0, 12)}`);
  for (const signature of record.signatures ?? []) {
    lines.push(`  signed: ${signature.keyId.slice(0, 23)}… at ${signature.signedAt}`);
  }
  return lines.join('\n');
}

function isFixRecordShape(value: unknown): value is VerifiedFixRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (!SUPPORTED_FIX_RECORD_SCHEMAS.includes(record.schema as FixRecordSchema)) return false;
  if (hasRegression(record.schema)) {
    if (!isV2Shape(record)) return false;
  }
  if (record.schema === FIX_RECORD_SCHEMA_V3 && !isEvasionShape(record, EVASION_KINDS_V3)) return false;
  if (record.schema === FIX_RECORD_SCHEMA_V4 && !isEvasionShape(record, EVASION_KINDS)) return false;
  if (record.schema === FIX_RECORD_SCHEMA_V6 && !(isReplayShape(record.replay) && isPocShape(record.poc))) return false;
  if (needsReproduction(record.schema)
    && !(isEvasionShape(record, EVASION_KINDS) && isReproductionShape(record.reproduction))) return false;
  return typeof record.generatedAt === 'string'
    && isTool(record.tool)
    && (record.workflowId === undefined || typeof record.workflowId === 'string')
    && typeof record.projectId === 'string'
    && typeof record.recordHash === 'string'
    && (record.assurance === 'scan-only' || record.assurance === 'scan-and-checks')
    && FIX_EXECUTORS.includes(record.executor as FixExecutor)
    && Array.isArray(record.checks)
    && record.checks.every(isCheckEvidence)
    && isVerdict(record.verdict)
    && isScanSide(record.before, 'targets')
    && isScanSide(record.after, 'remainingTargets')
    // Present-but-malformed entries are reported by the signature check rather
    // than rejected here, so the reader learns which signature is broken.
    && (record.signatures === undefined || Array.isArray(record.signatures));
}

/**
 * The fields v2 adds, required because v2's rule cannot be re-derived without
 * them. A v2 record missing them is malformed, not merely undetermined — the
 * `null` that means "not determined" has to be written down deliberately.
 */
function isV2Shape(record: Record<string, unknown>): boolean {
  const after = record.after as Record<string, unknown> | undefined;
  if (!after) return false;
  const introduced = after.introduced;
  if (introduced !== null && (!Array.isArray(introduced) || !introduced.every(isFindingSnapshot))) return false;

  const gate = record.gate as Record<string, unknown> | undefined;
  if (!gate) return false;
  const thresholdOk = gate.threshold === 'none'
    || SECURITY_SEVERITIES.includes(gate.threshold as typeof SECURITY_SEVERITIES[number]);
  if (!thresholdOk) return false;
  if (gate.mode !== 'all' && gate.mode !== 'new') return false;

  return record.outcome === undefined || FIX_RECORD_OUTCOMES.includes(record.outcome as FixRecordOutcome);
}

/**
 * v3 and v4 add `after.evasion`, required for the same reason `introduced` is
 * in v2, and differ only in which kinds the field may name.
 */
function isEvasionShape(record: Record<string, unknown>, kinds: ReadonlyArray<FixRecordEvasionKind>): boolean {
  const evasion = (record.after as Record<string, unknown> | undefined)?.evasion;
  if (evasion === null) return true;
  return Array.isArray(evasion) && evasion.every(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const value = entry as Record<string, unknown>;
    return kinds.includes(value.kind as FixRecordEvasionKind) && typeof value.path === 'string';
  });
}

/** Checked from v5 on, where the verdict reads it. Absent is well-formed; it just does not verify code. */
function isReproductionShape(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const reproduction = value as Record<string, unknown>;
  const isRun = (run: unknown): boolean => {
    const exitCode = (run as { exitCode?: unknown } | null | undefined)?.exitCode;
    return exitCode === null || typeof exitCode === 'number';
  };
  return (reproduction.status === 'reproduced' || reproduction.status === 'failed-before-fix')
    && typeof reproduction.command === 'string'
    && Array.isArray(reproduction.tests)
    && reproduction.tests.every(test => typeof test?.path === 'string' && (test.sha256 === null || typeof test.sha256 === 'string'))
    && isRun(reproduction.before)
    && (reproduction.after === undefined || isRun(reproduction.after));
}

/** Required in v6, `null` included: leaving the field out is not a way to say "not determined". */
function isReplayShape(value: unknown): boolean {
  if (value === null) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const replay = value as Record<string, unknown>;
  const strings = (list: unknown) => Array.isArray(list) && list.every(item => typeof item === 'string');
  return strings(replay.kept)
    && Array.isArray(replay.checks)
    && replay.checks.every(check => {
      if (!check || typeof check !== 'object') return false;
      const { kind, command, exitCode, passed, tests, before } = check as Record<string, unknown>;
      const isExit = (code: unknown) => code === null || typeof code === 'number';
      return typeof kind === 'string' && typeof command === 'string' && isExit(exitCode) && typeof passed === 'boolean'
        && (tests === undefined || strings(tests))
        && (before === undefined || isExit((before as { exitCode?: unknown } | null)?.exitCode));
    });
}

/** An empty list is malformed: a verifier given nothing leaves the field out. */
function isPocShape(value: unknown): boolean {
  if (value === undefined) return true;
  const isExit = (run: unknown) => {
    const code = (run as { exitCode?: unknown } | null | undefined)?.exitCode;
    return code === null || typeof code === 'number';
  };
  return Array.isArray(value) && value.length > 0 && value.every(proof =>
    proof && typeof proof === 'object' && typeof proof.name === 'string' && typeof proof.sha256 === 'string' && isExit(proof.before) && isExit(proof.after));
}

function isVerdict(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const verdict = value as Record<string, unknown>;
  return typeof verdict.verified === 'boolean'
    && Array.isArray(verdict.reasons)
    && verdict.reasons.every(reason => typeof reason === 'string');
}

function isTool(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const tool = value as Record<string, unknown>;
  return tool.name === 'dvalincode' && typeof tool.version === 'string';
}

function isCheckEvidence(value: unknown): value is SecurityCheckEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const check = value as Record<string, unknown>;
  return typeof check.kind === 'string'
    && typeof check.command === 'string'
    && (check.exitCode === null || typeof check.exitCode === 'number')
    && typeof check.passed === 'boolean'
    && (check.before === undefined || typeof (check.before as { exitCode?: unknown } | null)?.exitCode === 'number');
}

function isFindingSnapshot(value: unknown): value is SecurityFindingSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const finding = value as Record<string, unknown>;
  return typeof finding.fingerprint === 'string'
    && typeof finding.targetFingerprint === 'string'
    && typeof finding.findingId === 'string'
    && typeof finding.source === 'string'
    && typeof finding.ruleId === 'string'
    && ['error', 'warning', 'note', 'none'].includes(String(finding.severity))
    && typeof finding.message === 'string'
    && typeof finding.path === 'string'
    && Array.isArray(finding.tags)
    && finding.tags.every(tag => typeof tag === 'string');
}

function isScanSide(value: unknown, findingsKey: 'targets' | 'remainingTargets'): boolean {
  if (!value || typeof value !== 'object') return false;
  const side = value as Record<string, unknown>;
  const coverage = side.coverage as Record<string, unknown> | undefined;
  return typeof side.scanId === 'string'
    && typeof side.completedAt === 'string'
    && !!coverage
    && SECURITY_COVERAGE_STATUSES.includes(coverage.status as SecurityCoverage['status'])
    && Array.isArray(side[findingsKey])
    && side[findingsKey].every(isFindingSnapshot);
}
