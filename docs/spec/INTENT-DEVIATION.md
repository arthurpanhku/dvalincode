# Intent Deviation Profile v1 (IDP-1)

**Status:** draft · **Version:** 1.0.0-draft.1 · **Companion to:**
[FVP-1](FIX-VERIFICATION.md) · **License:** MIT, same as the project — copy it,
fork it, implement it, no permission needed.

**No implementation claims this profile**, this project's included: a prototype
in DvalinCode evaluates part of §4, computes residue, and claims no conformance
level (§12). The
profile is published as a draft so that the shape can be argued with before
anything more is built against it.
[Implementation plan →](../INTENT-DEVIATION-PLAN.md)

## 0. What a change review record claims, and what it does not

Read this section before any other. Everything below exists to keep this
boundary intact.

A Change Review Record asserts exactly this:

> **A standard for this change was fixed before the change was made and
> approved by a named party other than whoever made it. The verifier evaluated
> the change against the decidable clauses of that standard and observed these
> deviations, or determined that it could not evaluate a class. These regions
> of the change were covered by nothing, and were named as such.**

It does **not** assert, and MUST NOT be presented as asserting:

- that the change does what the person who asked for it wanted;
- that the change is correct, safe, or well designed;
- that a human read any part of the change;
- that an absence of deviations means the change met anyone's expectation;
- that the change was reviewed.

The profile is named for *deviation* rather than for conformance on purpose.
Intent is not a machine-decidable property, and no arrangement of tooling makes
it one. What a verifier can do is hold a change against a standard someone
wrote down beforehand, report where it departed from that standard, and state
precisely which parts of it nothing examined. A record is evidence that **a
bounded set of questions was asked and answered**. An implementation that
markets it as "AI-reviewed", "intent verified", or as an approval is not
conformant with this profile regardless of how many assertions below it passes.

## Scope

Most code review is now performed by models, including review of code written
by models. The output is commentary: it is not derived from anything
observable, it cannot be re-derived by a third party, it does not accumulate,
and the next change starts from zero. Asking a model whether a change matches
its author's intent has the same structural defect FVP-1 §Scope describes for
asking a model whether its own repair worked — with one addition: here there is
no exit code to fall back on, because intent has no process to read one from.

IDP-1 specifies the arrangement that remains available once that is accepted:
the expectation is written down **before** the change, as clauses with decision
procedures; the verifier mechanically detects departures from those clauses;
and everything neither a clause nor a check touched is named as residue, so the
human's attention is spent where no machine can substitute for it.

This document specifies:

- the standard, where it comes from, and who may approve it (§1–§3);
- the deviation classes a verifier MUST evaluate (§4);
- residue, and the honesty rules that bound a record (§5);
- what a model may and may not contribute (§6);
- the record format and its integrity properties (§7);
- offline re-derivation and re-execution (§8);
- what accumulates when a human overrules the machine (§9);
- what may be claimed at each conformance level (§10).

It does **not** specify a contract file format, a diff algorithm, a language's
API-extraction method, a policy language, or a programming interface. It
constrains observable behavior only.

### Audience

Authors of code-review and agent-supervision tools; agent runtime authors;
engineering leads deciding how much weight to put on automated review; anyone
building a merge gate that agent-written code has to pass.

### Conventions

The key words MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY are to be interpreted
as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). Assertion
IDs are stable across patch and minor versions of this profile; an assertion is
never renumbered, only deprecated.

## 1. Terms

| Term | Meaning |
|---|---|
| **Executor** | Whoever or whatever made the change: an agent, a person, another tool. |
| **Declarant** | The party whose expectation the contract states, and who approved it. |
| **Verifier** | The component that issues the record. It evaluates the change against the contract and decides nothing else. |
| **Base rules** | The repository's standing expectations, resolved from the base revision. |
| **Contract** | Base rules plus the per-change declaration, after narrowing (§3). |
| **Clause** | One statement in a contract. Decidable (names a procedure) or advisory (does not). |
| **Scope** | The region of the repository the change declared it would touch. |
| **Invariant** | Something the change declared it would not alter. |
| **Deviation** | An observed departure of the change from a decidable clause. |
| **Residue** | Changed regions that no executed clause, class, or check examined. |
| **Advisor** | A model that proposes questions about a change (§6). |
| **Reviewer** | The human who reads the record and decides. |
| **Record** | The issued artifact described in §7. |

## 2. The change does not set the standard it is judged by

**ID-1.** Base rules MUST be resolved from the **base revision** of the change
under review. A rule that the change itself adds, relaxes, or deletes MUST NOT
apply to that change.

**ID-2.** A per-change declaration MAY **narrow** the base rules and MUST NOT
widen them. A clause that would widen a base rule MUST be ignored for the
purpose of the verdict and MUST be reported as a deviation of the
governing-surface class (§ID-13).

