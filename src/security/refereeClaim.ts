import type { FixExecutor } from './fixRecord.js';
import type { SecurityFindingSnapshot } from './contracts.js';

/**
 * A fix claim: what a change says it repairs, before anything has checked it.
 *
 * `verify-fix` and `reverify` both start from a Verified Fix Record, which only
 * exists when Dvalin's own pipeline produced the repair. Most security fixes
 * that reach a pull request were not produced that way. Dependabot bumps a
 * dependency and names the advisories in its body; Copilot Autofix edits a file
 * and names the rule it answered; Snyk opens a PR per issue. Each of those is a
 * claim with no evidence attached, merged by someone with no way to check it,
 * which is the exact gap this project exists to close.
 *
 * A claim is not a record and must never be mistaken for one. It carries no
 * observation: no scan, no exit code, no verdict. It says only which findings
 * to go and look for. Everything that decides the outcome is observed later, on
 * the runner, by the same code path a record goes through.
 *
 * The declared ids are therefore used for **selection only**. They choose which
 * of the base commit's findings this change is being judged on. They cannot add
 * a finding the base did not have, and an id that matches nothing is reported
 * as matching nothing — never as a repair.
 */
export const FIX_CLAIM_KIND = 'dvalin-fix-claim/v1';

/**
 * Who the claim says wrote the change. Free text, not the record's executor
 * enum: a record is re-derived by whatever version of Dvalin the reader has
 * installed, and that version's enum is fixed, so a new name here would make
 * older readers reject the record outright. `recordExecutor` maps these onto
 * the enum the format already has; the precise name stays in the report, which
 * is not a re-derivable artifact.
 */
export const DECLARED_EXECUTORS = [
  'dependabot',
  'renovate',
  'copilot-autofix',
  'snyk',
  'human',
  'unknown',
] as const;
export type DeclaredExecutor = typeof DECLARED_EXECUTORS[number];

export function isDeclaredExecutor(value: string): value is DeclaredExecutor {
  return (DECLARED_EXECUTORS as readonly string[]).includes(value);
}

/**
 * The nearest value in the record format's own executor enum.
 *
 * Deliberately lossy. Dependabot, Renovate and Snyk have no enum value, and
 * inventing one would break offline re-derivation on every build that predates
 * it — the property the record exists to have. `unknown` is the honest answer
 * for "a tool this format cannot name", and the referee report carries the
 * actual name beside it.
 */
export function recordExecutor(declared: DeclaredExecutor): FixExecutor {
  if (declared === 'copilot-autofix') return 'copilot';
  if (declared === 'human') return 'human';
  return 'unknown';
}

/**
 * GHSA and CVE identifiers.
 *
 * GHSA ids are `GHSA-` plus three groups of four from a 32-character alphabet
 * (the digits 2-9 and the lowercase letters, with a, b, d, e, i, l, n, o, s, t,
 * u and y left out). Matching that alphabet rather than `\w` keeps prose like
 * "GHSA-like" out of the results.
 */
const ADVISORY_PATTERN = /\b(?:GHSA(?:-[23456789cfghjkmpqrvwxz]{4}){3}|CVE-\d{4}-\d{4,7})\b/gi;

/**
 * `rule:<id>` — for an engine finding with no advisory, e.g. a Semgrep or
 * CodeQL rule. A rule id may contain dots, slashes, dashes and underscores but
 * cannot end in one, so a sentence's full stop stays out of the identifier.
 */
const RULE_PATTERN = /\brule:([A-Za-z0-9](?:[\w.\-/]{0,126}[A-Za-z0-9])?)/g;

/**
 * Identifiers a change declares it repairs, read out of text it wrote itself —
 * a pull request body, a commit message, a bot's own description.
 *
 * The text is untrusted and is never executed, resolved or fetched. Its only
 * effect is to select from findings the base commit already had, so the worst a
 * crafted body can do is ask for findings that do not exist, which is reported
 * as exactly that.
 *
 * Case is preserved as written but compared case-insensitively, because GitHub
 * writes `GHSA-xxxx-xxxx-xxxx` in lowercase and SARIF rule ids are upper.
 */
export function parseDeclaredIds(text: string): string[] {
  const seen = new Map<string, string>();
  for (const match of text.matchAll(ADVISORY_PATTERN)) {
    const id = match[0];
    if (!seen.has(id.toLowerCase())) seen.set(id.toLowerCase(), id);
  }
  for (const match of text.matchAll(RULE_PATTERN)) {
    const id = match[1]!;
    if (!seen.has(id.toLowerCase())) seen.set(id.toLowerCase(), id);
  }
  return [...seen.values()];
}

