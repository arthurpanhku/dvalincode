# Intent deviation: implementation plan

Design doc for [IDP-1](spec/INTENT-DEVIATION.md). The profile is the contract;
this file is the order of work, the acceptance criteria each slice has to meet,
and the questions that could invalidate the whole approach.

**The problem.** FVP-1 settles *was the repair real* because "did the finding
go away" has a process to read an exit code from. *Does this change match what
a person expected* has none, so the same mechanism cannot be extended to it.
Asking a model instead reproduces exactly the defect FVP-1 exists to avoid, one
layer up: the reviewer is the same kind of system as the author, its output is
opinion rather than observation, and nothing about it accumulates.

**The approach.** Write the expectation down before the change as clauses with
decision procedures, detect departures mechanically, and name what nothing
examined so a human's attention goes there. The verifier never decides whether
a change is good; it decides whether the change stayed inside a standard that
predates it, and reports the rest as unexamined.

**Governance.** Every clause procedure is command execution and goes through
`registry.run` / `runGovernedProcess` like any other — no verifier-only path
(ID-11). Base rules resolve by narrowing, the same direction `src/core/policy.ts`
already enforces (ID-2). Records carry locations and hashes, never file
contents (ID-32). A class that could not be evaluated reports not determined
rather than clean (ID-18).

## Implementation status

A prototype covers slices 1, 2 and 4, and part of 3. It **claims no conformance
level**: no approval is bound to a contract hash (§ID-3, §ID-4), and it issues
an evaluation rather than a record (§7). Until both exist, the prototype is a
deviation and residue reporter, not a verifier under this profile, and its
output says so in those words.

