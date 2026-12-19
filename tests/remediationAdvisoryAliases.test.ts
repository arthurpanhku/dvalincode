import { describe, expect, it } from 'vitest';
import { advisoryAliases } from '../src/remediation/sarif.js';

// The shape OSV-Scanner really emits, trimmed: the rule id is the CVE and the
// GHSA for the same advisory appears only as a link inside `help`. Taken from a
// scan of this repository, where 104 of 107 findings looked exactly like this.
const osvRule = {
  id: 'CVE-2026-101910',
  name: 'CVE-2026-101910',
  help: {
    markdown: [
      '**Your dependency is vulnerable to [CVE-2026-101910](https://osv.dev/CVE-2026-101910)**.',
      '',
      '## [GHSA-2vr4-cq9g-pvrc](https://osv.dev/GHSA-2vr4-cq9g-pvrc)',
      '',
      '<details>',
      '<summary>Details</summary>',
      '',
      '> ### Summary',
      '> No classifier recognizes the NAT64 local-use range.',
      '</details>',
    ].join('\n'),
  },
};

describe('advisoryAliases', () => {
  it('reads the other id of the same advisory out of the pages the rule links to', () => {
    expect(advisoryAliases(osvRule)).toEqual(['GHSA-2vr4-cq9g-pvrc']);
  });

  it('leaves out the rule\'s own id, which is already the finding\'s ruleId', () => {
    expect(advisoryAliases(osvRule)).not.toContain('CVE-2026-101910');
  });

  it('ignores an advisory the text only mentions, however it is written', () => {
    // Every form that is not a link to an advisory page for this finding.
    expect(advisoryAliases({
      id: 'CVE-2026-101910',
      help: {
        markdown: [
          'Supersedes GHSA-aaaa-bbbb-cccc and see also CVE-2020-1234.',
          'Discussed in https://github.com/example/repo/issues/7 (GHSA-dddd-eeee-ffff).',
          'Backported from https://example.com/advisories/GHSA-gggg-hhhh-iiii.',
        ].join('\n'),
      },
    })).toEqual([]);
  });

  it('reads helpUri as well as help, and does not repeat an id across them', () => {
    expect(advisoryAliases({
      id: 'CVE-2026-101910',
      helpUri: 'https://github.com/advisories/GHSA-2vr4-cq9g-pvrc',
      help: { text: 'see https://osv.dev/GHSA-2vr4-cq9g-pvrc' },
    })).toEqual(['GHSA-2vr4-cq9g-pvrc']);
  });

  // The order is asserted, not just the set: aliases travel into fix records,
  // and a record has to canonicalize the same way every time it is re-derived.
  it('accepts the other advisory databases that name one advisory per page', () => {
    expect(advisoryAliases({
      id: 'GHSA-2vr4-cq9g-pvrc',
      help: {
        text: [
          'https://nvd.nist.gov/vuln/detail/CVE-2026-101910',
          'https://www.cve.org/CVERecord?id=CVE-2026-999999',
          'https://osv.dev/PYSEC-2021-19',
        ].join(' '),
      },
    })).toEqual(['PYSEC-2021-19', 'CVE-2026-101910', 'CVE-2026-999999']);
  });

  it('is not fooled by a host that merely ends in the advisory database\'s name', () => {
    expect(advisoryAliases({
      id: 'CVE-1',
      help: { text: 'https://notosv.dev/GHSA-2vr4-cq9g-pvrc https://osv.dev.example.com/GHSA-aaaa-bbbb-cccc' },
    })).toEqual([]);
  });

  it('caps what one upstream help text can put into a record', () => {
    const many = Array.from({ length: 40 }, (_, i) => `https://osv.dev/PYSEC-2021-${i + 1}`).join(' ');
    expect(advisoryAliases({ id: 'CVE-1', help: { text: many } })).toHaveLength(16);
  });

  it('says nothing for a rule that links to no advisory page, which is every code finding', () => {
    expect(advisoryAliases({ id: 'js/sql-injection', helpUri: 'https://codeql.github.com/' })).toEqual([]);
    expect(advisoryAliases(undefined)).toEqual([]);
  });
});
