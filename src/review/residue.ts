import { canonicalJSON, sha256 } from '../audit/hash.js';
import type { Change } from './change.js';
import type { LineCoverage } from './lcov.js';

/**
 * Where a line-level mapping came from, and whether this verifier produced it.
 *
 * `observed` is a command this verifier started, whose exit code it read. A
 * mapping handed to it — a coverage file already in the workspace — is
 * `claimed`: the change under review could have written it, so it is reported
 * and never credited. Crediting it would make residue depend on a file the
 * change controls, which is the one dependency the arrangement exists to avoid.
 */
export type CoverageSource =
  | { kind: 'none' }
  | {
      kind: 'observed';
      command: string;
      exitCode: number | null;
      passed: boolean;
      /** Where the mapping was expected, and whether it was there. */
      lcov: string;
      mapping: 'read' | 'missing';
      files: number;
      lines: number;
    }
  | { kind: 'claimed'; from: string; files: number; lines: number };

export type ResidueEntry = {
  path: string;
  /** Contiguous new-side line ranges nothing exercised, inclusive. */
  ranges: Array<[number, number]>;
  /** New-side lines across those ranges. */
  lines: number;
  /** Lines this change removed here. Nothing can exercise a line that is gone. */
  removedLines: number;
  /** Why the file has no line detail: its content is not addressable on the new side. */
  unaddressable?: 'deleted' | 'binary';
};

export type Residue = {
  /** §ID-22. `complete` requires every class evaluated and every region mapped. */
  status: 'complete' | 'partial' | 'unknown';
  reasons: string[];
  entries: ResidueEntry[];
  changedLines: number;
  residueLines: number;
  removedLines: number;
  coverage: CoverageSource;
  /** SHA-256 over the canonical JSON of the entries, for an attestation to name (§ID-23). */
  hash: string;
};

export type ResidueInput = {
  change: Change;
  coverage: CoverageSource;
  /** The mapping itself, when there is one to credit. */
  executed?: LineCoverage;
  /** Classes that returned no result (§ID-18); any of them makes residue partial. */
  notDetermined: readonly string[];
};

/**
 * The changed regions nothing examined.
 *
 * Only a mapping this verifier observed reduces residue. The deviation classes
 * do not: scope and magnitude decide questions about paths and counts, and test
 * integrity asks one question about one kind of line. Treating any of them as
 * having examined a line would hand a reviewer a smaller residue than the
 * evidence supports, and §ID-24 exists because that error is the comfortable
 * one. Under-crediting is the safe direction: it sends a person to read
 * something a machine had in fact already checked.
 */
export function buildResidue(input: ResidueInput): Residue {
  const { change } = input;
  const credited = isCredited(input.coverage) ? input.executed : undefined;
  const entries: ResidueEntry[] = [];
  let changedLines = 0;
  let removedTotal = 0;

  for (const file of [...change.files].sort((left, right) => left.path.localeCompare(right.path))) {
    const removedLines = change.removedLines.get(file.previousPath ?? file.path)?.length ?? file.removed;
    removedTotal += removedLines;

    if (file.status === 'deleted' || file.binary) {
      entries.push({
        path: file.path,
        ranges: [],
        lines: 0,
        removedLines,
        unaddressable: file.status === 'deleted' ? 'deleted' : 'binary',
      });
      continue;
    }

    const added = (change.addedLines.get(file.path) ?? []).map(entry => entry.line);
    changedLines += added.length;
    const covered = credited?.get(file.path);
    const uncovered = covered ? added.filter(line => !covered.has(line)) : added;
    if (!uncovered.length && !removedLines) continue;

    const ranges = toRanges(uncovered);
    entries.push({ path: file.path, ranges, lines: uncovered.length, removedLines });
  }

  const residueLines = entries.reduce((total, entry) => total + entry.lines, 0);
  const reasons = buildReasons(input, residueLines, changedLines, removedTotal);
  return {
    status: deriveStatus(input, reasons),
    reasons,
    entries,
    changedLines,
    residueLines,
    removedLines: removedTotal,
    coverage: input.coverage,
    hash: sha256(canonicalJSON(entries)),
  };
}

/** Only a mapping this verifier produced, from a check that passed, reduces residue. */
export function isCredited(coverage: CoverageSource): boolean {
  return coverage.kind === 'observed' && coverage.passed && coverage.mapping === 'read';
}

function deriveStatus(input: ResidueInput, reasons: string[]): Residue['status'] {
  if (input.coverage.kind === 'observed' && input.coverage.exitCode === null) return 'unknown';
  return reasons.length ? 'partial' : 'complete';
}

function buildReasons(input: ResidueInput, residueLines: number, changedLines: number, removedLines: number): string[] {
  const reasons: string[] = [];
  if (input.notDetermined.length) {
    reasons.push(`classes not determined: ${input.notDetermined.join(', ')} — the lines they would have examined are residue`);
  }
  switch (input.coverage.kind) {
    case 'none':
      reasons.push('no line-level mapping was produced: every changed line is residue');
      break;
    case 'claimed':
      reasons.push(
        `a coverage mapping from ${input.coverage.from} (${input.coverage.lines} line(s) in ${input.coverage.files} file(s)) was read but not credited: this verifier did not run it`,
      );
      break;
    case 'observed':
      if (!input.coverage.passed) {
        reasons.push(
          `the coverage command did not pass (exit ${input.coverage.exitCode ?? 'none'}): its mapping is not credited, because a line a failing run touched was not shown to behave`,
        );
      } else if (input.coverage.mapping === 'missing') {
        reasons.push(`the coverage command passed but wrote no mapping at ${input.coverage.lcov}: nothing could be credited`);
      }
      break;
  }
  if (removedLines) {
    reasons.push(`${removedLines} removed line(s) have no new-side location, so no mapping can cover them`);
  }
  if (changedLines && residueLines === changedLines && isCredited(input.coverage)) {
    reasons.push('the mapping credited none of the changed lines');
  }
  return reasons;
}

/** `[3,4,5,9]` → `[[3,5],[9,9]]`. Ranges read like a diff; a list of line numbers does not. */
export function toRanges(lines: number[]): Array<[number, number]> {
  const sorted = [...new Set(lines)].sort((left, right) => left - right);
  const ranges: Array<[number, number]> = [];
  for (const line of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && line === last[1] + 1) last[1] = line;
    else ranges.push([line, line]);
  }
  return ranges;
}
