import { EXIT, type ExitCode } from '../core/exitCodes.js';

/**
 * The one word every surface says.
 *
 * Before this existed, the same question had a different vocabulary on every
 * surface: a fix record rendered `VERIFIED` / `NOT VERIFIED`, a referee run
 * rendered `CONFIRMED` / `NOT CONFIRMED` / `NOT DETERMINED`, the Action
 * emitted `referee-confirmed` beside `referee-determined` and left the reader
 * to combine them, and the MCP tool returned a bare `verified: boolean` with
 * no way to say "nothing was determined". Four spellings of one judgement is
 * four chances for a reader to take the weakest evidence for the strongest
 * claim — which is the single failure this project exists to prevent.
 *
 * - `verified` — the findings under judgement were present, a re-scan no
 *   longer reports them, the checks Dvalin ran passed, and nothing in the
 *   change looks like hiding a finding instead of fixing it.
 * - `failed` — something concrete went wrong: a target remains, the change
 *   introduced a finding at or above the gate, a check failed that was
 *   not failing before, the change shows signs of evasion, or a claim it made
 *   about itself was false.
 * - `not-determined` — there was nothing checkable to judge, or what would
 *   have judged it could not run or was failing already. Never a synonym for
 *   `verified`: "no problem was found" and "the repair was shown to work" are different sentences.
 *
 * A concrete negative outranks "could not tell": a change that introduced a
 * finding has been judged, whatever else about it was indeterminate.
 */
export const VERDICTS = ['verified', 'failed', 'not-determined'] as const;

export type Verdict = (typeof VERDICTS)[number];

/** How a verdict is spelled in a terminal, a job summary or a PR comment. */
export const VERDICT_LABEL: Record<Verdict, string> = {
  verified: 'VERIFIED',
  failed: 'FAILED',
  'not-determined': 'NOT DETERMINED',
};

/** The marker that goes with the label where a surface renders one. */
export const VERDICT_ICON: Record<Verdict, string> = {
  verified: '✅',
  failed: '❌',
  'not-determined': '➖',
};

/**
 * The exit code each verdict leaves behind.
 *
 * `not-determined` has its own code on purpose. It used to exit 0, which is
 * the one reading it must never have: a pipeline that treats 0 as "safe to
 * merge" would have merged on the strength of a run that judged nothing. A
 * workflow that wants to let those through treats 6 as a pass deliberately,
 * which is a decision someone made rather than one the exit code made for them.
 */
export const VERDICT_EXIT: Record<Verdict, ExitCode> = {
  verified: EXIT.ok,
  failed: EXIT.gateNotMet,
  'not-determined': EXIT.notDetermined,
};

/** One line a reader can act on, for the surfaces that print a merge recommendation. */
export const VERDICT_MERGE_ADVICE: Record<Verdict, string> = {
  verified: 'The repair held up here. Merge on the evidence below, not on this word alone.',
  failed: 'Do not merge on this evidence: what follows is what did not hold up.',
  'not-determined': 'Nothing about a repair was established here. Merge on review, not on this run.',
};

export function isVerdict(value: unknown): value is Verdict {
  return typeof value === 'string' && (VERDICTS as readonly string[]).includes(value);
}

/**
 * Fold the flags a verifier tracked into the verdict.
 *
 * Takes flags, never prose: every rule in this codebase that decides something
 * reads booleans its evaluator set, so that what blocks a verdict can never
 * depend on how a sentence was worded.
 */
export function verdictOf(input: { verified: boolean; failed: boolean; undetermined: boolean }): Verdict {
  if (input.verified) return 'verified';
  return input.failed ? 'failed' : input.undetermined ? 'not-determined' : 'failed';
}
