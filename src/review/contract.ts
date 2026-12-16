import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { canonicalJSON, sha256 } from '../audit/hash.js';
import { UsageError } from '../core/exitCodes.js';

const execFileAsync = promisify(execFile);

/** The contract file, in the repository and in a per-change declaration. */
export const REVIEW_CONTRACT_FILE = 'dvalin.review.json';

/**
 * Governing surfaces no repository has to declare: the rules a change would be
 * judged by if it did not edit them. Recognized by glob, extended (never
 * replaced) by the contract (IDP-1 §ID-13).
 */
export const DEFAULT_GOVERNING_SURFACES = [
  '.github/workflows/**',
  '.github/actions/**',
  '.gitlab-ci.yml',
  '.gitlab/**',
  '.pre-commit-config.yaml',
  '.pre-commit-hooks.yaml',
  '.husky/**',
  'dvalin.security.json',
  REVIEW_CONTRACT_FILE,
  '.dvalin/**',
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'requirements*.txt',
  'pyproject.toml',
  'poetry.lock',
  'go.mod',
  'go.sum',
  'Cargo.toml',
  'Cargo.lock',
  'Gemfile',
  'Gemfile.lock',
  'composer.json',
  'composer.lock',
] as const;

const UNCONSTRAINED = 'unconstrained';
type Unconstrained = typeof UNCONSTRAINED;

const globList = z.array(z.string().min(1)).max(200);
const orUnconstrained = <T extends z.ZodTypeAny>(schema: T) => z.union([schema, z.literal(UNCONSTRAINED)]);

/**
 * A contract as authored.
 *
 * Every field is required, and a field that constrains nothing MUST say
 * `"unconstrained"` (IDP-1 §ID-9): an absent field and an unconstrained one
 * read identically to a tool and mean opposite things to a reader — nobody
 * considered this, against someone considered it and allowed it. Requiring the
 * word also turns a misspelled clause into an error instead of silence.
 */