/**
 * Put identifiers from every source into one spelling.
 *
 * `parseDeclaredIds` drops the `rule:` prefix as it reads, because the prefix
 * is there to mark an engine rule inside prose. An identifier given directly —
 * `--declare`, or the action's `referee-declare` — goes through no such step,
 * so without this the same text means two different things depending on where
 * it was written, and `--declare rule:dvalin/eval` would match nothing and fail
 * a pull request that did fix exactly that.
 *
 * Also dedupes case-insensitively, since matching is case-insensitive: the same
 * advisory named in two cases is one claim, not two.
 */
export function normalizeDeclaredIds(ids: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of ids) {
    const id = raw.trim().replace(/^rule:/i, '');
    if (!id) continue;
    if (!seen.has(id.toLowerCase())) seen.set(id.toLowerCase(), id);
  }
  return [...seen.values()];
}

/**
 * Where a finding may carry an identifier a change can name.
 *
 * `message` is excluded on purpose. Advisory text routinely quotes other
 * advisories — "supersedes GHSA-…", "see also CVE-…" — so matching the message
 * would let a change claim credit for a neighbouring finding it never touched.
 * The fields below are the finding's own identity, not its prose.
 */
function identifiersOf(finding: SecurityFindingSnapshot): string[] {
  return [
    finding.ruleId,
    finding.findingId,
    ...(finding.ruleName ? [finding.ruleName] : []),
    ...(finding.helpUri ? [finding.helpUri] : []),
    ...finding.tags,
  ];
}

/**
 * What could still be part of an identifier of the same kind, and therefore
 * means the match was only a fragment of a longer one.
 *
 * The two kinds need different answers. An advisory id is alphanumerics and
 * dashes, and routinely appears after a slash — `.../advisories/GHSA-aaaa-bbbb-cccc`
 * carries that id — so a slash ends it but a dash does not. A rule id contains
 * slashes, dots and dashes of its own, so for `js/incomplete-sanitization` all
 * three continue the identifier and the shorter `js/incomplete` must not match.
 */
const ADVISORY_CHARS = /[a-z0-9-]/;
const RULE_CHARS = /[a-z0-9._/-]/;

function looksLikeAdvisory(id: string): boolean {
  return /^(?:ghsa-|cve-)/.test(id.toLowerCase());
}

/**
 * Does this finding carry `id`?
 *
 * An identifier matches a field outright, or appears in it bounded by something
 * that cannot be part of an identifier of that kind.
 */
export function findingDeclares(finding: SecurityFindingSnapshot, id: string): boolean {
  const needle = id.toLowerCase();
  if (!needle) return false;
  const continues = looksLikeAdvisory(needle) ? ADVISORY_CHARS : RULE_CHARS;
  const bounded = (char: string | undefined) => char === undefined || !continues.test(char);
  for (const field of identifiersOf(finding)) {
    const value = field.toLowerCase();
    if (value === needle) return true;
    for (let at = value.indexOf(needle); at >= 0; at = value.indexOf(needle, at + 1)) {
      if (bounded(value[at - 1]) && bounded(value[at + needle.length])) return true;
    }
  }
  return false;
}

export type DeclaredSelection = {
  /** Base findings the declared ids name. These, and only these, are the targets. */
  targets: SecurityFindingSnapshot[];
  /** Ids that named nothing on base, each with the reason that is all it can mean. */
  unmatched: string[];
  /** Ids that named at least one base finding. */
  matched: string[];
};

/**
 * Choose the targets a declared claim is judged on, from findings the base
 * commit actually had.
 *
 * Selection runs against the **base** scan, never the head. A change cannot
 * nominate a finding into existence, and an id that matches nothing on base
 * yields no target rather than a free pass: a claim about a finding that was
 * never there is not a repair, whether the id was wrong, the engine did not run
 * or the advisory was never in this project.
 *
 * Deliberately not implemented: inferring the targets from whatever the diff
 * made disappear. That reads the answer off the change itself and would verify
 * every change ever made, which is the failure this whole format exists to
 * avoid. A change that declares nothing gets no targets, and the caller must
 * report that as undetermined.
 */
export function selectDeclaredTargets(
  baseFindings: readonly SecurityFindingSnapshot[],
  declaredIds: readonly string[],
): DeclaredSelection {
  const targets = new Map<string, SecurityFindingSnapshot>();
  const matched: string[] = [];
  const unmatched: string[] = [];
  for (const id of declaredIds) {
    const hits = baseFindings.filter(finding => findingDeclares(finding, id));
    if (hits.length === 0) {
      unmatched.push(id);
      continue;
    }
    matched.push(id);
    // One target per fingerprint: an advisory reported on several lines of the
    // same file is one thing to fix, and the gate counts targets.
    for (const hit of hits) if (!targets.has(hit.targetFingerprint)) targets.set(hit.targetFingerprint, hit);
  }
  return { targets: [...targets.values()], matched, unmatched };
}
