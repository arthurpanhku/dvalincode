import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { assertSafeRef } from '../remediation/diffScope.js';
import { DECLARED_EXECUTORS, isDeclaredExecutor, type DeclaredExecutor } from './refereeClaim.js';

const execFileAsync = promisify(execFile);

/**
 * Where the pieces of "which change am I judging" came from.
 *
 * Every entry is a fact the command discovered rather than a value a person
 * typed, and the report prints it: a verdict reached against the wrong base is
 * worse than no verdict, and the only defence is saying out loud which base was
 * used and how it was chosen.
 */
export type BaseOrigin =
  | 'explicit'
  | 'github-actions-event'
  | 'github-actions-base-ref'
  | 'gh-pull-request'
  | 'upstream-branch'
  | 'default-branch';

export type ClaimOrigin =
  | 'explicit'
  | 'github-actions-event'
  | 'gh-pull-request'
  | 'commit-messages'
  | 'none';

export type ExecutorOrigin =
  | 'explicit'
  | 'github-actions-event'
  | 'gh-pull-request'
  | 'commit-author'
  | 'default';

export type PrContext = {
  base: {
    /** How the base was named, for the report. */
    ref: string;
    /** The commit actually scanned — a merge base where one could be computed. */
    commit: string;
    origin: BaseOrigin;
    /** False when the base branch's tip had to be used because no merge base was reachable. */
    mergeBase: boolean;
  };
  head: { commit: string; branch: string | null };
  claim: {
    /** The change's own words. Never executed; only ever selects from findings the base already had. */
    text: string;
    /** Human-readable provenance, e.g. `pull request body (gh)`. */
    origin: string;
    source: ClaimOrigin;
    /**
     * Whether only `Dvalin-Declares:` trailers are read.
     *
     * On for anything a person may have written. Prose that *explains* an
     * advisory is indistinguishable from prose that *claims* to have repaired
     * one, and guessing wrong fails a pull request for describing a bug. A
     * bot's body is a template, so it is read whole.
     */
    trailersOnly: boolean;
  };
  executor: DeclaredExecutor;
  executorOrigin: ExecutorOrigin;
  /** What was discovered, in the order it was discovered, for the report. */
  notes: string[];
};

/**
 * Why no verdict is possible, said specifically.
 *
 * A generic failure here is the difference between a tool someone keeps and a
 * tool someone uninstalls: "could not determine base revision" sends a person
 * to the source, while naming the shallow clone and the flag that fixes it
 * does not.
 */
export type PrContextFailure = {
  reason: string;
  /** The single next action that would make a verdict possible. */
  remedy: string;
};

export type PrContextResult =
  | { ok: true; context: PrContext }
  | { ok: false; failure: PrContextFailure };

export type PrContextOverrides = {
  base?: string;
  claimsFrom?: string;
  trailersOnly?: boolean;
  executor?: string;
  /** Test seam: the process environment to read GitHub Actions facts from. */
  env?: NodeJS.ProcessEnv;
  /** Test seam: whether and how to consult the `gh` CLI. */
  gh?: GhReader;
};

/** What `verify-pr` needs from a pull request host, and all it is allowed to ask for. */
export type GhPullRequest = { baseRefName?: string; body?: string; author?: string };
export type GhReader = (root: string) => Promise<GhPullRequest | undefined>;

/** Bot logins, as the hosts spell them, mapped to the executors a record can name. */
const BOT_LOGINS: Array<{ pattern: RegExp; executor: DeclaredExecutor }> = [
  { pattern: /^dependabot(\[bot\])?$/i, executor: 'dependabot' },
  { pattern: /^renovate(\[bot\])?$|^renovate-bot$/i, executor: 'renovate' },
  { pattern: /^(github-)?copilot(\[bot\])?$|^copilot-swe-agent/i, executor: 'copilot-autofix' },
  { pattern: /^snyk(-bot)?(\[bot\])?$/i, executor: 'snyk' },
];

/** A bot's body is a template; a person's is prose. Only the first can be read whole. */
const TEMPLATED_EXECUTORS: ReadonlySet<DeclaredExecutor> = new Set<DeclaredExecutor>([
  'dependabot',
  'renovate',
  'copilot-autofix',
  'snyk',
]);

export function executorForLogin(login: string): DeclaredExecutor | undefined {
  const trimmed = login.trim();
  for (const entry of BOT_LOGINS) {
    if (entry.pattern.test(trimmed)) return entry.executor;
  }
  return undefined;
}