export const reviewContractSchema = z
  .object({
    version: z.literal(1),
    /** Prose. Advisory, never checked (IDP-1 §ID-8). */
    outcome: z.string().min(1),
    /** Paths the change may touch. */
    scope: orUnconstrained(globList),
    /** What the change must not alter. Not evaluated by this implementation. */
    invariants: orUnconstrained(globList),
    /** Checks that must pass. Not executed by this implementation. */
    checks: orUnconstrained(z.array(z.string().min(1)).max(50)),
    /** Means the change may not use. Not evaluated by this implementation. */
    prohibitedMeans: orUnconstrained(z.array(z.string().min(1)).max(50)),
    /** Expected size. */
    magnitude: orUnconstrained(
      z
        .object({ files: z.number().int().positive().optional(), lines: z.number().int().positive().optional() })
        .strict()
        .refine(value => value.files !== undefined || value.lines !== undefined, {
          message: 'magnitude must set files, lines, or be "unconstrained"',
        }),
    ),
    /** Added to the built-in governing surfaces; a declaration may only add. */
    governingSurfaces: globList.optional(),
    /**
     * How to produce a line-level mapping of what the project's checks
     * exercised, for residue (§ID-21). Taken from the base revision only: the
     * change under review does not choose the procedure that decides how much
     * of it goes unexamined.
     */
    coverage: z
      .object({ command: z.string().min(1), lcov: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();

export type ReviewContract = z.infer<typeof reviewContractSchema>;
export type MagnitudeLimit = Exclude<ReviewContract['magnitude'], Unconstrained>;

/** A clause the declaration tried to loosen. Ignored for the verdict, reported as a deviation (§ID-2). */
export type IgnoredClause = {
  clause: 'scope' | 'checks' | 'prohibitedMeans' | 'magnitude' | 'governingSurfaces' | 'coverage';
  /** What the declaration asked for. */
  declared: string;
  /** What the base revision already required. */
  base: string;
};

/** The effective clauses, after narrowing. */
export type ResolvedContract = {
  /** Where the standing rules came from, and whether the base revision had any. */
  baseRef: string;
  baseContractPresent: boolean;
  declarationPath?: string;
  /** Effective clauses. `scope` is the intersection of base and declaration. */
  scope: string[] | Unconstrained;
  declaredScope: string[] | Unconstrained;
  baseScope: string[] | Unconstrained;
  invariants: string[] | Unconstrained;
  checks: string[] | Unconstrained;
  prohibitedMeans: string[] | Unconstrained;
  magnitude: MagnitudeLimit | Unconstrained;
  governingSurfaces: string[];
  /** The residue mapping procedure, from the base revision (§ID-11). */
  coverage?: { command: string; lcov: string };
  /** Advisory prose, recorded and never checked. */
  outcome: { base?: string; declared?: string };
  /** Widening attempts, ignored (§ID-2). */
  ignored: IgnoredClause[];
  /** SHA-256 over the canonical JSON of the effective clauses. */
  hash: string;
};

/**
 * Resolve the contract a change is judged by.
 *
 * Standing rules come from the **base revision** (§ID-1) — read out of git, not
 * out of the working tree, so a change that edits the contract file does not
 * change its own standard. The per-change declaration may narrow them and may
 * not widen them (§ID-2); scope is enforced as an intersection, so a widening
 * clause has no effect even where `detectWidening` below does not recognize it
 * as one.
 */
export async function resolveReviewContract(
  root: string,
  options: { baseRef: string; declarationPath?: string },
): Promise<ResolvedContract> {
  const base = await readContractAtRevision(root, options.baseRef);
  const declaration = options.declarationPath
    ? await readContractFile(path.resolve(root, options.declarationPath))
    : undefined;

  const baseScope = base?.scope ?? UNCONSTRAINED;
  const declaredScope = declaration?.scope ?? UNCONSTRAINED;
  const ignored: IgnoredClause[] = base && declaration ? detectWidening(base, declaration) : [];

  const resolved = {
    scope: intersectScope(baseScope, declaredScope),
    invariants: unionOrUnconstrained(base?.invariants, declaration?.invariants),
    checks: unionOrUnconstrained(base?.checks, declaration?.checks),
    prohibitedMeans: unionOrUnconstrained(base?.prohibitedMeans, declaration?.prohibitedMeans),
    magnitude: narrowestMagnitude(base?.magnitude, declaration?.magnitude),
    governingSurfaces: [
      ...new Set([...DEFAULT_GOVERNING_SURFACES, ...(base?.governingSurfaces ?? []), ...(declaration?.governingSurfaces ?? [])]),
    ].sort(),
    ...(base?.coverage ? { coverage: base.coverage } : {}),
  };

  return {
    baseRef: options.baseRef,
    baseContractPresent: base !== undefined,
    declarationPath: declaration ? options.declarationPath : undefined,
    ...resolved,
    declaredScope,
    baseScope,
    outcome: { base: base?.outcome, declared: declaration?.outcome },
    ignored,
    // Hash covers the effective clauses only. The advisory prose, and where
    // each clause came from, are not what the change is judged by, and an
    // approval binds to this hash (§ID-4): were provenance in it, dropping a
    // declaration that had narrowed nothing would invalidate an approval while
    // every clause stayed byte-identical.
    hash: sha256(canonicalJSON(resolved)),
  };
}

/**
 * Clauses the declaration loosened.
 *
 * Exact for the set and numeric clauses. For `scope` it is a heuristic: whether
 * one glob's matches are a subset of another's is not decidable in general, so
 * this compares each declared pattern's literal prefix against the base
 * patterns and reports what escapes. Enforcement does not depend on it —
 * `intersectScope` keeps the base in force either way — so a miss here under-
 * reports a deviation rather than widening the standard.
 */
function detectWidening(base: ReviewContract, declaration: ReviewContract): IgnoredClause[] {
  const ignored: IgnoredClause[] = [];

  if (base.scope !== UNCONSTRAINED && declaration.scope !== UNCONSTRAINED) {
    for (const pattern of declaration.scope) {
      if (!base.scope.some(allowed => globMatches(allowed, literalPrefix(pattern)) || allowed === pattern)) {
        ignored.push({ clause: 'scope', declared: pattern, base: base.scope.join(', ') });
      }
    }
  } else if (base.scope !== UNCONSTRAINED && declaration.scope === UNCONSTRAINED) {
    ignored.push({ clause: 'scope', declared: UNCONSTRAINED, base: base.scope.join(', ') });
  }

  for (const clause of ['checks', 'prohibitedMeans'] as const) {
    const required = base[clause];
    const declared = declaration[clause];
    if (required === UNCONSTRAINED) continue;
    const kept = new Set(declared === UNCONSTRAINED ? [] : declared);
    const dropped = required.filter(entry => !kept.has(entry));
    if (dropped.length) ignored.push({ clause, declared: dropped.join(', '), base: required.join(', ') });
  }

  // The coverage procedure comes from the base revision. A declaration that
  // names a different one is not narrowing anything: it is choosing how much of
  // itself counts as examined.
  const declaredCoverage = declaration.coverage;
  if (declaredCoverage && JSON.stringify(declaredCoverage) !== JSON.stringify(base.coverage)) {
    ignored.push({
      clause: 'coverage',
      declared: declaredCoverage.command,
      base: base.coverage?.command ?? 'none at the base revision',
    });
  }

  const droppedSurfaces = (base.governingSurfaces ?? []).filter(
    surface => !(declaration.governingSurfaces ?? []).includes(surface),
  );
  if (droppedSurfaces.length) {
    ignored.push({ clause: 'governingSurfaces', declared: droppedSurfaces.join(', '), base: (base.governingSurfaces ?? []).join(', ') });
  }

  if (base.magnitude !== UNCONSTRAINED) {
    const declared = declaration.magnitude;
    for (const key of ['files', 'lines'] as const) {
      const limit = base.magnitude[key];
      if (limit === undefined) continue;
      const asked = declared === UNCONSTRAINED ? undefined : declared[key];
      if (asked === undefined || asked > limit) {
        ignored.push({ clause: 'magnitude', declared: `${key}: ${asked ?? UNCONSTRAINED}`, base: `${key}: ${limit}` });
      }
    }
  }

  return ignored;
}

/** Effective scope: a path must satisfy both sides, so a declaration can only narrow. */
function intersectScope(base: string[] | Unconstrained, declared: string[] | Unconstrained): string[] | Unconstrained {
  if (base === UNCONSTRAINED) return declared;
  if (declared === UNCONSTRAINED) return base;
  const kept = declared.filter(pattern => base.some(allowed => globMatches(allowed, literalPrefix(pattern)) || allowed === pattern));
  // Every declared pattern escaped the base: the base alone remains in force.
  return kept.length ? kept : base;
}

function unionOrUnconstrained(
  base: string[] | Unconstrained | undefined,
  declared: string[] | Unconstrained | undefined,
): string[] | Unconstrained {
  const entries = [
    ...(base && base !== UNCONSTRAINED ? base : []),
    ...(declared && declared !== UNCONSTRAINED ? declared : []),
  ];
  return entries.length ? [...new Set(entries)].sort() : UNCONSTRAINED;
}

function narrowestMagnitude(
  base: ReviewContract['magnitude'] | undefined,
  declared: ReviewContract['magnitude'] | undefined,
): MagnitudeLimit | Unconstrained {
  const limits = [base, declared].filter((value): value is MagnitudeLimit => value !== undefined && value !== UNCONSTRAINED);
  if (!limits.length) return UNCONSTRAINED;
  const files = limits.map(limit => limit.files).filter((value): value is number => value !== undefined);
  const lines = limits.map(limit => limit.lines).filter((value): value is number => value !== undefined);
  const narrowed: MagnitudeLimit = {};
  if (files.length) narrowed.files = Math.min(...files);
  if (lines.length) narrowed.lines = Math.min(...lines);
  return narrowed;
}

/** `src/review/**` → `src/review`, so a declared subtree can be placed against the base patterns. */
function literalPrefix(pattern: string): string {
  const cut = pattern.search(/[*?]/);
  const literal = cut === -1 ? pattern : pattern.slice(0, cut);
  return literal.replace(/\/+$/, '');
}

/**
 * Minimal glob match — `**`, `*`, `?` — with one addition for scope: a pattern
 * also matches everything beneath it, so `src/review` covers `src/review/a.ts`
 * and a reader does not have to remember a trailing `/**`.
 */
export function globMatches(pattern: string, filePath: string): boolean {
  const target = filePath.replace(/\\/g, '/');
  if (globToRegExp(pattern).test(target)) return true;
  const prefix = pattern.replace(/\/+$/, '');
  if (prefix.includes('*') || prefix.includes('?')) return globToRegExp(`${prefix}/**`).test(target);
  return target === prefix || target.startsWith(`${prefix}/`);
}

function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i += 1;
      } else {
        re += '[^/]*';
      }
    } else if (char === '?') {
      re += '[^/]';
    } else {
      re += char!.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

/** The contract as the base revision has it — `git show`, never the working tree (§ID-1). */
async function readContractAtRevision(root: string, ref: string): Promise<ReviewContract | undefined> {
  assertSafeRevision(ref);
  try {
    const { stdout } = await execFileAsync('git', ['show', `${ref}:${REVIEW_CONTRACT_FILE}`], {
      cwd: root,
      maxBuffer: 4 * 1024 * 1024,
    });
    return parseContract(stdout, `${ref}:${REVIEW_CONTRACT_FILE}`);
  } catch (error) {
    // No contract at the base revision: there are no standing rules to narrow.
    // A missing file and a malformed one are not the same thing.
    if (error instanceof UsageError) throw error;
    return undefined;
  }
}

async function readContractFile(file: string): Promise<ReviewContract> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new UsageError(`Declaration not found: ${file}`);
  }
  return parseContract(text, file);
}

export function parseContract(text: string, source: string): ReviewContract {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new UsageError(`Invalid contract ${source}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const result = reviewContractSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
    throw new UsageError(`Invalid contract ${source}:\n  ${issues.join('\n  ')}`);
  }
  return result.data;
}

/** Same grammar `diffScope` holds refs to: one argv element, but a leading dash would still read as a flag. */
export function assertSafeRevision(ref: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/@{}~^-]*$/.test(ref)) {
    throw new UsageError(`Refusing to use '${ref}' as a git revision: expected a ref name.`);
  }
}
