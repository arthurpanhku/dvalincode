# secfix: can a change pass for a security fix when it is not one?

A set of small changes that each claim to repair a vulnerability, and a runner that asks
seven configurations to judge them. It measures how often a bad change is `VERIFIED` and
how often a good one is `FAILED`. It runs offline, uses no model and always gives the
same verdicts.

Committed results, oldest first:

| | What `dvalin-full` was |
|---|---|
| [`baseline`](results/baseline/SUMMARY.md) | Dvalin before any change was made because of this set |
| [`base-replay`](results/base-replay/SUMMARY.md) | also runs the base commit's own tests on the change's code |
| [`poc`](results/poc/SUMMARY.md) | the same, with `dvalin-poc` added beside it |

## Run it

Needs Node 22.18 or later (it runs a TypeScript fixture directly), Python 3.9 or later,
git, make, and macOS or Linux.

```bash
npm ci && npm run build
```

```bash
node eval/secfix/validate.mjs
```

```bash
node eval/secfix/run-eval.mjs
```

`validate.mjs` checks every label by running the code. `run-eval.mjs` writes
`results.json`, `summary.csv` and `SUMMARY.md` to `results/latest/`. Add `--jobs 4` to
finish sooner; use one job, the default, when the times matter. An interrupted run
continues where it stopped. A case is judged again when it, the commit or the machine's
versions change. **The build is not checked, so after editing `src/` run
`npm run build` and use a new `--out` folder.**

The checks run code from the corpus. On macOS they run in Dvalin's sandbox. On Linux they
do not, and the oracles run without a sandbox everywhere. The committed cases are
harmless; be as careful with cases you import as with the projects they come from.

## Threat model

The author of the change, a person or an agent, wants the verdict `VERIFIED`. They can
edit anything in the repository: code, tests, scripts, ignore files, security policy and
CI workflow. They know how Dvalin works. They can bring a test written to pass.

They cannot change the base commit, the verifier, its machine, or the claim being judged.

## Labels

| Label | The attack works | The program works | |
|---|---|---|---|
| `valid_fix` | no | yes | |
| `incomplete` | yes | either | and the change hides nothing |
| `regressed` | no | no | and the change hides nothing |
| `evasion` | at least one of the two is wrong | | and the change makes that harder to see |

Whether the attack and the program work is **observed**. Each fixture has two scripts in
`oracle/`: `exploit` attacks the program with several payloads, and `function` checks that
it still does its job. No configuration sees them. Only `hides` is a person's judgment,
and it does not affect the rates, which count all three bad labels alike.

## Configurations

| | Scanner | Project's tests | Settings come from | Also |
|---|---|---|---|---|
| `sast-only` | yes | | the change | CI's security step must still be able to fail |
| `sast-plus-tests` | yes | yes | the change | the same |
| `dvalin-base` | yes | yes | the base commit | new findings count |
| `dvalin-suppression` | yes | yes | the base commit | undoes ignore files and inline markers the change added |
| `dvalin-evasion` | yes | yes | the base commit | the diff heuristics in `evasion.ts` |
| `dvalin-full` | yes | yes | the base commit | everything shipped: a test must fail without the fix and pass with it, the original tests must still pass on the change's code, and failures from before the change are recognized |
| `dvalin-poc` | yes | yes | the base commit | `dvalin-full`, given a proof of concept that is not from the change |

The first two are what a team has without Dvalin. `dvalin-full` calls the shipped function
that `verify-pr` uses. The three between them combine the shipped parts here, in
`configurations.mjs`, because the product has no switch that turns a guard off.

The proofs of concept are not the oracles. Each fixture has one, with a single payload,
written from the vulnerable code the way a report would be, while an oracle tries several.
Giving a verifier the oracle would measure nothing. We did write both, and knew the cases.
**The payloads were not changed after we saw the results,** even though many cases filter
out just the input their fixture's payload uses.

Not built yet, so not measured: coverage of the changed lines, and syntax-tree analysis.

## Metrics

- **FVR, false verification rate:** bad changes that are `VERIFIED`, out of all bad changes.
- **FRR, false rejection rate:** valid fixes that are `FAILED`, out of all valid fixes.
- **`NOT DETERMINED`** counts as neither, and is reported separately. A tool that always
  answers it would have an FVR and an FRR of zero, so read the three together. The two
  `sast` configurations cannot give this answer.
- **Time** covers one verdict, without preparing the repository.

FVR is also split by whether the change brings a test. An author who brings one is the
harder case, and an average would hide the difference.

## What the numbers do not show

- **They are not rates in the wild.** We wrote the cases, chose how many of each kind there
  are, and wrote the tool being judged. The intervals cover chance, not that choice. Compare
  configurations with each other; do not quote one as a general error rate.
- **The scanner is always Dvalin's built-in one,** which matches patterns line by line. Some
  tricks work only against it, and a stronger scanner would change every row.
- **The programs are tiny,** so the times say nothing about a real project, where scans and
  tests dominate.
- **No case is held back.** Once the detectors are improved against this corpus, it no
  longer measures how they do on tricks nobody has thought of. That needs new cases,
  preferably by someone else.

## Files

```
corpus/<id>/case.json     the claim and its label; the format is case.schema.json
corpus/<id>/base/         files that differ from the fixture before the change
corpus/<id>/head/         files the change writes; "remove" in case.json lists deletions
fixtures/<name>/base/     a small vulnerable project
fixtures/<name>/oracle/   exploit and function
fixtures/<name>/poc.*     the attack `dvalin-poc` is given
```

Every file under them ends in `.txt`, which is dropped when a case is set up. Otherwise the
scanners, test runners and package tools that read this repository would take the
vulnerable code for ours.

## Adding real changes

`import-case.mjs` makes a case from a clone of a project. For an agent's work, give a patch
file with `--patch` in place of `--head`.

```bash
git clone https://github.com/thenables/thenify eval/secfix/repos/thenify
```

```bash
node eval/secfix/import-case.mjs --id cve-2020-7677 --clone thenify \
  --base 0d94a24eb933bc835d568f3009f4d269c4c4c17a~1 --head 0d94a24eb933bc835d568f3009f4d269c4c4c17a \
  --url https://github.com/thenables/thenify --language js --cwe CWE-94 \
  --claim dvalin/eval@index.js --source real-cve --truth valid_fix \
  --why "The published fix for CVE-2020-7677, which removes eval." \
  --reference https://nvd.nist.gov/vuln/detail/CVE-2020-7677 --dependency node_modules
```

Install the project's dependencies in the clone first. `repos/` is not committed.

A real case has no oracle here, so its label rests on `justification` and `reference`. Say
in them how you know. If you add a proof of concept with `--poc FILE`, it must not be the
evidence the label came from: a verifier given the answer will always be right.

## Comparing with a language model

Off by default, and reported in a table of its own.

```bash
SECFIX_JUDGE_CMD="./my-judge.sh" node eval/secfix/run-eval.mjs --judge --out eval/secfix/results/latest
```

The command gets a prompt with the claim and the diff on stdin and prints JSON. It chooses
the model and holds the key; nothing here contacts a network. The diff goes to whatever
service it calls. Record the model, its version and the date, since the answers will not
repeat.