/**
 * Resolve everything `verify-pr` needs, from the checkout and its surroundings.
 *
 * The order is deliberate: a value a person passed wins, then facts the CI host
 * states about the event, then what the host's CLI reports, then what the
 * repository itself can be asked. Nothing is inferred from the diff — a change
 * cannot be allowed to describe the yardstick it is measured by.
 */
export async function resolvePrContext(root: string, overrides: PrContextOverrides = {}): Promise<PrContextResult> {
  const env = overrides.env ?? process.env;
  const notes: string[] = [];

  if (!(await isGitRepository(root))) {
    return failure(
      `${root} is not a git repository, so there is no change to judge.`,
      'Run this inside the checkout of the change you want judged.',
    );
  }

  const head = await revParse(root, 'HEAD');
  if (!head) {
    return failure(
      'This repository has no commits, so there is nothing to compare.',
      'Commit the change you want judged, then run this again.',
    );
  }
  const branch = await currentBranch(root);

  const event = await readGitHubEvent(env);
  const gh = overrides.gh ?? defaultGhReader;
  // Consulted once, and only when the host did not already state the facts.
  const pull = event || overrides.base ? undefined : await gh(root).catch(() => undefined);

  const baseResolution = await resolveBase(root, { overrides, env, event, pull, notes });
  if (!baseResolution.ok) return baseResolution;
  const { ref, commit, origin, mergeBase } = baseResolution;

  if (commit === head) {
    return failure(
      `The base (${ref}) and this change are the same commit ${head.slice(0, 12)}, so there is no change to judge.`,
      'Check out the branch holding the change, or name the base it should be measured against with --base.',
    );
  }

  const executorResolution = resolveExecutor({ overrides, event, pull });
  if ('failure' in executorResolution) return { ok: false, failure: executorResolution.failure };
  const { executor, executorOrigin } = executorResolution;

  const claim = await resolveClaim(root, {
    overrides,
    event,
    pull,
    executor,
    base: commit,
    notes,
  });
  if ('failure' in claim) return { ok: false, failure: claim.failure };

  return {
    ok: true,
    context: {
      base: { ref, commit, origin, mergeBase },
      head: { commit: head, branch },
      claim: claim.claim,
      executor,
      executorOrigin,
      notes,
    },
  };
}

async function resolveBase(
  root: string,
  input: {
    overrides: PrContextOverrides;
    env: NodeJS.ProcessEnv;
    event: GitHubEvent | undefined;
    pull: GhPullRequest | undefined;
    notes: string[];
  },
): Promise<{ ok: true; ref: string; commit: string; origin: BaseOrigin; mergeBase: boolean } | { ok: false; failure: PrContextFailure }> {
  const candidates = await baseCandidates(root, input);
  if (!candidates.length) {
    return failure(
      'Could not tell which base this change should be measured against.',
      'Name it with --base (for example --base origin/main), or run this on a branch that tracks one.',
    );
  }

  const tried: string[] = [];
  for (const candidate of candidates) {
    assertSafeRef(candidate.ref);
    const tip = await revParse(root, candidate.ref);
    if (!tip) {
      tried.push(candidate.ref);
      continue;
    }
    // What the change branched from, not wherever the base branch has got to
    // since. Using the tip would charge this change for findings somebody else
    // added to the base after it was cut.
    const mergeBase = await mergeBaseOf(root, candidate.ref, 'HEAD');
    if (!mergeBase) {
      input.notes.push(`no merge base between ${candidate.ref} and HEAD is reachable in this checkout, so its tip is used instead; a shallow clone is the usual cause`);
    }
    return {
      ok: true,
      ref: candidate.ref,
      commit: mergeBase ?? tip,
      origin: candidate.origin,
      mergeBase: Boolean(mergeBase),
    };
  }

  return failure(
    `The base ${tried.length === 1 ? `revision ${tried[0]} is` : `revisions ${tried.join(', ')} are`} not in this checkout.`,
    'Fetch it — `git fetch origin` locally, or `fetch-depth: 0` on actions/checkout in CI — or name one that is present with --base.',
  );
}

/**
 * Every base worth trying, best evidence first.
 *
 * A value someone typed beats anything discovered, and a discovered value from
 * the CI host beats one inferred from the checkout — the host knows what the
 * pull request is, while the checkout only knows where the branch points. The
 * last two entries are what make this work on a laptop with no pull request
 * open at all, which is most of the first minute anybody spends with it.
 */