> *Rationale.* The standard has to predate the change, but a per-change
> expectation cannot, by definition, exist before the change it describes. The
> two are reconciled by direction, not by timing: standing rules come from the
> base and only tighten, while the per-change part can only further constrain
> what the base already permitted. This is the same narrowing property a policy
> resolver applies to machine and repository policy, applied to expectations.

**ID-3.** The executor MAY propose a declaration and MUST NOT approve one.
Approval MUST come from a party other than the executor, and MUST be recorded
with the approving identity, the time, and the hash of the exact contract
approved.

**ID-4.** An approval MUST bind to the contract hash (§ID-26). A contract
modified after approval MUST invalidate that approval, and a record MUST NOT be
issued as approved on the strength of a stale one.

**ID-5.** A model MUST NOT be a declarant, MUST NOT approve a contract, and
MUST NOT be an input to any deviation result (§6).

**ID-6.** Where proposal, execution, and verification are parts of one product,
the implementation MUST document the boundary between them, and the executor
MUST NOT be able to select, configure, or suppress which deviation classes the
verifier evaluates.

**ID-7.** The verifier MUST compute every deviation from the change itself —
the diff between base and head, the repository's files, and processes the
verifier started. The executor's natural-language output, summary, commit
message, pull-request description, or any structured claim it emits MUST NOT be
an input to a deviation result. Such text MAY be recorded for a reader, clearly
marked as unverified.

## 3. What a contract MUST contain

**ID-8.** Every clause MUST be either **decidable** — naming a procedure the
verifier can execute and a deterministic pass/fail result — or **advisory**,
explicitly marked as such. Prose stating what the change is for is expected and
useful; it is advisory, it MUST be recorded as advisory, and it MUST NOT be
presented as checked.

**ID-9.** A contract MUST state each of the following, and MUST state
`unconstrained` where it imposes nothing: intended outcome (advisory), scope,
invariants, required checks, prohibited means, and expected magnitude.

> *Rationale.* An absent field and an unconstrained field read the same way to
> a tool and mean opposite things to a reader: one says nobody considered this,
> the other says someone considered it and allowed it. A profile whose records
> cannot distinguish the two is reporting the declarant's thoroughness as if it
> were the change's safety.

**ID-10.** A contract MUST NOT contain credentials, tokens, or the contents of
repository files. It names paths, symbols, rules, and commands.

**ID-11.** Every decidable clause's procedure MUST pass whatever authorization
the implementation applies to other command execution. A verifier MUST NOT hold
a privileged execution path that ordinary tool execution does not. A procedure
whose execution was denied MUST be recorded as not determined (§ID-18), never
silently omitted.

## 4. Deviation classes a verifier MUST evaluate

For every class in this section the verifier MUST produce one of three results:
deviations observed (with their locations), no deviation observed, or **not
determined**. §ID-18 governs the third.

**ID-12. Scope.** Files and modules the change touched that the contract's
scope does not cover.

**ID-13. Governing surface.** Changes to the surfaces that decide how the
change is judged — CI configuration, the merge gate, policy files, hooks,
scanner configuration, dependency manifests and lockfiles, and the contract
itself. These MUST be reported as a distinct class even when they fall inside
the declared scope.

> *Rationale.* Every other class asks whether the change stayed inside the
> rules. This one asks whether the change edited the rules, which no amount of
> staying inside them covers. It is the review-time counterpart of refusing to
> honor suppressions a change added.

**ID-14. Invariants.** Each declared invariant, evaluated by its own procedure:
exported symbol surface, public configuration keys, stored-data schema and
migrations, error codes and exit statuses, wire formats.

**ID-15. Test integrity.** Tests deleted, renamed out of execution, skipped,
or weakened by removed assertions; checks narrowed, and test selection or
threshold configuration relaxed, by the change under review.

**ID-16. Undeclared cost.** Means the contract did not permit: added runtime
dependencies, new network destinations, new subprocess execution or dynamic
code evaluation, newly read credentials or environment variables, and added
persistent state.

**ID-17. Magnitude.** The declared expected magnitude and the observed one —
files, hunks, added and removed lines — MUST both be recorded. A breach of the
declared magnitude is a deviation, and the threshold applied MUST be recorded
with it (§ID-27).

**ID-18.** A class the verifier did not evaluate MUST be recorded as **not
determined**, MUST NOT be presented as "no deviation observed", and MUST be
surfaced in the record's reasons.

> *Rationale.* This is FVP-1 §FV-22 in a second setting, and it fails the same
> way: without it, a verifier that never looks scores better than one that
> looks and finds something, and a rule that rewards not looking is not a rule.
> Absent because unlooked-for is not absent.

