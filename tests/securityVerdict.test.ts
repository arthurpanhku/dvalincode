import { describe, expect, it } from 'vitest';
import {
  VERDICTS,
  VERDICT_EXIT,
  VERDICT_LABEL,
  isVerdict,
  verdictOf,
} from '../src/security/verdict.js';
import { EXIT } from '../src/core/exitCodes.js';
import {
  buildFixRecord,
  fixRecordVerdict,
  type FixRecordGate,
  type FixRecordInput,
} from '../src/security/fixRecord.js';
import type { SecurityCoverage, SecurityFindingSnapshot } from '../src/security/contracts.js';
import { REPRODUCE_CHECK, REPRODUCTION } from './reproFixture.js';

const complete: SecurityCoverage = {
  status: 'complete',
  scanners: [{ id: 'builtin', status: 'completed' }],
  exclusions: [],
  deferred: [],
  notes: [],
};

const target: SecurityFindingSnapshot = {
  fingerprint: 'fp-1',
  targetFingerprint: 'tfp-1',
  findingId: 'one',
  source: 'Dvalin Local Scan',
  scanner: 'builtin',
  ruleId: 'dvalin/eval',
  severity: 'error',
  message: 'eval on user input',
  path: 'src/app.ts',
  startLine: 4,
  tags: [],
};

const introducedFinding: SecurityFindingSnapshot = {
  ...target,
  fingerprint: 'fp-2',
  targetFingerprint: 'tfp-2',
  findingId: 'two',
  ruleId: 'dvalin/sql-injection',
  message: 'string-built SQL',
  path: 'src/db.ts',
};

const gate: FixRecordGate = { threshold: 'high', mode: 'new' };

function input(overrides: Partial<FixRecordInput> = {}): FixRecordInput {
  return {
    projectId: 'abc123',
    executor: 'claude-code',
    before: { scanId: 'scan-a', completedAt: '2026-01-01T00:00:00Z', coverage: complete, targets: [target] },
    after: { scanId: 'scan-b', completedAt: '2026-01-01T00:10:00Z', coverage: complete, remainingTargets: [] },
    regression: { gate, introduced: [] },
    evasion: [],
    checks: [{ kind: 'test', command: 'npm test', exitCode: 0, passed: true }],
    generatedAt: '2026-01-01T00:11:00Z',
    version: '0.28.0',
    ...overrides,
  };
}

const reproduced: Partial<FixRecordInput> = {
  reproduction: REPRODUCTION,
  checks: [{ kind: 'test', command: 'npm test', exitCode: 0, passed: true }, REPRODUCE_CHECK],
};

describe('the shared verdict vocabulary', () => {
  it('has exactly three states, each with its own word and its own exit code', () => {
    expect([...VERDICTS]).toEqual(['verified', 'failed', 'not-determined']);
    expect(Object.values(VERDICT_LABEL)).toEqual(['VERIFIED', 'FAILED', 'NOT DETERMINED']);
    // The whole point of the third code: before it, a run that judged nothing
    // exited 0 and every `&& merge` in the world read that as a pass.
    const codes = Object.values(VERDICT_EXIT);
    expect(new Set(codes).size).toBe(3);
    expect(VERDICT_EXIT.verified).toBe(EXIT.ok);
    expect(VERDICT_EXIT.failed).toBe(EXIT.gateNotMet);
    expect(VERDICT_EXIT['not-determined']).toBe(EXIT.notDetermined);
    expect(VERDICT_EXIT['not-determined']).not.toBe(EXIT.ok);
  });

  it('lets a concrete negative outrank an absence of evidence', () => {
    expect(verdictOf({ verified: false, failed: true, undetermined: true })).toBe('failed');
    expect(verdictOf({ verified: false, failed: false, undetermined: true })).toBe('not-determined');
    expect(verdictOf({ verified: true, failed: false, undetermined: false })).toBe('verified');
    // Never silently passes: an unreachable combination resolves to the strict side.
    expect(verdictOf({ verified: false, failed: false, undetermined: false })).toBe('failed');
  });

  it('recognises its own values and nothing else', () => {
    expect(isVerdict('not-determined')).toBe(true);
    expect(isVerdict('NOT DETERMINED')).toBe(false);
    expect(isVerdict('confirmed')).toBe(false);
  });
});