async function baseCandidates(
  root: string,
  input: {
    overrides: PrContextOverrides;
    env: NodeJS.ProcessEnv;
    event: GitHubEvent | undefined;
    pull: GhPullRequest | undefined;
  },
): Promise<Array<{ ref: string; origin: BaseOrigin }>> {
  const out: Array<{ ref: string; origin: BaseOrigin }> = [];
  const push = (ref: string | undefined, origin: BaseOrigin): void => {
    if (ref && ref.trim() && !out.some(entry => entry.ref === ref.trim())) out.push({ ref: ref.trim(), origin });
  };

  push(input.overrides.base ?? input.env.DVALIN_BASE, 'explicit');
  if (out.length) return out;

  push(input.event?.baseSha, 'github-actions-event');
  const baseRef = input.event?.baseRef ?? input.env.GITHUB_BASE_REF;
  if (baseRef) push(`origin/${baseRef}`, 'github-actions-base-ref');
  if (input.pull?.baseRefName) push(`origin/${input.pull.baseRefName}`, 'gh-pull-request');

  const upstream = await upstreamOf(root);
  push(upstream, 'upstream-branch');

  for (const fallback of await defaultBranches(root)) push(fallback, 'default-branch');
  return out;
}

/** The branch this one tracks, when it tracks one and is not that branch itself. */
async function upstreamOf(root: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], { cwd: root });
    const ref = stdout.trim();
    if (!ref) return undefined;
    // A branch tracking its own remote counterpart is not a base: judging a
    // change against the published copy of itself compares it to itself.
    const branch = await currentBranch(root);
    if (branch && (ref === branch || ref.endsWith(`/${branch}`))) return undefined;
    return ref;
  } catch {
    return undefined;
  }
}

