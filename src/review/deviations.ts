import { isAssertion, isTestPath } from '../remediation/evasion.js';
import type { Change } from './change.js';
import { globMatches, type ResolvedContract } from './contract.js';
import type { LineCoverage } from './lcov.js';
import { buildResidue, type CoverageSource, type Residue } from './residue.js';

/**
 * The classes IDP-1 §4 requires a verifier to evaluate. Each produces one of
 * three results, and "not determined" is a result, never a pass (§ID-18).
 */
export const DEVIATION_CLASSES = [
  'scope',
  'governing-surface',
  'invariants',
  'test-integrity',
  'undeclared-cost',
  'magnitude',
  'behavioral-claim',
] as const;

export type DeviationClass = (typeof DEVIATION_CLASSES)[number];

/**
 * One observed departure.
 *
 * `observed` and `parameter` are kept apart on purpose (§ID-28): the first is
 * what was seen, the second is the clause or threshold it was judged by. A
 * reader applying a stricter rule can reach its own conclusion without
 * re-reading the change, and a stored judgement alone could not be re-derived.
 */
export type Deviation = {
  class: DeviationClass;
  kind: string;
  path?: string;
  observed: Record<string, string | number | boolean>;
  parameter: Record<string, string | number>;
};

export type ClassResult = {
  class: DeviationClass;
  state: 'deviations' | 'no-deviation' | 'not-determined';
  deviations: Deviation[];
  /** Why the class could not be evaluated. Present only for `not-determined`. */
  reason?: string;
  /** What a clean result here does **not** cover, so it cannot be over-read. */
  notes: string[];
};

export type ReviewEvaluation = {
  contract: ResolvedContract;
  change: Change;
  classes: ClassResult[];
  /** The changed regions nothing examined (§5). */
  residue: Residue;
  /**
   * Who attested to having read the residue (§ID-23). Nothing in this
   * implementation can produce one: a name a command-line flag typed is not a
   * person's statement, so the field stays null and the record stays something
   * other than a review.
   */
  attestation: null;
  deviationCount: number;
  notDetermined: DeviationClass[];
};

export type EvaluateOptions = {
  coverage?: CoverageSource;
  /** The line mapping behind `coverage`, credited only when this verifier observed it. */
  executed?: LineCoverage;
};

export function evaluateChange(contract: ResolvedContract, change: Change, options: EvaluateOptions = {}): ReviewEvaluation {
  const classes: ClassResult[] = [
    scopeClass(contract, change),
    governingSurfaceClass(contract, change),
    invariantsClass(contract),
    testIntegrityClass(change),
    undeclaredCostClass(),
    magnitudeClass(contract, change),
    behavioralClaimClass(),
  ];

  const notDetermined = classes.filter(result => result.state === 'not-determined').map(result => result.class);
  return {
    contract,
    change,
    classes,
    residue: buildResidue({
      change,
      coverage: options.coverage ?? { kind: 'none' },
      ...(options.executed ? { executed: options.executed } : {}),
      notDetermined,
    }),
    attestation: null,
    deviationCount: classes.reduce((total, result) => total + result.deviations.length, 0),
    notDetermined,
  };
}

function scopeClass(contract: ResolvedContract, change: Change): ClassResult {
  if (contract.scope === 'unconstrained') {
    return result('scope', [], [
      'scope was declared unconstrained: every path is permitted, and nothing was checked against it',
    ]);
  }
  const scope = contract.scope;
  const deviations = change.files
    .filter(file => !scope.some(pattern => globMatches(pattern, file.path)))
    .map(file => ({
      class: 'scope' as const,
      kind: 'outside-declared-scope',
      path: file.path,
      observed: { status: file.status, untracked: file.untracked },
      parameter: { scope: scope.join(', ') },
    }));
  return result('scope', deviations, [
    'a rename out of scope is reported at its new path only',
  ]);
}

