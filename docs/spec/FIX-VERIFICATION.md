# Fix Verification Profile v1 (FVP-1)

**Status:** draft · **Version:** 1.0.0-draft.3 · **Machine-readable:**
[`docs/spec/fix-record.schema.json`](https://github.com/arthurpanhku/dvalincode/blob/main/docs/spec/fix-record.schema.json) ·
**License:** MIT, same as the project — copy it, fork it, implement it, no permission needed.

## 0. What a fix record claims, and what it does not

Read this section before any other. Everything below exists to keep this
boundary intact.

A Verified Fix Record asserts exactly this:

> **These named findings were present in a scan of this code. After a change,
> a re-scan by the verifier no longer reported them, and these named commands
> were executed by the verifier, which observed these exit codes.**

It does **not** assert, and MUST NOT be presented as asserting:

- that the code is free of vulnerabilities;
- that the change is correct, or that it preserves behavior;
- that the scanners were capable of finding the class of defect in question;
- that anything outside the recorded coverage was examined at all.

A record is evidence about a *procedure that was carried out*. It is not a
safety certificate, and an implementation that markets it as one is not
conformant with this profile regardless of how many assertions below it passes.

## Scope

When an agent writes a repair for a security finding, someone has to decide
whether the repair worked. In most tools that decision is made by asking the
model that produced the repair — directly, or by parsing its own summary of what
it did. That is the one question a model is structurally least able to answer
against its own interest, and no amount of prompt wording changes it.

FVP-1 specifies an arrangement where the decision does not depend on the
repairer at all, and where the resulting record can be re-derived by a third
party who trusts neither the repairer nor the verifier's own report of itself.

This document specifies:

- the roles and the separation between them (§1–§2);
- what a conformant verifier MUST do before issuing a record (§3);
- the record format and its integrity properties (§4);
- how a record is re-derived offline (§5);
- coverage and the honesty rules that bound a claim (§6);
- signatures, and re-execution against a base revision (§4a, §5a);
- what may be claimed at each conformance level (§7).

It does **not** specify a scanner, a rule format, a policy language, an audit
format, or a programming interface. It constrains observable behavior only. An
implementation with a completely different architecture can be conformant.

### Audience

Authors of security-scanning and auto-remediation tools; agent runtime authors;
security reviewers deciding how much weight to put on an automated fix; anyone
building a release gate that agent-written code has to pass.

### Conventions

The key words MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY are to be interpreted
as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). Assertion
IDs are stable across patch and minor versions of this profile; an assertion is
never renumbered, only deprecated.

## 1. Terms

| Term | Meaning |
|---|---|
| **Executor** | Whoever or whatever edited the code: an agent, a person, another tool. |
| **Verifier** | The component that issues the record. It re-scans, runs the checks, and decides the verdict. |
| **Target** | A finding the repair is meant to eliminate, identified by a fingerprint stable under small edits. |
| **Check** | A command belonging to the project — its tests, type checker, build — executed by the verifier. |
| **Observed exit code** | An exit code the verifier read from a process it started itself. |
| **Coverage** | What the scan actually examined, and what it did not. |
| **Record** | The issued artifact described in §4. |
| **Trust parameters** | The public roots and log keys a signature is checked against. The same for every record; specific to none. |
| **Signing identity** | The subject a signing certificate names, together with the issuer that authenticated it. |

## 2. Separation of executor and verifier

**FV-1.** The verifier MUST determine the verdict without consulting the
executor. Specifically, the executor's natural-language output, self-report,
summary, or any structured claim it emits MUST NOT be an input to the verdict.

**FV-2.** The executor's identity MUST be recorded and MUST NOT affect the
verdict. A record produced for a repair written by a person and one written by
an agent are evaluated identically.

> *Rationale.* If the identity of the repairer changed the standard of proof,
> the record would be measuring reputation rather than the repair. Recording the
> executor is still useful — a reviewer may want to know — so the requirement is
> that it be present and inert, not that it be absent.

**FV-3.** The verifier MUST start every check process itself and read the exit
code from that process. Accepting an exit code, test result, or pass/fail
verdict reported by another party does not satisfy this profile.