| Slice | State |
|---|---|
| 1 · Contract resolution | Implemented. Standing rules are read with `git show <base>:dvalin.review.json`; a declaration may narrow them. Approval binding is not implemented. |
| 2 · Scope, governing surface, magnitude | Implemented. |
| 3 · Test integrity and undeclared cost | Test integrity implemented (deleted test, renamed out of the runner's selection, assertions removed from a surviving test). Undeclared cost reports `not-determined`. |
| 4 · Residue | Implemented. Changed lines a credited mapping did not exercise, as line ranges, with a hash an attestation could name. `--coverage` runs the contract's coverage command through the governed check path and credits its LCOV; `--lcov` reads a mapping this verifier did not produce and credits none of it. |
| 5 · Record, re-derivation, re-execution | Not implemented. `--json` prints an evaluation, not a record: no hash over it, no re-derivation. |
| 6 · Advisory lane, waivers, overrides | Not implemented. No model is consulted anywhere in the prototype. |

Invariants (§ID-14) report `not-determined` unless the contract declared none,
and behavioural claims (§ID-19) report `not-determined` always: neither has an
implementation, and §ID-18 forbids reporting an unevaluated class as clean.

Residue reaches `complete` only when every class was evaluated, which this
prototype cannot do: with three classes always reporting `not-determined`, the
best status available is `partial`, even for a change whose every line a
passing coverage run exercised. That is the §ID-22 rule working as written —
the status describes the evaluation, not the coverage percentage.

Test integrity departs from its slice's matrix in one way worth stating: the
prototype reports the class as evaluated and prints what it does not look for
as notes, rather than reporting `not-determined` for a framework it cannot
parse. It parses no framework at all — what it detects, it detects from the
diff and the path — so a clean result there is bounded by those notes and by
nothing stronger.

```sh
dvalin review --base origin/main
```

```sh
dvalin review --base origin/main --coverage
```

Exit status follows the project's convention: `0` when no deviation was
observed in the classes that ran, `5` when any was. A class that was not
determined does not fail the command — it is printed, because with four of
seven classes unimplemented a command that failed every run would carry no
information.

Code: [`src/review/contract.ts`](../src/review/contract.ts) (resolution and
narrowing), [`src/review/change.ts`](../src/review/change.ts) (the change, from
git), [`src/review/deviations.ts`](../src/review/deviations.ts) (the classes),
[`src/review/residue.ts`](../src/review/residue.ts) and
[`src/review/lcov.ts`](../src/review/lcov.ts) (residue and the mapping),
[`src/review/render.ts`](../src/review/render.ts), and
[`src/commands/review.ts`](../src/commands/review.ts). Tests:
[`tests/reviewContract.test.ts`](../tests/reviewContract.test.ts),
[`tests/reviewDeviations.test.ts`](../tests/reviewDeviations.test.ts),
[`tests/reviewResidue.test.ts`](../tests/reviewResidue.test.ts).

## Slices

### 1 · Contract resolution — implemented, less approval

A contract file in the repository supplies base rules; a per-change declaration
narrows them. Resolution emits the merged clause set, each marked decidable or
advisory, plus a JCS hash. Approval is a separate recorded act bound to that
hash.

| Scenario | Expected result |
|---|---|
| Per-change declaration widens a base rule (adds a path to scope the base forbids, drops a required check) | The widening clause is ignored and reported as a governing-surface deviation |
| The change under review edits the contract file itself | Base rules come from the base revision; the edit is a governing-surface deviation |
| A field is omitted entirely | Resolution fails; `unconstrained` must be explicit (ID-9) |
| A clause names no procedure | Accepted as advisory, never counted as checked |
| Contract edited after approval | Approval invalid; no record is issued as approved |
| Executor approves its own contract | Rejected; approval requires a party other than the executor |

### 2 · Scope, governing surface, magnitude — implemented

The three classes computable from the diff alone, reusing `diffScope.ts`.
Governing surfaces are recognized from the base revision's own configuration,
not from a hardcoded path list where the repository states them.

| Scenario | Expected result |
|---|---|
| A file outside declared scope is touched | Scope deviation naming the file |
| CI config, gate, policy, hooks, lockfile or manifest touched inside declared scope | Governing-surface deviation, reported separately from scope |
| Declared "one module", observed 40 files | Magnitude deviation, with both numbers and the threshold recorded |
| Pure rename across declared and undeclared paths | Reported with rename detection, not as unrelated add + delete |
| No history to diff against | Every class not determined; record states it |

### 3 · Test integrity and undeclared cost — test integrity implemented

Generalizes `evasion.ts` beyond security sinks, and adds the costs a change can
introduce without declaring them.

| Scenario | Expected result |
|---|---|
| Test deleted, skipped, or renamed out of selection | Test-integrity deviation naming the test |
| Assertions removed while the test still runs and passes | Test-integrity deviation |
| Check narrowed, threshold relaxed, or test selection reduced | Test-integrity deviation, and the base selection is used for the record's own checks |
| Runtime dependency added | Undeclared-cost deviation unless the contract permits it |
| New network destination, subprocess, dynamic evaluation, or credential read | Undeclared-cost deviation naming the kind and location, never the code |
| A test renamed and edited below git's rename-similarity threshold | Paired with its added twin from the diff's own content and judged as a rename, not reported as a deletion |
| Test framework the implementation cannot parse | Not determined, with the reason |

### 4 · Residue — implemented

The part the profile exists for: the changed regions no clause, class, or check
exercised, with a coverage status and a hash a human attestation can bind to.

| Scenario | Expected result |
|---|---|
| Change fully covered by executed clauses and checks | Residue empty, coverage `complete` |
| A clause procedure failed to run | Residue includes its regions, coverage `partial` |
| Implementation cannot map a check to the lines it exercised | Those regions are residue, not coverage, and status is `unknown` where mapping is impossible |
| Reviewer-facing surface | Deviation result never shown without residue beside it (ID-24) |
| Record presented as a review | Refused unless a human attestation naming the residue hash exists |

### 5 · Record, re-derivation, re-execution — not implemented

The record format, its hash, and `verify-change` / re-execution against a base
revision. Canonicalization and signature machinery are reused from
`fixRecord.ts`; no second implementation (ID-29).

| Scenario | Expected result |
|---|---|
| Record edited and hash recomputed to match | Per-class re-derivation from stored observations fails |
| Deviation stored without its observation or threshold | Rejected at issue time (ID-28) |
| Re-derivation offline, no workspace, no network | Succeeds; failure distinguishable from malformed input and internal error |
| Re-execution on a runner | Base rules re-resolved from base; claim's deviations, residue and waivers ignored as inputs |
| All deviations waived | Record stays distinguishable from one with none |
| Clean evaluation | Still issued as a record (ID-31) |

### 6 · Advisory lane, waivers, overrides — not implemented

Models enter here and nowhere else. A question is anchored to a location and
carries a proposed executable check; a waiver names its grantor; an override
records a reason class.

| Scenario | Expected result |
|---|---|
| Advisor emits an approval or marks a deviation accepted | Refused; advisory output cannot alter a deviation result |
| Advisory output present | Stored marked unverified; residue unchanged |
| Advisory question promoted to a clause | Becomes a decidable clause with a procedure, requiring declarant approval |
| Reviewer rejects a clean change | Override recorded with a reason class; the issued record is not altered |
| Statistics surface | Reports residue volume, override rate, and reason classes promoted — never "changes reviewed" |

## Open questions

These are not details. The first one decides whether the rest is worth
building.

1. **Can a contract be approved cheaply enough?** The whole design rests on a
   human approving a standard instead of reading a diff. If approving one
   costs more than skimming the change, nobody will, and the contract will end
   up generated by the executor and rubber-stamped — which is the executor
   setting its own goalposts with extra steps. The honest test is a measured
   one: time to approve a contract against time to review the same change, on
   real pull requests. A plausible answer is that most contracts must come from
   standing base rules, with the per-change part reduced to scope and
   magnitude, which a person can confirm in seconds.
2. **Is residue precise enough to be useful?** Too coarse and every change is
   almost entirely residue, which tells a reviewer nothing they did not know.
   Building it showed three things. A project without coverage instrumentation
   gets residue equal to its whole change, which is true and nearly useless —
   the feature's value is bounded by how well a repository's own checks are
   wired. Removed lines can never be credited by any mapping, so a deletion-
   heavy change is residue by construction. And only a mapping the verifier
   ran itself may be credited, which rules out the convenient path of reading
   the coverage file CI already produced. Whether what remains is actionable
   is an empirical question per ecosystem, and the measurement has not been
   done.
3. **False deviations on honest refactors.** Renames, module moves, and
   mechanical codemods touch wide areas legitimately. If the scope and
   magnitude classes fire on all of them, the classes get disabled. Rename
   detection and change-kind declarations are the mitigation; their accuracy is
   unknown until measured.
4. **API surface extraction is per language.** Exported-symbol invariants need
   a real extractor for each language, and a shallow one produces confident
   wrong answers. Languages without one must report not determined — which is
   correct and also means the class carries no weight there.
5. **Where does the per-change declaration live?** A file in the change, a
   pull-request field, or the agent's session record. Each has a different
   tamper story, and only the approval binding (ID-4) makes any of them safe.
6. **Does this stay vendor-neutral in practice?** The profile is written so
   another tool can implement it, but residue and clause procedures lean on
   knowing how a project's checks run. If the only workable implementation is
   one that also runs the checks, the neutrality claim weakens and the profile
   should say so.

## What is deliberately not in scope

- **Judging whether a change is well designed.** Taste, architecture fit, and
  readability are not decidable, do not become decidable by being handed to a
  model, and are precisely what residue hands to a human.
- **A model-produced verdict in any form**, including a confidence score that
  a reader would treat as one.
- **Blocking merges on advisory output.** The advisory lane produces questions;
  a gate that blocks on them turns unverified opinion into enforcement, which
  is the practice this profile exists to replace.