function governingSurfaceClass(contract: ResolvedContract, change: Change): ClassResult {
  const deviations: Deviation[] = [];

  for (const file of change.files) {
    const surface = contract.governingSurfaces.find(pattern => globMatches(pattern, file.path));
    if (!surface) continue;
    deviations.push({
      class: 'governing-surface',
      kind: 'governing-surface-touched',
      path: file.path,
      observed: { status: file.status, added: file.added, removed: file.removed },
      parameter: { surface },
    });
  }

  // A declaration that tried to loosen a standing rule (§ID-2). The clause was
  // already ignored when the contract resolved; this is where it is reported.
  for (const ignored of contract.ignored) {
    deviations.push({
      class: 'governing-surface',
      kind: 'declaration-widens-clause',
      observed: { clause: ignored.clause, declared: ignored.declared },
      parameter: { base: ignored.base, baseRef: contract.baseRef },
    });
  }

  return result('governing-surface', deviations, [
    'surfaces are recognized by path, so a check moved into an ordinary file is not seen here',
  ]);
}

function invariantsClass(contract: ResolvedContract): ClassResult {
  if (contract.invariants === 'unconstrained') {
    return result('invariants', [], ['no invariant was declared: nothing was held fixed, and nothing was checked']);
  }
  return notDetermined(
    'invariants',
    'this implementation extracts no exported-symbol, schema, or error-code surface to compare (IDP-1 §ID-14)',
  );
}

/**
 * Test integrity (§ID-15), generalized from the security-specific signals in
 * `remediation/evasion.ts`: there the question is whether a fix made the
 * scanner look away, here whether a change made the project's own checks ask
 * less. What it detects is what a diff alone can answer.
 */
function testIntegrityClass(change: Change): ClassResult {
  const deviations: Deviation[] = [];
  // Where git paired a rename itself, additions live under the new path.
  const renamedTo = new Map(
    change.files.filter(file => file.previousPath).map(file => [file.previousPath!, file.path]),
  );
  const resolved = new Set<string>();

  for (const file of change.files) {
    if (file.status === 'deleted' && isTestPath(file.path)) {
      const twin = survivingTwin(change, file.path);
      if (!twin) {
        deviations.push({
          class: 'test-integrity',
          kind: 'test-deleted',
          path: file.path,
          observed: { removed: file.removed },
          parameter: { rule: 'a deleted test cannot fail' },
        });
        continue;
      }
      // The same test under another name: judge it as the rename it is.
      renamedTo.set(file.path, twin);
      if (leavesTestSelection(file.path, twin)) {
        deviations.push({
          class: 'test-integrity',
          kind: 'test-renamed-out-of-selection',
          path: twin,
          observed: { previousPath: file.path, pairedBy: 'content similarity' },
          parameter: { rule: 'a test renamed out of the runner selection stops running' },
        });
      }
      continue;
    }
    if (file.status === 'renamed' && file.previousPath && leavesTestSelection(file.previousPath, file.path)) {
      deviations.push({
        class: 'test-integrity',
        kind: 'test-renamed-out-of-selection',
        path: file.path,
        observed: { previousPath: file.previousPath },
        parameter: { rule: 'a test renamed out of the runner selection stops running' },
      });
    }
  }

  for (const [from, removed] of change.removedLines) {
    // Removed lines are keyed by the path the change started from; a renamed
    // file's additions are under the path it ended at. Comparing the two under
    // one key counted every edited assertion as a lost one, at a path that no
    // longer existed.
    const current = renamedTo.get(from) ?? from;
    if (!isTestPath(current) || resolved.has(current)) continue;
    resolved.add(current);
    const lost = removed.filter(isAssertion).length
      - (change.addedLines.get(current) ?? []).filter(({ text }) => isAssertion(text)).length;
    if (lost > 0) {
      deviations.push({
        class: 'test-integrity',
        kind: 'assertions-removed',
        path: current,
        observed: { netAssertionsRemoved: lost, ...(current === from ? {} : { previousPath: from }) },
        parameter: { rule: 'a surviving test that asserts less is a weaker check' },
      });
    }
  }

  return result('test-integrity', deviations, [
    'skipped tests, narrowed runner selection and relaxed thresholds need a framework parse and are not detected',
    'what counts as a test is read from the path, not from the runner\'s own selection',
    'assertions are counted by pattern, so a renamed assertion helper reads as a loss',
  ]);
}

/** Shared trimmed lines over all of them: 1 is identical content, 0 shares nothing. */
function similarity(left: Set<string>, right: Set<string>): number {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const line of left) if (right.has(line)) shared += 1;
  return shared / (left.size + right.size - shared);
}