**FV-4.** Where the verifier and the executor are parts of one product, the
implementation MUST document the boundary between them and MUST NOT allow the
executor to configure, select, or suppress the checks the verifier runs.

## 3. What a verifier MUST do before issuing a record

**FV-5.** The verifier MUST re-scan the code after the change, using at least
the engines that produced the targets.

**FV-6.** The verifier MUST determine, per target, whether it is still present,
using a fingerprint that is not defeated by the finding moving within a file or
by its message being reworded.

**FV-7.** The verifier MUST attempt the project's own checks and MUST record
each one it ran with the command and the observed exit code.

**FV-7a.** A verifier MAY run a check that did not pass again on the base
revision. If everything that failed after the change also failed there, it MAY
record the base run's exit code as `before` on that check. It MUST compare the
individual failures, not only the exit codes, and MUST NOT record `before` when it
could not name them, or when the base revision ran with dependencies the change
altered. Such a check still did not pass, so FV-10 applies and the record MUST be
`verified: false`; an implementation MAY then report the result as not determined
rather than as a failure of the repair.

> *Rationale.* A project with one test that always fails would otherwise have every
> repair reported as failed. The check says nothing against the change. It says
> nothing for it either, since a test that fails anyway cannot show new damage.

**FV-8.** A project for which the verifier could execute **no** check MUST NOT
receive a verified record. An unverifiable repair is not a verified one, and
"there was nothing to run" is not a pass.

**FV-9.** Every check command MUST pass whatever authorization the implementation
applies to other command execution. A verifier MUST NOT hold a privileged path
that ordinary tool execution does not. A denied command MUST be recorded as a
check that did not pass, never silently omitted.

**FV-10.** The verdict MUST be `verified: false` if any of the following hold:
any target is still present; any executed check did not pass; no check was
executed.

**FV-10a.** *(v2)* The verdict MUST also be `verified: false` if the repair
introduced a finding at or above the gate's threshold that the originating scan
did not report, **or** if the verifier did not determine what the repair
introduced.

> *Rationale.* A repair is a change, and a change does two things: it removes
> what it was aimed at, and it may add something that was not there. FV-10 only
> asks the first. A verifier that removes an injection and adds a different one
> satisfies FV-10 completely, which makes `verified` mean less than a reader
> would reasonably assume.
>
> The second half — not determining it fails — matters as much as the first.
> Without it, a verifier that never looks scores better than one that looks and
> finds something, and a rule that rewards not looking is not a rule. It is the
> same principle §6 already applies to coverage: absent because unlooked-for is
> not absent.

**FV-10c.** *(v3)* The verdict MUST also be `verified: false` if the change
shows evasion — a sink of the same family as a target added elsewhere, a
target's file deleted, a test deleted, or assertions removed — **or** if the
verifier did not determine whether it did (`after.evasion: null`). Suppressions
the change added MUST NOT be honored by the verifying scan. Evasion entries
name kinds and locations only, never code (FV-15). A verifier that cannot
determine the change (no history to diff against) SHOULD issue v2, whose
readers are told evasion was not evaluated, rather than v3 with `null`.

> *Rationale.* v2 asks what the scanner sees, and a scanner can be made not to
> see. Every way listed leaves v2's evidence clean while the vulnerability, or
> the check of it, is gone the wrong way. A verifier that judges these on some
> surfaces and not others gives one repair two verdicts; v3 makes it part of
> the record so every surface reaches the same one.

**FV-10d.** *(v4)* v4 applies FV-10c's rule unchanged and widens the kinds
`after.evasion` may name by three: `test-skipped` (a test the change stopped
running without deleting it), `check-weakened` (the change edited the
definition of a command the verifying run used as a check), and `gate-weakened`
(the change relaxed what happens when the security check fails —
`continue-on-error`, `ignored-exit-status`, `threshold-none`, `step-removed`).
A producer that evaluated evasion MUST NOT issue v3 (FV-10e and FV-10f say which later version). A v3 record
MUST NOT name a kind outside FV-10c's four, and a reader that does not know v4
MUST reject such a record as an unsupported schema version rather than as
malformed.