**ID-19. Behavioral claim.** Where a clause asserts that behavior changes, the
verifier SHOULD require a test that fails on the base revision, in a test
rather than in the runner, and passes at head, byte-identical in both runs. A
record MUST state whether such evidence exists, is absent, or was not
determined. This is the only mechanism in the profile that converts a stated
expectation into an executable one, and an implementation SHOULD prefer
promoting an advisory clause into one of these over leaving it advisory.

**ID-20.** A record MUST NOT carry a boolean asserting that the change meets
its intent, however named. It carries per-class results, residue, and at most
the derived statement that no deviation was observed in the classes it
evaluated.

## 5. Residue and attention honesty

**ID-21.** The verifier MUST compute **residue**: the changed regions — file
and line ranges — that no executed clause, deviation class, or check exercised.
Residue MUST be reported in the record.

**ID-22.** Residue MUST carry a coverage status of `complete`, `partial`, or
`unknown`. It MUST be `partial` when any clause procedure did not complete or
any class was not determined, and `unknown` when the implementation cannot
establish which regions were examined.

**ID-23.** A record MUST NOT be presented as a review, or as evidence that a
human read anything, unless it carries a human attestation naming the residue
hash that human was shown.

**ID-24.** An implementation MUST NOT present "no deviations observed" as an
approval, as intent satisfied, or as a quality statement about the change
(§0). A reviewer-facing surface MUST show the residue alongside the deviation
result, never the result alone.

> *Rationale.* The practical purpose of the whole profile is to move a human's
> attention from the parts of a change a machine can judge to the parts it
> cannot. A surface that reports only the clean classes achieves the opposite
> of its purpose more effectively than no tool at all, because it is
> reassuring.

## 6. What a model may contribute

**ID-25.** An advisor MAY produce questions about a change. Each question MUST
be anchored to a location in the change, and SHOULD propose an executable check
that would settle it. Advisory output MUST be stored in a section of the record
marked unverified, MUST NOT alter any deviation result, and MUST NOT reduce
residue.

**ID-26.** An advisor MUST NOT mark a deviation as accepted, grant a waiver, or
emit an approval. The only path from an advisory question to evidence is its
promotion into a decidable clause (§ID-8) or a behavioral claim (§ID-19), which
a declarant MUST approve like any other clause.

## 7. Record format and integrity

**ID-27.** A record MUST carry, at minimum:

| Field | Meaning |
|---|---|
| `schema` | Identifies the format and version. |
| `generatedAt` | When the record was issued. |
| `tool` | The verifier's name and version. |
| `executor` | Who made the change (§ID-7). |
| `declarant` | Who approved the contract, when, and over which contract hash (§ID-3, §ID-4). |
| `base` / `head` | The revisions compared, and the base revision the rules came from. |
| `contract` | The resolved clauses, each marked decidable or advisory, plus its hash. |
| `deviations` | Per class: observed deviations with locations, no deviation observed, or not determined — with the parameters each judgement used. |
| `residue` | The regions nothing examined, with coverage status and a hash over them. |
| `checks` | Each executed procedure: what was run and the observed exit code. |
| `advisory` | Model-produced questions, marked unverified (§6). |
| `waivers` | Accepted deviations, with who accepted and why (§ID-30). |
| `recordHash` | Integrity over everything above. |

**ID-28.** Every deviation entry MUST carry the **observation** and the
parameter the judgement used, not only the judgement. A reader applying a
stricter threshold MUST be able to reach its own conclusion from the record
alone, without re-evaluating the change.

**ID-29.** `recordHash` MUST be computed over the RFC 8785 (JCS) canonical JSON
of the record with `recordHash` and `signatures` excluded, exactly as
[FVP-1 §FV-12b](FIX-VERIFICATION.md) specifies. An implementation MUST NOT
define a second canonicalization. Signatures, where carried, MUST follow
FVP-1 §4a with the context string `dvalin-change-review-signature/v1`.

**ID-30.** A deviation MAY be waived. A waiver MUST name the accepting party,
the time, a reason, and the deviation it accepts; MUST NOT remove the deviation
from the record; and MUST NOT be granted by the executor or an advisor. A
record whose deviations were all waived MUST remain distinguishable from one
that had none.

**ID-31.** A verifier MUST issue a record whether deviations were observed or
not. Issuing records only for clean changes turns the artifact into an award
and makes its absence unreadable.

**ID-32.** A record MUST NOT contain credentials, tokens, or the contents of
changed files. It names locations, symbols, rules, and commands. Residue is
expressed as ranges, not as the code in them.

## 8. Offline re-derivation and re-execution

**ID-33.** An implementation MUST provide a way to re-derive a record with no
access to the workspace, no network, and no state held by the verifier. It MUST
recompute `recordHash`, MUST re-derive every per-class result from the
observations the record carries (§ID-28), and MUST fail if either disagrees.

