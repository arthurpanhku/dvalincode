import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs helper script, no type declarations
import {
  checkPin,
  collectPins,
  mostSpecific,
  parseTagList,
  pinsInSource,
  specificity,
  versionAbove,
} from '../scripts/verify-action-pins.mjs';

/**
 * scripts/verify-action-pins.mjs is the network half of the pinning invariant:
 * it asks upstream what each pinned digest actually is and fails when the
 * comment above it disagrees. CI runs it against the real github.com, so the
 * part that cannot be exercised here is the part that needs the network.
 *
 * What is covered here is the logic that decides *which* tag a digest is, which
 * is where this check would go quietly wrong. Two rules matter and neither is
 * obvious: annotated tags must be dereferenced through `^{}` while lightweight
 * tags have no such entry, and a digest usually carries both a floating major
 * (`v7`) and the release (`v7.1.0`), of which only the latter is a useful
 * answer. Get either wrong and the script reports confident nonsense.
 */
describe('reading git ls-remote output', () => {
  it('dereferences annotated tags to the commit a workflow would run', () => {
    // An annotated tag yields two lines: the tag object, then `^{}` for the
    // commit. Only the second is the commit the pin can match.
    const tags = parseTagList(
      [
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/tags/v2.6.0',
        'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\trefs/tags/v2.6.0^{}',
      ].join('\n'),
    );
    expect(tags.get('v2.6.0')).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  });

  it('takes lightweight tags at face value, since they have no ^{} entry', () => {
    const tags = parseTagList('cccccccccccccccccccccccccccccccccccccccc\trefs/tags/v7.1.0');
    expect(tags.get('v7.1.0')).toBe('cccccccccccccccccccccccccccccccccccccccc');
  });

  it('ignores refs that are not tags, and blank trailing lines', () => {
    const tags = parseTagList(
      [
        'dddddddddddddddddddddddddddddddddddddddd\trefs/heads/main',
        'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\trefs/tags/v1.0.0',
        '',
      ].join('\n'),
    );
    expect([...tags.keys()]).toEqual(['v1.0.0']);
  });
});

describe('choosing which tag a digest is', () => {
  it('prefers the release over the floating major on the same commit', () => {
    // actions/setup-node moves `v7` onto each v7.x release, so a digest matches
    // both. Reporting "v7" would be true and useless; the comment names v7.1.0.
    expect(mostSpecific(['v7', 'v7.1.0'])).toBe('v7.1.0');
    expect(mostSpecific(['v8', 'v8.0.2'])).toBe('v8.0.2');
  });

  it('prefers the higher version when two releases share a commit', () => {
    expect(mostSpecific(['v4.39.4', 'v4.39.5'])).toBe('v4.39.5');
    expect(mostSpecific(['v2.9.0', 'v2.10.0'])).toBe('v2.10.0');
  });

  it('orders by component count before version numbers', () => {
    expect(specificity('v7')[0]).toBeLessThan(specificity('v7.0.0')[0]);
  });

  it('is independent of the order tags arrive in', () => {
    expect(mostSpecific(['v7.1.0', 'v7'])).toBe('v7.1.0');
    expect(mostSpecific(['v7', 'v7.1.0'])).toBe('v7.1.0');
  });
});

describe('finding the version comment above a pin', () => {
  const lines = [
    '      - name: Upload SARIF',
    '      # github/codeql-action/upload-sarif v4.39.5 -- pinned by digest, same as',
    '      # every action in this repository.',
    '      uses: github/codeql-action/upload-sarif@915412ff23e8b7659517e607487dbeae018f2934',
  ];

  it('reads a version from a comment that carries prose after it', () => {
    // action.yml writes exactly this shape; a parser anchored to end-of-line
    // would silently find nothing and report the pin as undocumented.
    expect(versionAbove(lines, 3, 'github/codeql-action/upload-sarif')?.version).toBe('4.39.5');
  });

  it('walks up a multi-line comment block to reach the version', () => {
    const reordered = [lines[0], lines[1], lines[2], lines[3]];
    expect(versionAbove(reordered, 3, 'github/codeql-action/upload-sarif')).toBeDefined();
  });

  it('stops at the first non-comment line, so it cannot borrow another step\'s comment', () => {
    const other = [
      '      # actions/checkout v7.0.1',
      '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      '      uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1',
    ];
    expect(versionAbove(other, 2, 'actions/setup-node')).toBeUndefined();
  });

  it('does not confuse one action with another whose name it prefixes', () => {
    const upload = [
      '      # actions/upload-artifact v7.0.2',
      '      uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333',
    ];
    expect(versionAbove(upload, 1, 'actions/download-artifact')).toBeUndefined();
  });
});