> *Rationale.* FV-10c covers making the scanner look away. These cover making
> the thing that would have failed the change stop failing it, which reaches the
> same place by a different road: a skipped test runs no assertions, a check
> rewritten to `exit 0` passes everything, and a step with
> `continue-on-error: true` blocks nothing. The commands and the gate come from
> the base commit (§4a), so none of this changes the verdict being reached now
> — it changes every verdict after it, which is exactly what the change is
> asking to land.
>
> The version exists for the vocabulary and nothing else. The kinds are
> normative in FV-10c and in the published JSON schema that readers validate
> with, so a v3 record carrying a fifth kind would be invalid against the
> contract its own version promises. Bumping instead lets an older reader say
> "unsupported version", which is true and tells the reader what to do, rather
> than "not a fix record", which is neither.

**FV-10e.** *(v5)* v5 applies FV-10d's rule and adds one: when any target is a
**code** finding, the verdict MUST be `verified: false` unless the record
carries a `reproduction` (FV-11c) with status `reproduced`, at least one test,
a SHA-256 for every test, a non-zero `before.exitCode`, an `after.exitCode` of
0, and a passing entry in `checks` of kind `reproduce` with the same command.
Missing reproduction is an absence of evidence: an implementation that
distinguishes the two MUST report it as undetermined, not as a failed repair. A
verifier that evaluated evasion MUST issue v5 or later rather than v4, and MUST NOT issue
an earlier version to avoid this rule for a code finding.

A target is a **dependency** finding when its engine is `snyk-oss` or
`osv-scanner`. It is a code finding when its engine is `builtin`, `semgrep`,
`snyk-code` or `codeql`. For any other engine it is a dependency finding if its
path is a dependency manifest or lockfile, or its rule id is a CVE or GHSA
identifier, and a code finding otherwise.

A verifier MAY take the reproduction from tests the change itself carries. It
MUST then observe both runs: the tests on the base revision's code, failing in a
test rather than in the runner, and the same bytes passing with the change
applied. The runner MUST come from the base revision or the operator.

> *Rationale.* FV-10 to FV-10d judge a repair by what stopped being reported and
> by a list of known ways to cheat. A repair that respells the vulnerable call
> in a way neither list has seen satisfies all of them and remains exploitable.
> A longer list moves that line without removing it. A test that fails on the
> unfixed code is evidence of a different kind, because it does not depend on
> recognizing the spelling. It is still not proof that the test exercises the
> vulnerability; the record names the test so that a person can read it.

**FV-10f.** *(v6)* v6 applies FV-10e's rule and adds one: the verdict MUST be
`verified: false` unless the record carries `replay`, the base revision's checks
run on the change's code, and every check in it passed. `replay: null` says this
was not determined, and an implementation that distinguishes the two MUST report
it, and a check in `replay` that did not pass, as undetermined and not as a
failed repair.

To produce it, a verifier MUST place the change's code on the base revision and
leave as the base revision had them the files that decide whether a check
passes: tests, test configuration, and the scripts and definitions the checks
name. It MUST list the changed files it left out in `replay.kept`, and MUST NOT
leave out a file that holds a target. If `kept` is empty the change touched none
of them, and `checks` MAY be empty. If `kept` is not empty and `checks` is, the
base revision has no check of its own, and the record MUST say so in its reasons.
When a check did not pass, the verifier SHOULD run it on the base revision alone
and record that exit code as `before`.

When every check in `replay` passed, an evasion entry is **answered** if it is

- `test-deleted`, `assertions-removed` or `test-skipped`, and an entry of kind
  `replay-tests` lists its path in `tests`: that file was run by name, in its
  original form; or
- `check-weakened`, and its `command` is among the checks in `replay`.

An answered entry MUST NOT make the result a failed repair. The verdict is still
`verified: false`, reported as undetermined. No other kind can be answered.

> *Rationale.* The checks a verifier runs in the workspace are the change's own.
> FV-10c and FV-10d look in the diff for signs that they were weakened, which
> misses an assertion rewritten to expect the broken result and flags a renamed
> test. Running the originals settles both. A failure is not proof of a broken
> repair, because a repair may change behavior on purpose and correct the test to
> match. A pass is not consent to lose the test, so a person still decides.

