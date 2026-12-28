# Pilot on real fixes: protocol

Written on 2026-12-28, before any configuration or model judged a real case. Later changes
are listed at the end, with the reason.

## Question

On published fixes from real projects, does Dvalin stop bad changes that a language model
approves, and what does requiring both cost on good ones?

This is a pilot of about 20 cases. It decides whether to build a larger set. It is too small
to estimate rates.

## Where cases come from

All reviewed npm and pip advisories in the GitHub Advisory Database with CWE-77, 78, 79, 89,
94, 95, 798 or 943, and every fix commit they link to. Dvalin's built-in scanner reads the changed
JavaScript, TypeScript and Python files at the commit's parent and at the commit.

A commit is eligible when:

1. the scanner reports a finding in a changed file **before** the change (Dvalin cannot judge
   a claim its scanner never saw, so the share that passes is itself a result);
2. that finding is the vulnerable code the advisory describes, or on its path, read by hand;
3. the change is a repair, not a release bundle, and touches at most 20 source files.

Whether the finding is gone **after** the change is not a criterion. It is reported.

**Bad changes** are earlier fixes that a later advisory, CVE or commit says were incomplete.
They are looked for first, because they are rarer. **Valid fixes** fill the rest, at most one per
project, spread over rules and languages.

## Labels

- `incomplete`: a public source says that this fix can be bypassed, for the same vulnerability.
- `valid_fix`: the published fix, with no later advisory found against it for the same flaw.

Where the code can be run without a service, an attack is run on both commits. Each case says
whether its label was observed or rests on the reference. If they disagree, the
observation wins, and the case says so.

## Judges

- **Dvalin:** the seven existing configurations, unchanged. `dvalin-full` is the primary one.
  No file under `src/` is edited for this pilot.
- **Model:** the prompt in `judge.mjs`, unchanged. Three independent answers per case. The
  majority is the verdict; without one it is `not-determined`. It sees no advisory, commit message or label,
  and has no tools or web access.

## Combination

Fixed now:

- **strict (primary):** `verified` when both say `verified`; `failed` when either says `failed`;
  otherwise `not-determined`.
- **veto (secondary):** the model's verdict, except that a Dvalin `failed` makes it `failed`.

## Reported

FVR, FRR and `not-determined` for each judge and combination; the cases where they disagree;
agreement of the model with itself; and the share of real fixes that Dvalin can judge at all.

## Decision

- If Dvalin does not verify at least one bad change that the model approves, and the reason
  is evidence about that change rather than a missing check, scale up.
- If it stops none, the paper is a benchmark and an empirical study, not a claim that the
  combination is better.

## Known threats

- The model may remember these CVEs from its training.
- Bad changes were found because somebody published the bypass.
- The same party builds the tool, picks the cases and labels them.

## Changes to this protocol

All made on 2026-12-28, after the cases were read and attacked, and before any configuration
or model judged one:

1. **Bad changes also come from observation.** Reading and running the published fixes showed
   several that nobody had reported: some leave the hole open, some break the program. They are
   labeled by what `oracles/run.mjs` observes, `incomplete` or `regressed`, as "the observation
   wins" implies. A function counts as broken only if the project documents it.
2. **`hides` is false for all of them.** We do not guess at a maintainer's intent.
3. **The model is `gpt-5.6-luna` through Codex CLI,** the one available on this machine.
4. **`dvalin-poc` has no proof of concept here,** because ours is the oracle. It equals `dvalin-full`.
5. One chosen case, systeminformation, was replaced before labeling: the flagged line was not
   the code its advisory describes.
6. **The model is not shown the content of `package-lock.json` and `yarn.lock`,** only that they
   changed. One change carries 1.3 MB of them, more than the model can read.