describe('parsing pins out of workflow text', () => {
  it('records the ref, digest, repo and comment line of a pin', () => {
    const [pin] = pinsInSource(
      [
        '      # actions/setup-node v7.1.0',
        '      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1',
      ].join('\n'),
      'ci.yml',
    );
    expect(pin).toMatchObject({
      repo: 'actions/setup-node',
      ref: 'actions/setup-node',
      digest: '949feb2413d6458794dcd2491c4babbbce0c15c1',
      version: '7.1.0',
      commentLine: 1,
      line: 2,
    });
  });

  it('strips a subpath down to the repository the digest belongs to', () => {
    // The digest is a commit in github/codeql-action, not in a subdirectory of
    // it, so that is the repository whose tags have to be listed.
    const [pin] = pinsInSource(
      '      uses: github/codeql-action/init@915412ff23e8b7659517e607487dbeae018f2934',
      'codeql.yml',
    );
    expect(pin.repo).toBe('github/codeql-action');
    expect(pin.ref).toBe('github/codeql-action/init');
  });

  it('ignores this repository\'s own composite action, which has no digest', () => {
    expect(pinsInSource('      - uses: ./', 'ci.yml')).toEqual([]);
  });
});

describe('comparing a pin against upstream', () => {
  const digest = '949feb2413d6458794dcd2491c4babbbce0c15c1';
  const tags = new Map([
    ['v7', digest],
    ['v7.1.0', digest],
    ['v7.0.0', '820762786026740c76f36085b0efc47a31fe5020'],
  ]);
  const pin = {
    repo: 'actions/setup-node',
    ref: 'actions/setup-node',
    digest,
    file: 'ci.yml',
    line: 2,
    commentLine: 1,
  };

  it('accepts a comment naming the release the digest resolves to', () => {
    expect(checkPin({ ...pin, version: '7.1.0' }, tags)).toMatchObject({ ok: true, actual: 'v7.1.0' });
  });

  it('rejects the drift Dependabot leaves behind', () => {
    // The exact case this repository was in: the digest had moved to v7.1.0
    // while every comment still said v7.0.0, which is a different commit.
    const result = checkPin({ ...pin, version: '7.0.0' }, tags);
    expect(result.ok).toBe(false);
    expect(result.problem).toContain('comment says actions/setup-node v7.0.0');
    expect(result.problem).toContain('is v7.1.0');
  });

  it('points at the comment line, not the uses: line, since the comment is what is wrong', () => {
    const result = checkPin({ ...pin, version: '7.0.0' }, tags);
    expect(result.problem).toContain('ci.yml:1');
    expect(result.problem).toContain('correct the comment, not the digest');
  });

  it('rejects a pin with no version comment, and says what to write', () => {
    const result = checkPin({ ...pin, version: undefined }, tags);
    expect(result.ok).toBe(false);
    expect(result.problem).toContain('# actions/setup-node v7.1.0');
  });

  it('rejects a digest no tag resolves to, rather than guessing', () => {
    // A pin on an untagged commit cannot be verified either way. Passing it
    // would make the check vacuous for exactly the pin worth checking.
    const result = checkPin({ ...pin, version: '7.1.0', digest: 'f'.repeat(40) }, tags);
    expect(result.ok).toBe(false);
    expect(result.problem).toContain('no tag in actions/setup-node resolves to that commit');
  });
});

describe('the pins this repository actually has', () => {
  it('finds every pin the network check will verify', () => {
    // Guards against the parser silently matching nothing, which would make
    // the CI job pass while checking zero pins.
    const pins = collectPins();
    expect(pins.length).toBeGreaterThan(50);
    expect(pins.every((pin: { digest: string }) => /^[0-9a-f]{40}$/.test(pin.digest))).toBe(true);
  });

  it('names a version above every pin, so none is unverifiable', () => {
    const undocumented = collectPins()
      .filter((pin: { version?: string }) => !pin.version)
      .map((pin: { file: string; line: number; ref: string }) => `${pin.file}:${pin.line} ${pin.ref}`);
    expect(undocumented, undocumented.join('\n')).toEqual([]);
  });
});