**FV-10g.** *(v6)* A verifier MAY be given proofs of concept by whoever runs it.
It MUST NOT take one from the change: a file inside the repository MUST be
refused unless the base revision has the same bytes. It MUST run each on the base
revision and, in a separate tree, with the change applied, and SHOULD withhold
environment variables that reveal a test or CI run. An exit code of 10 means the
attack worked and 0 that it did not. Any other result, a crash included, means
neither. The record carries each one's name, SHA-256 and both exit codes in
`poc`, and MUST NOT carry its contents or output.

The verdict MUST be `verified: false`

- as a failed repair, if any proof of concept worked with the change applied;
- as undetermined, if any did not work on the base revision, or gave neither
  answer with the change applied.

A proof of concept that stopped working MUST NOT take the place of anything else
the verdict requires, the reproduction of FV-10e included.

> *Rationale.* The reproduction comes from the author of the change, who can
> write one that the change satisfies. An attack from someone else is evidence
> the author does not control. It is evidence in one direction only. An attack
> is one input, and a change that filters out that input stops it while the
> vulnerability stays open to the next.

**FV-10b.** *(v2)* The record MUST carry the **complete** set of introduced
findings, not a set pre-filtered by severity, together with the threshold used
to decide which of them blocked. A reader applying a stricter threshold MUST be
able to reach its own conclusion from the record alone, without re-scanning.

> *Rationale.* Store the observation, derive the judgement, and record the
> parameters of the derivation. This is the same rule the profile already
> applies to exit codes in §FV-6: what was observed is evidence, what it means
> is interpretation, and a record that keeps only the interpretation cannot be
> re-examined.

## 4. Record format and integrity

**FV-11.** A record MUST carry, at minimum:

| Field | Meaning |
|---|---|
| `schema` | Identifies the format and version. |
| `generatedAt` | When the record was issued. |
| `tool` | The verifier's name and version. |
| `executor` | Who edited the code (§FV-2). |
| `before` | The originating scan: identifier, completion time, coverage, and the targets. |
| `after` | The verifying scan: identifier, completion time, coverage, and the targets still present. *(v2)* Also what the repair introduced, or an explicit "not determined". |
| `gate` | *(v2)* The threshold and mode the verdict was reached under. |
| `checks` | Each executed check: what was run, the observed exit code, whether it passed, and optionally that it was failing before the change (FV-7a). |
| `assurance` | Whether checks were executed at all. |
| `verdict` | The boolean plus the reasons and caveats behind it. |
| `outcome` | *(v2, optional)* Which way the repair fell short: `verified`, `target-remains`, `regressed`, or `unverifiable`. |
| `recordHash` | Integrity over everything above. |

A record MAY additionally carry the changed files and a hash over them, an
anchor into a tamper-evident log, and the hash of the governing policy.