describe('the verdict a fix record supports', () => {
  it('is verified when the targets are gone, nothing was introduced, the checks passed and code was reproduced', () => {
    expect(fixRecordVerdict(buildFixRecord(input(reproduced)))).toBe('verified');
    expect(fixRecordVerdict(buildFixRecord(input()))).toBe('not-determined');
  });

  it('is failed when something concrete went wrong', () => {
    expect(fixRecordVerdict(buildFixRecord(input({
      after: { scanId: 'scan-b', completedAt: '2026-01-01T00:10:00Z', coverage: complete, remainingTargets: [target] },
    })))).toBe('failed');

    expect(fixRecordVerdict(buildFixRecord(input({
      regression: { gate, introduced: [introducedFinding] },
    })))).toBe('failed');

    expect(fixRecordVerdict(buildFixRecord(input({
      evasion: [{ kind: 'test-deleted', path: 'tests/injection.test.ts' }],
    })))).toBe('failed');

    // The case `outcome` cannot express: a check ran, failed, and left no
    // target behind, so v2 files it as `unverifiable` — which is the word for
    // the opposite situation.
    const failedCheck = buildFixRecord(input({
      checks: [{ kind: 'test', command: 'npm test', exitCode: 1, passed: false }],
    }));
    expect(failedCheck.outcome).toBe('unverifiable');
    expect(fixRecordVerdict(failedCheck)).toBe('failed');
  });

  it('is not-determined when nothing could weigh the repair', () => {
    // No check could run at all.
    expect(fixRecordVerdict(buildFixRecord(input({ checks: [] })))).toBe('not-determined');
    // The verifying scan did not answer whether the repair added anything.
    expect(fixRecordVerdict(buildFixRecord(input({
      regression: { gate, introduced: null },
    })))).toBe('not-determined');
    // Nor whether the change hid a finding instead of fixing it.
    expect(fixRecordVerdict(buildFixRecord(input({ evasion: null })))).toBe('not-determined');
  });

  it('is not-determined when the record names no target to have repaired', () => {
    // The strongest word attached to the weakest evidence. Under the frozen
    // rules this record is `verified: true` — nothing remained, nothing was
    // introduced, the checks passed — and it verified no repair, because it
    // was never pointed at one.
    const targetless = buildFixRecord(input({
      before: { scanId: 'scan-a', completedAt: '2026-01-01T00:00:00Z', coverage: complete, targets: [] },
    }));
    expect(targetless.verdict.verified).toBe(true);
    expect(fixRecordVerdict(targetless)).toBe('not-determined');

    // Unless something concretely went wrong, which is still a finding about
    // the change whether or not it claimed a repair.
    const targetlessRegression = buildFixRecord(input({
      before: { scanId: 'scan-a', completedAt: '2026-01-01T00:00:00Z', coverage: complete, targets: [] },
      regression: { gate, introduced: [introducedFinding] },
    }));
    expect(fixRecordVerdict(targetlessRegression)).toBe('failed');
  });

  it('never calls a partial scan anything but what its evidence says', () => {
    // Partial coverage is a caveat, not a verdict — the rule this codebase
    // already applies, asserted here so the three-state mapping cannot drift
    // into failing or voiding a repair for it.
    const partial: SecurityCoverage = { ...complete, status: 'partial', deferred: ['Semgrep CE: missing'] };
    const record = buildFixRecord(input({
      ...reproduced,
      after: { scanId: 'scan-b', completedAt: '2026-01-01T00:10:00Z', coverage: partial, remainingTargets: [] },
    }));
    expect(fixRecordVerdict(record)).toBe('verified');
    expect(record.verdict.reasons.join(' ')).toContain('coverage is partial');
  });
});
