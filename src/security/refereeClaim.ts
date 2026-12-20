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
 * Text the change is quoting from somewhere else, which is not the change
 * speaking about itself.
 *
 * This is not a nicety. A real Dependabot body embeds the upstream project's
 * release notes and changelog inside collapsed `<details>` blocks, and those
 * routinely name the advisories *upstream* fixed. Run against this repository's
 * own PR #348 — a routine five-package version bump — the whole-body read
 * picked up GHSA-rx28-c24h-x234 and GHSA-w7p6-25gg-jppr out of a blockquote
 * headed "Sourced from ws's releases". Neither is a claim that this project
 * ever had them, so neither can match on base, so the run failed the pull
 * request: the damaging direction, on an ordinary bump, on most of them.
 *
 * What the change says in its own voice sits above the first `<details>`.
 */
function withoutQuotedText(text: string): string {
  let out = text;
  // Innermost-first, so nested blocks collapse rather than leaving a tail.
  const innermost = [
    /<details\b[^>]*>(?:(?!<details\b)[\s\S])*?<\/details>/gi,
    /<blockquote\b[^>]*>(?:(?!<blockquote\b)[\s\S])*?<\/blockquote>/gi,
  ];
  for (const pattern of innermost) {
    for (let pass = 0; pass < 8; pass += 1) {
      const next = out.replace(pattern, ' ');
      if (next === out) break;
      out = next;
    }
  }
  // An unbalanced `<details>` would otherwise leave its contents in scope.
  const dangling = out.search(/<details\b/i);
  if (dangling >= 0) out = out.slice(0, dangling);
  // Markdown quoting, for bots and humans that reply inline.
  return out.replace(/^[ \t]*>.*$/gm, ' ');
}

/**
 * The trailer a change uses to state its claim outright.
 *
 *     Dvalin-Declares: GHSA-27r3-jxmh-p828, CVE-2026-111997, rule:dvalin/eval
 *
 * Prose has no reliable tell. A body that *explains* an advisory reads exactly
 * like one that *claims* to have repaired it, and the difference decides
 * whether a job passes. That is not a theory: the first run of the referee
 * against a hand-written pull request failed it, because the body named a real
 * advisory while describing a bug it was not fixing. Dropping prose entirely is
 * safe but leaves a person no way to make a claim at all, so the only verdict
 * such a run can ever reach is "not determined" — true, and useless.
 *
 * A trailer settles it. Nobody writes one by accident, so reading it is not a
 * guess about intent; and a reader can see exactly what was claimed, on one
 * line, without reconstructing it from paragraphs.
 *
 * It is still only a claim. Like every other source here it selects which of
 * the base commit's findings the change is judged on, and nothing more.
 */
export const DECLARATION_TRAILER = 'Dvalin-Declares';

/** The trailer line, anywhere in the text, with its value. */
const TRAILER_PATTERN = new RegExp(`^[ \\t]*${DECLARATION_TRAILER}[ \\t]*:(.*)$`, 'gim');

/**
 * Fenced code blocks, dropped before trailers are read.
 *
 * A trailer inside a fence is being *shown*, not issued — which is the same
 * explaining-versus-claiming problem the trailer exists to solve, one level up.
 * It is not hypothetical either: the pull request that introduced the trailer
 * documented it in a fenced block, and reading that body declared all three
 * example identifiers, one of which was genuinely present on main. Documenting
 * the feature would have failed the pull request that added it.
 *
 * Only the trailer reader does this. Prose keeps its fences, because a bot's
 * body can name an advisory solely inside one — a commit list or a diff — and
 * there the id is a mention like any other, not a line being issued.
 */
const FENCED_BLOCK = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm;

function withoutFencedBlocks(text: string): string {
  const out = text.replace(FENCED_BLOCK, ' ');
  // An unclosed fence would otherwise leave the rest of the text in scope.
  const dangling = out.search(/^[ \t]*(?:`{3,}|~{3,})/m);
  return dangling >= 0 ? out.slice(0, dangling) : out;
}

/**
 * Identifiers from `Dvalin-Declares:` trailers, and nothing else.
 *
 * Quoted and collapsed regions are dropped first, exactly as for prose: a
 * trailer quoted from another pull request is that pull request's claim, not
 * this one's. Fenced code blocks go too — see `withoutFencedBlocks`.
 *
 * Entries are separated by commas or whitespace and are taken as written, not
 * matched against the advisory patterns prose needs. Those patterns exist to
 * keep an id out of a sentence that merely resembles one; a trailer is already
 * a deliberate statement, and a finding's rule id can be any shape at all, so
 * requiring GHSA-or-CVE here would silently ignore `Dvalin-Declares:
 * dvalin/eval` while `--declare dvalin/eval` worked. The shape check is only
 * what keeps a stray word from becoming an identifier.
 */
export function parseDeclarationTrailers(rawText: string): string[] {
  const text = withoutFencedBlocks(withoutQuotedText(rawText));
  const ids: string[] = [];
  for (const match of text.matchAll(TRAILER_PATTERN)) {
    for (const raw of (match[1] ?? '').split(/[,\s]+/)) {
      // Trailing sentence punctuation, and the backticks a markdown body wraps
      // an id in, are not part of it.
      const token = raw.replace(/^[`'"(\[]+/, '').replace(/[`'")\].,;:]+$/, '');
      if (/^[A-Za-z0-9][\w.\-/:]{0,127}$/.test(token)) ids.push(token);
    }
  }
  return normalizeDeclaredIds(ids);
}

/**
 * Identifiers a change declares it repairs, read out of text it wrote itself —
 * a pull request body, a commit message, a bot's own description.
 *
 * Only the change's own voice counts: quoted and collapsed regions are dropped
 * first, because what upstream's changelog fixed is not what this change
 * claims. See `withoutQuotedText`.
 *
 * The text is untrusted and is never executed, resolved or fetched. Its only
 * effect is to select from findings the base commit already had, so the worst a
 * crafted body can do is ask for findings that do not exist, which is reported
 * as exactly that.
 *
 * Case is preserved as written but compared case-insensitively, because GitHub
 * writes `GHSA-xxxx-xxxx-xxxx` in lowercase and SARIF rule ids are upper.
 */
export function parseDeclaredIds(rawText: string): string[] {
  const text = withoutQuotedText(rawText);
  const seen = new Map<string, string>();
  // A trailer is the clearest thing the text can contain, so it is read here
  // too, not only in trailers-only mode — a change that states its claim
  // outright should not need the reader to be in the right mode to see it.
  for (const id of parseDeclarationTrailers(rawText)) seen.set(id.toLowerCase(), id);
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
 *
 * `aliases` is identity rather than prose because of where it comes from: the
 * advisory pages the engine's own rule links to, nothing the text merely names
 * (see `advisoryAliases`). One advisory has several ids, and which one a change
 * writes down is not its choice — OSV-Scanner reports the CVE, a Dependabot
 * pull request names the GHSA. Without aliases those never meet.
 */
function identifiersOf(finding: SecurityFindingSnapshot): string[] {
  return [
    finding.ruleId,
    finding.findingId,
    ...(finding.ruleName ? [finding.ruleName] : []),
    ...(finding.helpUri ? [finding.helpUri] : []),
    ...(finding.aliases ?? []),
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