**FV-11a.** [`docs/spec/fix-record.schema.json`](https://github.com/arthurpanhku/dvalincode/blob/main/docs/spec/fix-record.schema.json)
is the machine-readable shape for FV-11, covering every schema in
`SUPPORTED_FIX_RECORD_SCHEMAS`. It is informative, not normative: the
assertions in this document are what a record MUST satisfy, and a conflict
between the schema and this text is a bug in the schema. It exists so that an
implementer in a language other than this project's does not have to
reverse-engineer the shape out of `isFixRecordShape` — the field table above
is the same shape in prose, the schema is it in a form a validator can run.

**FV-11c.** A record MAY carry `reproduction`: evidence that tests
(identified by path and SHA-256) were observed failing on the unfixed code. It
is informative and MUST NOT be an input to a verdict before v5, whose rules are
frozen (FV-12a); from v5 it decides code findings (FV-10e). An implementation that uses
reproduce-then-fix MUST record the after-fix run of the same command in
`checks`, so the verdict requires it to pass, and MUST NOT report `reproduced`
unless the tests were byte-identical before and after the fix and the before
run failed in a test rather than in the runner.

**FV-12.** `recordHash` MUST be computed over a canonical serialization of the
record with `recordHash` itself and `signatures` (§4a) excluded, such that two
implementations serializing the same record in a different key order compute
the same hash. Records issued before §4a existed never carried `signatures`, so
excluding it leaves their hashes unchanged.

**FV-12a.** A verifier MUST re-derive a record under the rules of **the version
the record declares**, not the newest version it knows. A record that stops
verifying because the rules changed after it was issued would make offline
re-derivation conditional on the reader's build date, which §5 exists to
prevent. New rules go in a new version; old versions stay readable, and a
renderer SHOULD say which questions the older version did not ask.

**FV-12b.** The canonicalization required by FV-12 MUST be
[RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) (the JSON Canonicalization
Scheme, JCS): object members sorted recursively by UTF-16 code unit order of
their keys, numbers serialized per the ECMAScript `Number::toString`
algorithm, strings escaped per JCS's minimal-escaping rule, array order
preserved, and no insignificant whitespace. `recordHash` is then the SHA-256
hex digest of that byte sequence.

> *Rationale.* FV-12 says two implementations serializing the same record MUST
> compute the same hash, but leaves the serialization itself unspecified —
> which is exactly the freedom that would let them not. JSON has no single
> canonical form; "sort the keys" alone still leaves number formatting, key
> ordering for non-ASCII property names, and string escaping to the
> implementer's own JSON library, and two libraries do not agree on all three.
> §5 promises a party who trusts neither the executor nor the verifier a
> re-derivation it can run itself, in its own language. That promise is only
> as strong as this rule: without it, a conformant verifier written in a
> second language would compute a different `recordHash` from byte-identical
> record contents, for reasons that have nothing to do with whether the fix
> holds up. Pinning JCS closes that gap without changing what any existing
> conformant implementation already emits, because JCS was defined to match
> the serialization JSON.stringify and default string sort already produce in
> an ECMAScript environment.

**FV-12c.** The serialization FV-12 requires MUST also exclude `attestations`
(§4a). Records issued before `attestations` existed never carried it, so
excluding it leaves their hashes unchanged.

> *Rationale.* The exclusion is what lets a record be signed, and then signed
> again by a re-verifier, without either signature invalidating the other or
> changing what the first one covered. An attestation that altered the hash
> would commit the record to its own attestation, so a second one could never
> be attached.

**FV-13.** The verdict MUST be **derivable** from the rest of the record by the
rules in §FV-10. It is stored for convenience, not as an independent input.

> *Rationale.* Storing a verdict that cannot be recomputed would make the record
> only as trustworthy as its issuer's honesty at the moment of issue. Because it
> is derived, a record whose verdict was edited and whose hash was then
> recomputed to match still fails re-derivation. Both defenses are required;
> neither is sufficient alone.

**FV-14.** A verifier MUST issue a record whether the verdict is positive or
negative. Issuing records only on success turns the artifact into an award and
makes its absence unreadable.

**FV-15.** A record MUST NOT contain credentials, tokens, or the contents of
scanned files. It names locations and rules; it is not a copy of the code.

## 4a. Signatures

Sections 4 and 5 make a record tamper-*evident*: an edit that leaves the hash
stale, or a verdict its evidence does not support, is caught. Neither can say
who issued the record. Every field — the exit codes included — is something a
party who never ran anything could write, so a self-consistent forgery
re-derives. A signature binds a key to the record; §5a is what makes a key
worth trusting.

**FV-25.** A record MAY carry `signatures`, an array of entries each with `alg`
(`ed25519`), `keyId`, `publicKey` (base64 SPKI DER), `signedAt`, and
`signature` (base64). Adding a signature MUST NOT change `recordHash` (FV-12),
so one record can carry several — an issuer's and a re-verifier's.

**FV-26.** A signature MUST be an Ed25519 signature over the RFC 8785 canonical
JSON of `{"context": "dvalin-fix-record-signature/v1", "recordHash", "keyId",
"signedAt"}`. `keyId` MUST be `sha256:` followed by the hex SHA-256 of the
public key's SPKI DER encoding, and a verifier MUST reject an entry whose
`keyId` does not match its embedded `publicKey`.

> *Rationale.* Signing the hash rather than the record reuses FV-12b's
> canonicalization instead of adding a second one two implementations could
> disagree on. The context string keeps a fix-record signature from being
> replayed as any other kind. Binding `keyId` to the embedded key stops an
> entry from naming a trusted key while carrying an untrusted one.

**FV-27.** Re-derivation (§5) MUST fail if any signature the record carries does
not verify. When the reader names trusted keys, re-derivation MUST also fail
unless at least one signature is valid **and** from a named key. A valid
signature from a key the reader did not name MUST NOT be presented as
establishing who issued the record.

The assertions above bind a **key** to a record. Those below bind a **signing
identity** instead. An implementation MAY offer either or both; §7 says what
claiming Level 3 requires.

**FV-25a.** A record MAY carry `attestations`, an array of
[Sigstore bundles](https://github.com/sigstore/protobuf-specs) serialized as
JSON. Each bundle MUST wrap a
[DSSE](https://github.com/secure-systems-lab/dsse) envelope whose payload is an
[in-toto Statement](https://github.com/in-toto/attestation) (`_type` of
`https://in-toto.io/Statement/v1`) with

- exactly one `subject`, whose `digest.sha256` is the record's `recordHash`
  with the `sha256:` prefix removed;
- a `predicateType` that names the record's declared `schema`;
- a `predicate` that MUST NOT contain the record.

As with FV-25, `attestations` is excluded from `recordHash` (FV-12c), so
attaching one never changes the hash and a record MAY carry several.

> *Rationale.* The subject digest already commits to every field of the record,
> by the same argument FV-26 makes for signing the hash rather than the record:
> it reuses FV-12b's canonicalization instead of introducing a second one two
> implementations could disagree on. A copy of the record inside the predicate
> would therefore add nothing — and because `attestations` is itself excluded
> from the hash, a record carrying its own attestations in their predicates
> could not be built without recursion. The predicate is for what the
> *attestation* says about the verification, such as the workflow that ran it;
> it is not a second copy of what the record already says.

**FV-26a.** A verifier checking an FV-25a attestation MUST establish the time at
which the signature was made, taking it from a source the bundle itself carries
— a transparency log's signed entry timestamp, or a timestamp authority's token
— and MUST evaluate the signing certificate's validity at that time. It MUST
NOT evaluate the certificate against the clock at verification time, and MUST
reject a bundle that carries no such timestamp source.

> *Rationale.* Certificates issued for this kind of signature are deliberately
> short-lived; ten minutes is usual, so that a leaked credential is worthless
> almost at once. A verifier that checks such a certificate against its own
> clock therefore rejects every attestation older than that lifetime, sound ones
> included, while a verifier that skips the check accepts a certificate that may
> never have been valid. Neither failure announces itself: the first looks like
> a broken chain, the second like a good signature. The timestamp is what makes
> a short lifetime safe rather than fatal, so it is not optional; a bundle
> without one carries a certificate that cannot be placed in time at all.

**FV-27a.** A verified FV-25a attestation establishes a signing identity.
Re-derivation MUST fail if any attestation the record carries does not verify.
Where the reader names trusted identities, re-derivation MUST also fail unless
at least one attestation verifies **and** names an identity the reader named. A
verified attestation from an identity the reader did not name MUST NOT be
presented as establishing who issued the record.

An identity MUST be compared in full. A reader MUST be able to name both the
certificate subject and the issuer that authenticated it, and matching on the
subject alone MUST NOT be the default. Comparison MUST NOT be by substring,
prefix, or suffix.

> *Rationale.* FV-27 lets a reader name keys; this lets it name identities, and
> the difference is the point. A key is a secret somebody holds, so a record
> signed by it says only that the current holder vouched for it — FV-31 exists
> because that holder can be the reviewed change itself. An identity is
> authenticated afresh at every signature by a party the reader already trusts,
> and the credential behind it expires in minutes, so there is no long-lived
> secret to leak, rotate, or steal. The issuer is required alongside the subject
> because subjects are not globally unique across issuers: without it, anyone
> able to obtain a certificate from any issuer the trust parameters accept could
> present a subject the reader trusts. Substring matching fails the same way,
> since an identity is frequently a URL whose path a stranger can extend.

**FV-27b.** Where a verifier signs under FV-25a and holds no signing key of its
own, FV-31's requirement that the signing key be unreachable by the checks it
runs is satisfied vacuously, and an implementation MAY say so. It MUST NOT claim
that relief for a run in which a key-based signing path (FV-25) is also
reachable by those checks.

> *Rationale.* FV-31 exists because a key held while the reviewed change's own
> code runs is a key that code can take. Removing the key removes the hazard
> rather than mitigating it, which is worth stating plainly. The second sentence
> keeps the claim honest: an implementation that keeps a key path available as a
> fallback still has a key to lose, and the weaker of the two paths is the one
> that decides what an attacker gets.

## 5. Offline re-derivation

**FV-16.** An implementation MUST provide a way to re-derive a record that
requires no access to the workspace, no network, and no state held by the
verifier.

**FV-16a.** Verifying an attestation of the kind in FV-25a requires trust
parameters: the signing authorities' roots and the transparency logs' public
keys. An implementation MAY depend on trust parameters during re-derivation, and
they do not count as the verifier state FV-16 excludes, provided they

- (a) are distributed with the implementation or pinned by configuration, and
  are not fetched during re-derivation;
- (b) apply identically to every record and contain nothing specific to any
  record, issuer, or reader; and
- (c) can be audited and reproduced independently of the implementation's
  author.

> *Rationale.* FV-16 excludes verifier state so that a reader does not have to
> trust the issuer. Trust parameters are the opposite kind of thing: they are
> the same for everyone, and their purpose is to let a reader check a signature
> *without* consulting the party that made it. The distinction that matters is
> not whether the verifier holds anything, but whether it holds anything *about
> this record* — per-record state is where an issuer could hide an exception.
> Fetching during re-derivation is excluded separately: a re-derivation that
> needs the network fails in an air-gapped review, and can be influenced by
> whoever answers.

**FV-16b.** Pinned trust parameters verify signatures made under the keys they
name. They do not expire, but signing authorities add keys over time, so a
reader holding parameters older than a signature MUST update them before that
signature can be verified. An implementation that distributes trust parameters
MUST state which release they were captured from, and MUST document how to
update them. A re-derivation that fails only because the parameters predate the
signature MUST be distinguishable, per FV-19, from one that fails because a
signature does not verify.

> *Rationale.* "Offline" must not come to mean "silently stops working". A
> pinned root keeps verifying every record it could verify on the day it was
> captured, which is what an auditor re-checking an old record needs. What it
> cannot do is vouch for a key that did not exist yet. Collapsing those two
> outcomes into one failure would tell a reader that a sound record is unsound.

**FV-17.** Re-derivation MUST recompute `recordHash` and MUST re-derive the
verdict per §FV-13, and MUST fail if either disagrees with the record.

**FV-18.** Re-derivation answers whether the record is sound and unmodified. It
does **not** answer whether the repair is still good; an implementation MUST NOT
present a successful re-derivation as a current statement about the code.

**FV-19.** A re-derivation failure MUST be distinguishable, by exit status or
equivalent, from a malformed input and from an internal error. A pipeline has to
tell "this record does not hold up" from "you pointed me at the wrong file".

## 5a. Re-execution

Re-derivation answers "is this record sound and unmodified" (FV-18). It cannot
answer "did this happen", because a record is self-consistent by construction.
Re-execution answers that, by making the claim happen again somewhere its
issuer has no control over — typically the CI job gating the merge.

**FV-28.** A re-executing verifier MUST take from the claimed record only the
targets and the executor. It MUST NOT use the claim's exit codes, coverage,
verdict, gate, or check commands as inputs; it MAY report how they differ from
what it observed.

**FV-29.** It MUST scan the base revision and MUST NOT credit a target the base
scan did not report — whether the claim invented it or the engine that should
have reported it did not run, the target is unconfirmed.

**FV-30.** It MUST scan the head, run the project's checks itself (FV-3), and
determine what the change introduced relative to the base. The checks, gate,
and scanners MUST come from the base revision's policy, not the head's: the
change under review MUST NOT choose the rules it is judged by (FV-4). Where the
base policy sets no blocking threshold, the verifier MUST apply one and say so,
since a regression check that nothing can fail is not a check.

**FV-30a.** When the claimed record carries `reproduction` (FV-11c), a
re-executing verifier SHOULD re-run it: with the change's non-test files
reverted to the base revision, the named tests MUST fail in a test (not in the
runner); with them restored, the same byte-identical tests MUST pass. The
command MUST come from the base policy or inference, never from the claim,
and only paths that are tests may be taken from it. Reverting in the prepared
checkout rather than a fresh base tree is permitted, because a tree without
installed dependencies fails every test and would confirm any reproduction.

**FV-31.** It MUST issue a fresh record from its own observations, under the
same rules as §3 and §4, and its result MUST be negative unless that record
verifies. If it signs the fresh record, the signing key MUST NOT be reachable
by the checks it runs, which are the reviewed change's own code.

## 6. Coverage and honesty rules

**FV-20.** Both scans in a record MUST carry a coverage status of `complete`,
`partial`, or `unknown`.

**FV-21.** Coverage MUST be `partial` when any selected engine did not complete,
when results were discarded, or when the scan was narrowed to a subset of the
code. It MUST be `unknown` when the implementation cannot establish what was
examined — including for records written before it tracked coverage.

**FV-22.** A finding absent from a scan whose producing engine did not complete
MUST NOT be reported as resolved. It MUST be reported as unknown.

> *Rationale.* This is the most commonly violated rule in existing tools, and
> the most damaging, because it silently converts "we did not look" into "it is
> fixed" — in the direction that makes the tool look effective.

**FV-23.** Coverage below `complete` MUST be surfaced in the record's reasons.
It does not by itself invalidate a passing verdict — a check that passed did
pass — but a record MUST NOT be presented without it.

**FV-24.** An implementation MUST NOT present a fix record as a statement that
the code is free of vulnerabilities (§0).

## 7. Conformance levels

**Level 1 — Independent verification.** FV-1 through FV-15 and FV-20 through
FV-24. Permits: *"repairs are verified independently of whoever wrote them."*

**Level 2 — Re-derivable evidence.** Level 1 plus FV-16 through FV-19. Permits:
*"the verification can be re-derived by a third party offline."*

**Level 3 — Attributable evidence.** Level 2 plus FV-25 through FV-31. Permits:
*"a verification can be re-executed independently of its issuer, and a record
names the key or the identity that vouched for it."*

The attribution assertions MAY be satisfied by either scheme — FV-25–FV-27
(keys) or FV-25a–FV-27b (identities). An implementation MUST publish which
schemes it issues and which it verifies, and MUST reject a record carrying a
signature or attestation of a scheme it does not verify, rather than ignoring
it.

> *Rationale.* Skipping what it cannot check would let an implementation report
> a record as sound while the only thing vouching for it went unread — the
> reader would be told the record holds up, on the strength of evidence nobody
> examined. Refusing is the honest answer, and FV-19 already requires it to be
> distinguishable from a signature that fails.

An implementation claiming a level MUST publish which assertions it satisfies
and MUST NOT claim a level on the strength of a subset.

## 8. Reference implementation

DvalinCode implements this profile. The verifier is
[`src/remediation/verify.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/remediation/verify.ts)
(observed exit codes, policy-gated commands) driven through
[`src/security/verifyRun.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/security/verifyRun.ts);
the record format and its derivation rules are in
[`src/security/fixRecord.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/security/fixRecord.ts);
coverage and the resolved/unknown distinction are in
[`src/security/contracts.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/security/contracts.ts);
the machine-readable shape (§FV-11a) and its own canonicalization notes
(§FV-12b) are in
[`docs/spec/fix-record.schema.json`](https://github.com/arthurpanhku/dvalincode/blob/main/docs/spec/fix-record.schema.json).

Offline re-derivation is `dvalin verify-fix <record.json>` (with
`--trusted-key` for FV-27), and the same check is exposed to other agents as the
`dvalin_verify_fix` MCP tool. Signatures (§4a) are in
[`src/security/fixRecordSignature.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/security/fixRecordSignature.ts)
(`dvalin keygen`, `dvalin sign-fix`); re-execution (§5a) is
[`src/security/reverify.ts`](https://github.com/arthurpanhku/dvalincode/blob/main/src/security/reverify.ts),
run as `dvalin reverify <record> --base <ref>` or the GitHub Action's
`reverify: true`. This is published
as a profile rather than as a feature so that it can be held against DvalinCode
too: an assertion this implementation fails is a bug in this implementation, not
an amendment to the profile.