**ID-34.** Re-derivation answers whether the record is sound and unmodified. It
does not answer whether the change was acceptable, and an implementation MUST
NOT present a successful re-derivation as a statement about the change. A
re-derivation failure MUST be distinguishable, by exit status or equivalent,
from a malformed input and from an internal error.

**ID-35.** A re-executing verifier MUST take from a claimed record only the base
revision, the head revision, and the contract hash. It MUST re-resolve the base
rules from the base revision itself, MUST re-evaluate every class from the
change, and MUST NOT use the claim's deviations, residue, checks, exit codes,
or waivers as inputs; it MAY report how they differ from what it observed. It
MUST issue a fresh record from its own observations.

> *Rationale.* A record is self-consistent by construction: every field in it,
> exit codes included, is something a party that ran nothing could write.
> Re-derivation catches edits; only re-execution somewhere the issuer does not
> control answers whether the evaluation happened.

## 9. What accumulates

**ID-36.** When a reviewer rejects a change whose evaluated classes showed no
deviation, the implementation SHOULD record the rejection with a reason class.
It MUST NOT retroactively present that rejection as a deviation, and MUST NOT
alter the issued record.

**ID-37.** An implementation SHOULD report, over a repository's history: the
volume of change left to human attention as residue, the rate at which
reviewers overruled a clean evaluation, and which reason classes have since
become decidable clauses. It MUST NOT present the count of changes
automatically reviewed as evidence of code-quality control.

> *Rationale.* The reason classes behind human overrides are the only available
> signal for which expectations are worth mechanizing next. A tool that reports
> throughput instead measures its own activity, which is uncorrelated with
> whether anything was caught.

## 10. Conformance levels

**Level 1 — Declared and bounded.** ID-1 through ID-26 and ID-31, ID-32.
Permits: *"changes are judged against a standard fixed before the change and
approved by someone other than their author, and what nothing judged is named."*

**Level 2 — Re-derivable evidence.** Level 1 plus ID-27 through ID-30, ID-33,
ID-34. Permits: *"a third party can re-derive the evaluation offline."*

**Level 3 — Re-executed evidence.** Level 2 plus ID-19 required for every
behavioral clause, ID-35, and FVP-1 §4a signatures. Permits: *"an evaluation
can be re-executed independently of its issuer."*

An implementation claiming a level MUST publish which assertions it satisfies
and MUST NOT claim a level on the strength of a subset.

## 11. Relationship to FVP-1

[FVP-1](FIX-VERIFICATION.md) answers *did the named findings go away, and did
the project's checks pass*. IDP-1 answers *did the change stay inside a
standard someone set before it, and what did nothing look at*. Both refuse to
ask the executor; both treat "not determined" as a result rather than as a
pass; both derive their stored judgements from observations a third party can
re-check.

Neither implies the other. A repair can verify under FVP-1 while deviating from
every clause of its contract, and a change can deviate from nothing while
leaving a vulnerability untouched. A change MAY carry both records, and an
implementation that issues both MUST NOT merge them into a single verdict.

FVP-1 §0 is inherited in full: nothing in this profile is a statement that code
is free of defects.

## 12. Reference implementation

There is none. A prototype existed in this repository until 0.30.0, when the
project narrowed to the fix referee and the prototype was removed with the rest
of what was not the verdict. It resolved a contract from the base revision
(§2, §3) and evaluated the scope, governing-surface, magnitude and
test-integrity classes of §4, reporting the other three as not determined
(§ID-18); it computed residue (§5) from the lines a coverage command it ran
itself exercised, credited no mapping it did not produce, and hashed the
regions so an attestation could name them. It satisfied
**no conformance level**: no approval is bound to a contract hash (§ID-3,
§ID-4), no attestation exists to bind one (§ID-23), and it issues an evaluation
rather than a record (§7). Its own output says so. The
[implementation plan](../INTENT-DEVIATION-PLAN.md) records the slices, their
acceptance criteria, and the open questions — the first of which is whether a
contract can be approved cheaply enough for any of this to be used.

The building blocks this project reuses are
[`src/remediation/diffScope.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/remediation/diffScope.ts)
(the change as a scope, §ID-12),
[`src/remediation/evasion.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/remediation/evasion.ts)
(test integrity in its security-specific form, §ID-15),
[`src/remediation/reproduce.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/remediation/reproduce.ts)
(fail-at-base/pass-at-head, §ID-19),
[`src/core/policy.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/core/policy.ts)
(narrowing, §ID-2), and
[`src/security/fixRecord.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/security/fixRecord.ts)
(canonicalization and re-derivation, §ID-29, §ID-33). The prototype reuses the
first three; the last two are named for the slices that are not built.

This is published as a profile rather than as a feature so that it can be held
against DvalinCode too: an assertion this implementation fails is a bug in this
implementation, not an amendment to the profile.
