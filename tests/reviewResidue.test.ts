import { describe, expect, it } from 'vitest';
import type { Change } from '../src/review/change.js';
import { parseLcov } from '../src/review/lcov.js';
import { buildResidue, toRanges, type CoverageSource } from '../src/review/residue.js';

const ROOT = '/work/repo';

function change(overrides: Partial<Change> = {}): Change {
  return {
    baseRef: 'HEAD',
    files: [{ path: 'src/app.ts', status: 'modified', added: 4, removed: 0, binary: false, untracked: false }],
    hunks: 1,
    addedLines: new Map([
      ['src/app.ts', [3, 4, 5, 9].map(line => ({ line, text: `line ${line}` }))],
    ]),
    removedLines: new Map(),
    ...overrides,
  };
}

const observed = (over: Partial<Extract<CoverageSource, { kind: 'observed' }>> = {}): CoverageSource => ({
  kind: 'observed',
  command: 'npm run coverage',
  exitCode: 0,
  passed: true,
  lcov: 'coverage/lcov.info',
  mapping: 'read',
  files: 1,
  lines: 3,
  ...over,
});

describe('lcov parsing', () => {
  it('keeps only lines that ran, and places them in the workspace', () => {
    const text = [
      'TN:',
      `SF:${ROOT}/src/app.ts`,
      'DA:3,1',
      'DA:4,0',
      'DA:5,12',
      'BRDA:5,0,0,1',
      'end_of_record',
      'SF:src/other.ts',
      'DA:1,2',
      'end_of_record',
    ].join('\n');

    const parsed = parseLcov(text, ROOT);

    expect([...(parsed.coverage.get('src/app.ts') ?? [])]).toEqual([3, 5]);
    expect([...(parsed.coverage.get('src/other.ts') ?? [])]).toEqual([1]);
    expect(parsed.outsideWorkspace).toBe(0);
  });

  it('drops a file outside the workspace and a file whose every line reported zero hits', () => {
    const text = ['SF:/elsewhere/lib.ts', 'DA:1,5', 'end_of_record', `SF:${ROOT}/src/cold.ts`, 'DA:1,0', 'end_of_record'].join('\n');

    const parsed = parseLcov(text, ROOT);

    expect(parsed.coverage.has('src/cold.ts')).toBe(false);
    expect(parsed.coverage.size).toBe(0);
    expect(parsed.outsideWorkspace).toBe(1);
  });
});

describe('line ranges', () => {
  it('groups contiguous lines and keeps gaps apart', () => {
    expect(toRanges([3, 4, 5, 9])).toEqual([[3, 5], [9, 9]]);
    expect(toRanges([7, 7, 6])).toEqual([[6, 7]]);
    expect(toRanges([])).toEqual([]);
  });
});

describe('residue', () => {
  it('counts every changed line as residue when no mapping was produced', () => {
    const residue = buildResidue({ change: change(), coverage: { kind: 'none' }, notDetermined: [] });

    expect(residue.residueLines).toBe(4);
    expect(residue.changedLines).toBe(4);
    expect(residue.entries[0]).toMatchObject({ path: 'src/app.ts', ranges: [[3, 5], [9, 9]] });
    expect(residue.status).toBe('partial');
    expect(residue.reasons.join(' ')).toContain('no line-level mapping');
  });

  it('credits the lines a passing coverage run exercised', () => {
    const residue = buildResidue({
      change: change(),
      coverage: observed(),
      executed: new Map([['src/app.ts', new Set([3, 4, 5])]]),
      notDetermined: [],
    });

    expect(residue.residueLines).toBe(1);
    expect(residue.entries[0]!.ranges).toEqual([[9, 9]]);
    expect(residue.status).toBe('complete');
    expect(residue.reasons).toEqual([]);
  });

  it('credits nothing from a coverage command that did not pass', () => {
    const residue = buildResidue({
      change: change(),
      coverage: observed({ exitCode: 1, passed: false }),
      executed: new Map([['src/app.ts', new Set([3, 4, 5, 9])]]),
      notDetermined: [],
    });

    expect(residue.residueLines).toBe(4);
    expect(residue.reasons.join(' ')).toContain('did not pass (exit 1)');
  });

  it('credits nothing when the command passed but wrote no mapping', () => {
    const residue = buildResidue({
      change: change(),
      coverage: observed({ mapping: 'missing', files: 0, lines: 0 }),
      notDetermined: [],
    });

    expect(residue.residueLines).toBe(4);
    expect(residue.reasons.join(' ')).toContain('wrote no mapping at coverage/lcov.info');
  });

  it('reports a mapping it did not produce and credits none of it', () => {
    const residue = buildResidue({
      change: change(),
      coverage: { kind: 'claimed', from: 'coverage/lcov.info', files: 1, lines: 4 },
      executed: new Map([['src/app.ts', new Set([3, 4, 5, 9])]]),
      notDetermined: [],
    });

    expect(residue.residueLines).toBe(4);
    expect(residue.reasons.join(' ')).toContain('not credited: this verifier did not run it');
  });

  it('is partial whenever a class returned no result', () => {
    const residue = buildResidue({
      change: change(),
      coverage: observed(),
      executed: new Map([['src/app.ts', new Set([3, 4, 5, 9])]]),
      notDetermined: ['invariants'],
    });

    expect(residue.residueLines).toBe(0);
    expect(residue.status).toBe('partial');
    expect(residue.reasons.join(' ')).toContain('classes not determined: invariants');
  });

  it('is unknown when the coverage command produced no exit code at all', () => {
    const residue = buildResidue({
      change: change(),
      coverage: observed({ exitCode: null, passed: false }),
      notDetermined: [],
    });

    expect(residue.status).toBe('unknown');
  });

  it('marks a deleted or binary file as having no new side to examine', () => {
    const residue = buildResidue({
      change: change({
        files: [
          { path: 'src/gone.ts', status: 'deleted', added: 0, removed: 12, binary: false, untracked: false },
          { path: 'assets/logo.png', status: 'modified', added: 0, removed: 0, binary: true, untracked: false },
        ],
        addedLines: new Map(),
      }),
      coverage: { kind: 'none' },
      notDetermined: [],
    });

    expect(residue.entries).toEqual([
      { path: 'assets/logo.png', ranges: [], lines: 0, removedLines: 0, unaddressable: 'binary' },
      { path: 'src/gone.ts', ranges: [], lines: 0, removedLines: 12, unaddressable: 'deleted' },
    ]);
    expect(residue.removedLines).toBe(12);
    expect(residue.reasons.join(' ')).toContain('12 removed line(s) have no new-side location');
  });

  it('hashes the regions, so the same residue binds to the same attestation and a different one does not', () => {
    const first = buildResidue({ change: change(), coverage: { kind: 'none' }, notDetermined: [] });
    const same = buildResidue({ change: change(), coverage: { kind: 'none' }, notDetermined: ['invariants'] });
    const different = buildResidue({
      change: change(),
      coverage: observed(),
      executed: new Map([['src/app.ts', new Set([3])]]),
      notDetermined: [],
    });

    expect(same.hash).toBe(first.hash);
    expect(different.hash).not.toBe(first.hash);
  });
});