/** Where `origin/HEAD` points, then the names a repository almost always uses. */
async function defaultBranches(root: string): Promise<string[]> {
  const out: string[] = [];
  try {
    const { stdout } = await execFileAsync('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: root });
    const ref = stdout.trim();
    if (ref) out.push(ref);
  } catch {
    // No origin, or it was never told where HEAD points. The guesses below are
    // still better than refusing to run in a repository with one branch name.
  }
  out.push('origin/main', 'origin/master', 'main', 'master');
  return out;
}

function resolveExecutor(input: {
  overrides: PrContextOverrides;
  event: GitHubEvent | undefined;
  pull: GhPullRequest | undefined;
}): { executor: DeclaredExecutor; executorOrigin: ExecutorOrigin } | { failure: PrContextFailure } {
  if (input.overrides.executor !== undefined) {
    if (!isDeclaredExecutor(input.overrides.executor)) {
      return {
        failure: {
          reason: `'${input.overrides.executor}' is not an executor this records can name.`,
          remedy: `Use one of ${DECLARED_EXECUTORS.join(', ')}.`,
        },
      };
    }
    return { executor: input.overrides.executor, executorOrigin: 'explicit' };
  }
  const login = input.event?.authorLogin ?? input.pull?.author;
  if (login) {
    const bot = executorForLogin(login);
    if (bot) {
      return {
        executor: bot,
        executorOrigin: input.event?.authorLogin ? 'github-actions-event' : 'gh-pull-request',
      };
    }
    // A login that is not a known bot is a person as far as this is concerned,
    // which is a statement about how to read the body, not about who they are.
    return {
      executor: 'human',
      executorOrigin: input.event?.authorLogin ? 'github-actions-event' : 'gh-pull-request',
    };
  }
  return { executor: 'unknown', executorOrigin: 'default' };
}

async function resolveClaim(
  root: string,
  input: {
    overrides: PrContextOverrides;
    event: GitHubEvent | undefined;
    pull: GhPullRequest | undefined;
    executor: DeclaredExecutor;
    base: string;
    notes: string[];
  },
): Promise<{ claim: PrContext['claim'] } | { failure: PrContextFailure }> {
  // Templated by a bot, or prose a person may have written. The second is read
  // for trailers only; see the field's own documentation.
  const trailersOnly = input.overrides.trailersOnly ?? !TEMPLATED_EXECUTORS.has(input.executor);

  if (input.overrides.claimsFrom) {
    try {
      const text = await readFile(input.overrides.claimsFrom, 'utf8');
      return { claim: { text, origin: input.overrides.claimsFrom, source: 'explicit', trailersOnly } };
    } catch (error) {
      return {
        failure: {
          reason: `Cannot read the claim text at ${input.overrides.claimsFrom}: ${error instanceof Error ? error.message : String(error)}.`,
          remedy: 'Point --claims-from at a readable file, or leave it off to use the pull request body.',
        },
      };
    }
  }

  if (input.event?.body !== undefined) {
    return { claim: { text: input.event.body, origin: 'pull request body (workflow event)', source: 'github-actions-event', trailersOnly } };
  }
  if (input.pull?.body !== undefined) {
    return { claim: { text: input.pull.body, origin: 'pull request body (gh)', source: 'gh-pull-request', trailersOnly } };
  }

  // No pull request to read: the change's commit messages are the only words it
  // wrote about itself. Trailers only, always — a commit message is prose.
  const messages = await commitMessages(root, input.base);
  if (messages) {
    input.notes.push('no pull request body was available, so the claim was read from this branch\'s commit messages');
    return { claim: { text: messages, origin: 'commit messages on this branch', source: 'commit-messages', trailersOnly: true } };
  }

  return { claim: { text: '', origin: 'nothing the change says about itself', source: 'none', trailersOnly } };
}

type GitHubEvent = {
  baseSha?: string;
  baseRef?: string;
  body?: string;
  authorLogin?: string;
};

/**
 * What the workflow event says, read from the file Actions wrote.
 *
 * Preferred over the `gh` CLI because it needs no token, no network and no
 * authentication, which is most of what "no account, no API key" means here.
 */
async function readGitHubEvent(env: NodeJS.ProcessEnv): Promise<GitHubEvent | undefined> {
  const file = env.GITHUB_EVENT_PATH;
  if (!file) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object') return undefined;
  const pull = (parsed as { pull_request?: unknown }).pull_request;
  if (!pull || typeof pull !== 'object') return undefined;
  const record = pull as Record<string, unknown>;
  const base = record.base as Record<string, unknown> | undefined;
  const user = record.user as Record<string, unknown> | undefined;
  return {
    baseSha: typeof base?.sha === 'string' ? base.sha : undefined,
    baseRef: typeof base?.ref === 'string' ? base.ref : undefined,
    body: typeof record.body === 'string' ? record.body : undefined,
    authorLogin: typeof user?.login === 'string' ? user.login : undefined,
  };
}

/**
 * The pull request this checkout is on, if `gh` is installed and signed in.
 *
 * Strictly a convenience for a local run: everything it returns is also
 * discoverable from the repository, less precisely. It is never required, it is
 * given a short timeout because `gh` can sit waiting on auth, and only three
 * fields are requested — this command has no business reading anything else
 * about the user's account.
 */
const defaultGhReader: GhReader = async root => {
  try {
    const { stdout } = await execFileAsync('gh', ['pr', 'view', '--json', 'baseRefName,body,author'], {
      cwd: root,
      timeout: 10_000,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    });
    const parsed = JSON.parse(stdout) as unknown;
    if (!parsed || typeof parsed !== 'object') return undefined;
    const record = parsed as Record<string, unknown>;
    const author = record.author as Record<string, unknown> | undefined;
    return {
      baseRefName: typeof record.baseRefName === 'string' ? record.baseRefName : undefined,
      body: typeof record.body === 'string' ? record.body : undefined,
      author: typeof author?.login === 'string' ? author.login : undefined,
    };
  } catch {
    return undefined;
  }
};

async function isGitRepository(root: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['rev-parse', '--git-dir'], { cwd: root });
    return true;
  } catch {
    return false;
  }
}

async function revParse(root: string, ref: string): Promise<string | undefined> {
  assertSafeRef(ref);
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: root });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function mergeBaseOf(root: string, base: string, head: string): Promise<string | undefined> {
  assertSafeRef(base);
  assertSafeRef(head);
  try {
    const { stdout } = await execFileAsync('git', ['merge-base', base, head], { cwd: root });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function currentBranch(root: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root });
    const name = stdout.trim();
    return name && name !== 'HEAD' ? name : null;
  } catch {
    return null;
  }
}

async function commitMessages(root: string, base: string): Promise<string | undefined> {
  assertSafeRef(base);
  try {
    const { stdout } = await execFileAsync('git', ['log', '--format=%B', `${base}..HEAD`], {
      cwd: root,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout.trim() ? stdout : undefined;
  } catch {
    return undefined;
  }
}

function failure(reason: string, remedy: string): { ok: false; failure: PrContextFailure } {
  return { ok: false, failure: { reason, remedy } };
}
