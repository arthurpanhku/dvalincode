import type { SecurityCoverage, SecurityGateResult } from './contracts.js';
import { deriveCoverage } from './contracts.js';
import type { DvalinScanSuiteResult } from '../remediation/scannerSuite.js';

/**
 * State the coverage next to the verdict, always. A gate result read without it
 * says more than the scan knows.
 */
export function renderCoverage(coverage: SecurityCoverage): string {
  const lines = [`Coverage: ${coverage.status}`];
  for (const entry of coverage.deferred) lines.push(`  · deferred: ${entry}`);
  for (const entry of coverage.exclusions) lines.push(`  · excluded: ${entry}`);
  for (const note of coverage.notes) lines.push(`  · ${note}`);
  return lines.join('\n');
}

/** `none` is an advisory policy, not a security pass. */
export function renderSecurityGate(gate: SecurityGateResult): string {
  const status = gate.threshold === 'none' ? 'ADVISORY' : gate.passed ? 'PASS' : 'FAIL';
  return `Gate: ${status} · ${gate.mode} findings · threshold ${gate.threshold}`;
}

/** One-screen summary of a scan suite: score, engines, counts, coverage, and the first findings. */
export function renderSecuritySuiteToolOutput(
  result: DvalinScanSuiteResult,
  coverage: SecurityCoverage = deriveCoverage(result),
): string {
  const scannerSummary = result.scanners
    .map(scanner => `${scanner.name}: ${scanner.status}${scanner.status === 'completed' ? ` (${scanner.findings})` : ''}`)
    .join(' · ');
  return [
    `Security health: ${result.score}/100 (${result.grade})`,
    scannerSummary,
    `Findings: ${result.findings.length} · Critical: ${result.metrics.critical} · High: ${result.metrics.high} · Medium: ${result.metrics.medium}`,
    renderCoverage(coverage),
    ...result.findings.slice(0, 20).map((finding, index) =>
      `${index + 1}. ${finding.ruleId} — ${finding.path}${finding.startLine ? `:${finding.startLine}` : ''}\n   ${finding.message}`),
    result.findings.length > 20 ? `… ${result.findings.length - 20} more findings persisted as remediation cases.` : '',
  ].filter(Boolean).join('\n');
}