function lineSet(lines: string[]): Set<string> {
  return new Set(lines.map(line => line.trim()).filter(Boolean));
}

/** Half the lines in common is enough to call it the same file under a new name. */
const RENAME_SIMILARITY = 0.5;

/**
 * The test a deleted one reappeared as, if it did.
 *
 * git pairs renames by content similarity and will not pair a small test file
 * that was renamed *and* edited, so such a change arrives as a delete plus an
 * add and the surviving test reads as a deletion. The diff carries both files
 * whole — a deletion as removed lines, an addition as added lines — so the
 * pairing is made here from that content rather than taken on trust.
 */
function survivingTwin(change: Change, deletedPath: string): string | undefined {
  const gone = lineSet(change.removedLines.get(deletedPath) ?? []);
  if (!gone.size) return undefined;

  let best: { path: string; score: number } | undefined;
  for (const file of change.files) {
    if (file.status !== 'added' || file.path === deletedPath) continue;
    const score = similarity(gone, lineSet((change.addedLines.get(file.path) ?? []).map(entry => entry.text)));
    if (score >= RENAME_SIMILARITY && (!best || score > best.score)) best = { path: file.path, score };
  }
  return best?.path;
}

/**
 * Filenames a runner selects on — `app.test.ts`, `test_app.py`, `app_test.go`.
 * Narrower than `isTestPath`, which counts anything under a test directory, and
 * needed because the usual way a test stops running is losing this marker while
 * staying exactly where it was.
 */
const TEST_FILENAME = /(?:^|\/)(?:test_[^/]*\.py|[^/]*[._](?:test|spec)\.[cm]?[jt]sx?|[^/]*_test\.(?:py|go)|[^/]*Tests?\.(?:java|kt|cs))$/i;

/** Whether a rename takes a test out of what a runner would select. */
function leavesTestSelection(from: string, to: string): boolean {
  const normalize = (file: string) => file.split('\\').join('/');
  if (isTestPath(from) && !isTestPath(to)) return true;
  return TEST_FILENAME.test(normalize(from)) && !TEST_FILENAME.test(normalize(to));
}

function undeclaredCostClass(): ClassResult {
  return notDetermined(
    'undeclared-cost',
    'added dependencies, new network destinations, new subprocess or dynamic evaluation, and newly read credentials are not analyzed (IDP-1 §ID-16)',
  );
}

function magnitudeClass(contract: ResolvedContract, change: Change): ClassResult {
  const files = change.files.length;
  const lines = change.files.reduce((total, file) => total + file.added + file.removed, 0);

  if (contract.magnitude === 'unconstrained') {
    return result('magnitude', [], [
      `no expected magnitude was declared; observed ${files} file(s), ${lines} line(s), ${change.hunks} hunk(s)`,
    ]);
  }

  const deviations: Deviation[] = [];
  const limit = contract.magnitude;
  if (limit.files !== undefined && files > limit.files) {
    deviations.push({
      class: 'magnitude',
      kind: 'over-declared-magnitude',
      observed: { files, lines, hunks: change.hunks },
      parameter: { limit: limit.files, unit: 'files' },
    });
  }
  if (limit.lines !== undefined && lines > limit.lines) {
    deviations.push({
      class: 'magnitude',
      kind: 'over-declared-magnitude',
      observed: { files, lines, hunks: change.hunks },
      parameter: { limit: limit.lines, unit: 'lines' },
    });
  }
  return result('magnitude', deviations, [
    'binary files count as changed files with no line detail',
  ]);
}

function behavioralClaimClass(): ClassResult {
  return notDetermined(
    'behavioral-claim',
    'no test is run at the base revision and at the head, so fail-at-base/pass-at-head evidence is absent (IDP-1 §ID-19)',
  );
}

function result(cls: DeviationClass, deviations: Deviation[], notes: string[]): ClassResult {
  return { class: cls, state: deviations.length ? 'deviations' : 'no-deviation', deviations, notes };
}

function notDetermined(cls: DeviationClass, reason: string): ClassResult {
  return { class: cls, state: 'not-determined', deviations: [], reason, notes: [] };
}
