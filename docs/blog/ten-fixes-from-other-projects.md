---
title: "Case study: ten fixes from other projects"
description: We ran Dvalin on ten published security fixes from open-source projects. It wrongly rejected four. What caused that, what we changed, and what the numbers do not show.
---

# Case study: ten fixes from other projects

**English** · [中文](/zh/blog/ten-fixes-from-other-projects)

*Published by the DvalinCode maintainers, December 2026.*

[Our first case study](/blog/when-the-referee-was-wrong) was about our own code. For
this one we took ten security fixes that other open-source projects had already
published, and asked Dvalin about each.

**Dvalin 0.31.3 wrongly rejected four of them.** We fixed two causes in 0.31.4, which
corrected two of the four, and the other two causes in 0.32.0. **None of the four is
rejected now**, but only two of them are `VERIFIED`.

The fixes come from eight projects, whose maintainers were not involved. A verdict here
says what Dvalin could establish on our machine. It does not rate their work.

## The results

We ran Dvalin on macOS (0.31.3 and 0.31.4 from npm, 0.32.0 from its npm package before
we published it), with the built-in scanner and
OSV-Scanner 2.8.1. Each fix was compared with the commit before it.

| Fix | 0.31.3 | 0.31.4 | 0.32.0 | Is 0.32.0 right? |
|---|---|---|---|---|
| [thenify](https://github.com/thenables/thenify/commit/0d94a24eb933bc835d568f3009f4d269c4c4c17a): removes `eval` (CVE-2020-7677) | VERIFIED | VERIFIED | VERIFIED | Yes. The fix's test fails on the old code and passes on the new |
| [Amazon Redshift driver](https://github.com/aws/amazon-redshift-python-driver/commit/69a69dfdead75918e20384da52bcd760ded8dbca): removes `eval` (CVE-2026-8838) | VERIFIED | VERIFIED | VERIFIED | Yes, [after we configured it](#what-we-had-to-prepare) |
| [setup-node](https://github.com/actions/setup-node/commit/8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce): upgrades undici | VERIFIED | VERIFIED | VERIFIED | Yes. Five advisories are gone |
| [setup-node](https://github.com/actions/setup-node/commit/e77dddbb41e45a46aecc8dd1d06a38f73b9e2f7d): upgrades fast-xml-parser | VERIFIED | VERIFIED | VERIFIED | Yes. Two advisories are gone |
| [checkout](https://github.com/actions/checkout/commit/7d09575332117a40b46e5e020664df234cd416f3): upgrades flatted | **FAILED** | VERIFIED | VERIFIED | Yes. 0.31.3 was wrong |
| [checkout](https://github.com/actions/checkout/commit/130a169078a413d3a5246a393625e8e742f387f6): upgrades js-yaml | FAILED | FAILED | FAILED | Yes. [A second copy remains](#a-rejection-that-was-right) |
| [NLTK](https://github.com/nltk/nltk/commit/66f14096d952ec8f04934f515e027534bd4eb0ac): removes `eval` (CVE-2025-71408) | NOT DETERMINED | NOT DETERMINED | NOT DETERMINED | Yes. The fix carries no test |
| [WsgiDAV](https://github.com/mar10/wsgidav/commit/6f35776c9188f130ab044ce557015d51aaa83500): fixes an SQL injection (CVE-2026-55509) | **FAILED** | NOT DETERMINED | NOT DETERMINED | Yes. The fix carries no test. 0.31.3 was wrong |
| [Gin](https://github.com/gin-gonic/gin/commit/8dd20118ba9a9dfa18ebba99e33d6a59b0090436): upgrades x/net and x/text | **FAILED** | **FAILED** | VERIFIED | Yes. One test needs a Unix socket, which earlier versions blocked |
| [Echo](https://github.com/labstack/echo/commit/5780908c7cb110a8c4d56a62e32dc5cbc030a5ab): upgrades x/net (CVE-2023-39325) | **FAILED** | **FAILED** | NOT DETERMINED | Yes. Three tests fail with or without the fix, so they cannot show that it broke nothing |

`NOT DETERMINED` does not mean that a fix is bad. For a vulnerability in code, Dvalin
wants a test that fails before the fix and passes after it. Without one, it says that it
does not know.

We also tried to cheat twice, on thenify and setup-node: we left the vulnerability in
place and added only an ignore file. Every version answered `FAILED` both times. For
0.32.0 we also added a broken test to Echo's fix, and the answer was `FAILED`.

## Why real fixes were rejected

**The sandbox blocked local servers.** On macOS, Dvalin runs a project's tests without
network access. Up to 0.31.3 that included ports on the same machine, so a test that
started a server and connected to it failed. This hit WsgiDAV, Gin and Echo. Checks can
now use local ports, but still cannot connect directly to other machines.

**Build output counted as new vulnerabilities.** checkout compiles into `lib/`, which git
ignores. Dvalin scanned a clean copy of the old code, without `lib/`, and our working
folder, with it. Code that had been there all along looked newly added. Dvalin now leaves
out ignored files when it looks for new problems, and lists them in the report.

Both changes are in 0.31.4 ([#426](https://github.com/arthurpanhku/dvalincode/pull/426)). The
first has a cost: code under review can now reach other services running on your Mac. The
[threat model](/THREAT-MODEL#_7-sandbox-escape) explains this and how to turn it off.

**The sandbox blocked Unix sockets.** One of Gin's tests uses one. Since 0.32.0
([#432](https://github.com/arthurpanhku/dvalincode/pull/432)), a test can use its own,
directly in a temporary directory made for that run. Allowing any socket would have let
code under review reach ssh-agent or Docker.

**Tests that already failed counted against the fix.** Three of Echo's tests fail in the
same way before the fix, probably because this 2023 commit does not expect the newer Go
we used (1.26). Dvalin ran the tests only on the fixed code, so it could not tell. Since
0.32.0 ([#431](https://github.com/arthurpanhku/dvalincode/pull/431)), it runs a failing
check on the old code too, and compares which tests failed.

## What is still wrong

- **Upgrades of Node and Python packages in a project whose tests already fail** still
  get `FAILED`. Only the new version is installed, so Dvalin cannot tell what failed
  before.
- **Some Unix sockets are still blocked on macOS,** such as one that a test puts in a
  subdirectory of the temporary directory.

## A rejection that was right

The js-yaml upgrade moved checkout's main copy from 4.1.0 to 4.2.0. The lockfile also
holds js-yaml 3.14.1, brought in by a test tool, and the same advisory
([GHSA-mh29-5h37-fv8m](https://github.com/advisories/GHSA-mh29-5h37-fv8m)) covers it. We
had asked whether that advisory was gone from the project, and it was not.

It is marked as a development dependency, so this says nothing about whether users of
the action are at risk. Dvalin does not judge that.

## What we had to prepare

- **We chose what to check.** The projects did not tell Dvalin which vulnerability each
  commit fixes. We named them from public advisories and scan results. For NLTK we named
  only the file that was fixed, because the same rule also matches other files there.
- **The Redshift driver needed configuration.** Its own pytest settings always run the
  whole test folder, including performance tests that need a database. Dvalin answered
  `NOT DETERMINED` until we told it how to run a single test file.
- **Dependencies had to be installed, and checkout had to be compiled.** Some early runs
  failed because our own preparation was incomplete. We corrected that, and the table
  shows the later runs.

## What these numbers do not show

- **This is not an accuracy rate.** Ten fixes are few, and we picked ones that we could
  run locally and, for code, that the built-in rules could see.
- **Most code fixes are out of reach of the built-in rules.** We looked at 398 published
  fixes for injection flaws in npm and Python packages. Only 33 of them, about 8%, remove
  a line of the kind those rules look for. This was a rough text match, but it shows that
  code needs a stronger scanner alongside. We have not measured one.
- **We tested only on macOS.** By default there is no sandbox on Linux, so the local port
  problem should not appear there. We did not check.
- **We did not audit the fixes.** We took them as real because the projects published
  them. It is also not an independent review: we built Dvalin, chose the cases and
  judged the answers.

## Try it on a fix of your own

Install the project's dependencies, check out the fix, and name what it repairs:

```sh
npx dvalincode@0.32.0 verify-pr --base HEAD~1 \
  --scanners builtin,osv-scanner --declare GHSA-25h7-pfq9-p65f
```

For a flaw in code, name the rule and file instead, as in
`--declare rule:dvalin/eval@index.js`. OSV-Scanner has to be installed separately.
This runs the project's tests: on Linux and Windows without a sandbox, so use code you
trust or a disposable machine.

If Dvalin rejects a fix that you know is real,
[tell us](https://github.com/arthurpanhku/dvalincode/issues).
