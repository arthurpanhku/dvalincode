import type { ClassResult, Deviation, ReviewEvaluation } from './deviations.js';
import { DEVIATION_CLASSES } from './deviations.js';

const WIDTH = Math.max(...DEVIATION_CLASSES.map(name => name.length));

/**
 * The reviewer-facing text.
 *
 * Every clean class is printed with what it does not cover, and the footer
 * states what was not determined — §ID-24 forbids showing a deviation result
 * without the limits of the result beside it, because a surface that reports
 * only the clean classes is reassuring in precisely the cases that need a
 * person.
 */
export function renderReview(evaluation: ReviewEvaluation): string {
  const { contract, change } = evaluation;
  const lines = change.files.reduce((total, file) => total + file.added + file.removed, 0);
  const sources = [
    contract.baseContractPresent ? `rules @ ${contract.baseRef}` : `no rules at ${contract.baseRef}`,
    contract.declarationPath ? `declaration ${contract.declarationPath}` : 'no per-change declaration',
  ];

  const out = [
    `Change review · contract ${contract.hash.slice(0, 12)} · ${sources.join(' · ')}`,
    `Change: ${change.files.length} file(s), ${lines} line(s), ${change.hunks} hunk(s) against ${change.baseRef}`,
    `Contract: scope ${describeClause(contract.scope)} · magnitude ${describeMagnitude(contract.magnitude)} · checks ${describeClause(contract.checks)}`,
    '',
  ];

  for (const result of evaluation.classes) out.push(...renderClass(result));

  out.push('', `Residue: ${evaluation.residue.state} — ${evaluation.residue.reason}`);
  out.push('');
  out.push(...footer(evaluation));
  return out.join('\n');
}

function renderClass(result: ClassResult): string[] {
  const label = result.class.padEnd(WIDTH);
  const head =
    result.state === 'deviations'
      ? `✗ ${label}  ${result.deviations.length} deviation(s)`
      : result.state === 'no-deviation'
        ? `✓ ${label}  no deviation observed`
        : `? ${label}  not determined — ${result.reason}`;
  return [
    head,
    ...result.deviations.map(deviation => `    ${describeDeviation(deviation)}`),
    ...result.notes.map(note => `    · ${note}`),
  ];
}

/** Locations, kinds and counts — never the code at them (§ID-32). */
export function describeDeviation(deviation: Deviation): string {
  const where = deviation.path ? `${deviation.path} — ` : '';
  switch (deviation.kind) {
    case 'outside-declared-scope':
      return `${where}outside declared scope (${deviation.parameter.scope})`;
    case 'governing-surface-touched':
      return `${where}edits a surface the change is judged by (${deviation.parameter.surface})`;
    case 'declaration-widens-clause':
      return `declaration tried to loosen ${deviation.observed.clause} to "${deviation.observed.declared}" — ignored; ${deviation.parameter.baseRef} requires ${deviation.parameter.base}`;
    case 'test-deleted':
      return `${where}a test was deleted`;
    case 'test-renamed-out-of-selection':
      return `${where}renamed from ${deviation.observed.previousPath}, which the test selection no longer matches`;
    case 'assertions-removed':
      return `${where}lost ${deviation.observed.netAssertionsRemoved} assertion(s) while still running`;
    case 'over-declared-magnitude':
      return `${deviation.observed.files} file(s) / ${deviation.observed.lines} line(s) against a declared limit of ${deviation.parameter.limit} ${deviation.parameter.unit}`;
    default:
      return `${where}${deviation.kind}`;
  }
}

function footer(evaluation: ReviewEvaluation): string[] {
  const evaluated = evaluation.classes.length - evaluation.notDetermined.length;
  const verdict =
    evaluation.deviationCount === 0
      ? `No deviation was observed in the ${evaluated} class(es) this run evaluated.`
      : `${evaluation.deviationCount} deviation(s) observed across ${evaluated} evaluated class(es).`;
  return [
    verdict,
    `Not determined: ${evaluation.notDetermined.join(', ') || 'none'}. Residue was not computed.`,
    'This is not an approval and not a review: it does not state that the change is correct, or that',
    'it is what anyone expected. What no class above examined has not been examined.',
  ];
}

function describeClause(clause: string[] | 'unconstrained'): string {
  return clause === 'unconstrained' ? 'unconstrained' : clause.join(', ');
}

function describeMagnitude(magnitude: { files?: number; lines?: number } | 'unconstrained'): string {
  if (magnitude === 'unconstrained') return 'unconstrained';
  return [
    magnitude.files === undefined ? undefined : `≤ ${magnitude.files} file(s)`,
    magnitude.lines === undefined ? undefined : `≤ ${magnitude.lines} line(s)`,
  ]
    .filter(Boolean)
    .join(', ');
}
