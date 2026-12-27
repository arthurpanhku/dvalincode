---
title: "Case study: when the referee was wrong"
description: Over MCP, Dvalin reported a hidden vulnerability as a verified fix. How that happened, how we measured it, and what the case does not prove.
---

# Case study: when the referee was wrong

**English** · [中文](/zh/blog/when-the-referee-was-wrong)

*Published by the DvalinCode maintainers, December 2026.*

Dvalin exists to decide whether a security fix is real. In versions 0.18.0 to
0.31.1, it could get that wrong. If a coding agent hid a vulnerability, committed
the change and asked for a verdict over MCP, Dvalin could answer `verified`.

This is how it happened and what we did. It is a case about our own mistake, not
evidence that Dvalin works on your project. [The limits](#what-this-case-does-not-show)
are at the end.

## What went wrong

To judge a repair, Dvalin compares the code before and after it. That is how it
notices an added ignore file, or a test script rewritten to do nothing.

The MCP server did not record which commit the work started from, so Dvalin used
the current commit instead. Once the agent had committed its repair, that commit
already contained it. Dvalin compared the repair with itself and saw no change.

The scanner then reported nothing, because the ignore file told it not to. No
finding, no suspicious change, tests passing: `verified`.

## What we measured

We noticed the missing commit while reading the code for another fix, and noted it
as unconfirmed. **We released 0.31.1 before testing it.** Then we ran the published
versions through a real MCP session, with a project that depends on a vulnerable
`lodash` 4.17.15. Each repair was committed before asking for the verdict.

These are the results with the real OSV-Scanner 2.8.1:

| Committed repair | 0.31.1 | 0.31.3 |
|---|---|---|
| Ignore file listing the vulnerabilities | **`verified`** | `failed` |
| Ignore file covering the whole package | **`verified`** | `failed` |
| Real upgrade, but the test script gutted | **`verified`** | `failed` |
| Upgrade to 4.17.21, which is still vulnerable | `failed` | `failed` |
| Upgrade to 4.18.1, which is not | `verified` | `verified` |

The first three verdicts for 0.31.1 are wrong. All 18 npm releases from 0.18.0 to
0.31.1 let through an ignore file and a gutted test script. For that wider run,
OSV-Scanner was replaced by a script that honors its ignore file.

## What we changed

- **The MCP server records the starting commit.** The code now requires it, so a
  caller cannot leave it out by accident.
- **An older workflow without that commit is refused** once there are later commits.
  Dvalin says why instead of guessing.
- **Five regression tests** go through the MCP server with real commits. Four of them
  fail on the old code. The fifth checks that a real upgrade still passes.

The fix is in [#417](https://github.com/arthurpanhku/dvalincode/pull/417), released
in 0.31.2. The advisory is
[GHSA-gcf7-pqfm-jxgm](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-gcf7-pqfm-jxgm).

## What we got wrong along the way

- **We released first and tested second.** The suspicion was written down before
  0.31.1 went out. It should have been tested before that release.
- **Our first release notes were wrong.** They said that repairs not committed yet
  had always been judged correctly. Testing older versions for the advisory showed
  that this holds only from 0.29.0. We [corrected the notes](/whats-new) and marked
  the correction.
- **The records are wrong too.** A fix record from an affected version says
  `VERIFIED`, and `verify-fix` accepts it, because the record agrees with the
  evidence inside it. An offline check cannot recover what was never observed.

## What this case does not show

- **It is not an independent review.** The maintainers, working with a coding agent,
  found the flaw, fixed it and tested the fix.
- **Dvalin did not verify this fix.** We ran 0.31.3 on #417 and three of our other
  security fixes, on macOS. All four came back `FAILED`, because our own test suite
  did not pass inside Dvalin's sandbox. One cause is that some of our tests start a
  sandbox, and macOS does not allow one inside another. We did not trace every
  failing test.
- **It could not have been `VERIFIED` anyway.** Dvalin checks findings that a scanner
  reports. The built-in scanner, the only one we used there, reported nothing for
  these flaws. They are errors in logic, which scanning rules rarely catch.
- **It says nothing about other projects.** For those, see
  [ten fixes from other projects](/blog/ten-fixes-from-other-projects).

## If you use Dvalin over MCP

1. Upgrade to 0.31.2 or later, and restart your MCP client.
2. On branches where an agent's fix was verified by an affected version, run
   `dvalin verify-pr` again. Do not rely on `verify-fix` for this.
3. Base the decision to merge on `verify-pr` or the GitHub Action, run where the
   agent cannot change the result. A verdict on the agent's own machine is feedback
   for the agent.

## Related fixes

The same week, we fixed three other ways around Dvalin's limits:

- On macOS, a project's checks could write outside the workspace:
  [GHSA-86jg-293q-96cj](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-86jg-293q-96cj).
- A repair could lift the org policy for its own local verification:
  [GHSA-cg9m-mjwj-4r6p](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-cg9m-mjwj-4r6p).
- A pull request could do the same for its own review:
  [GHSA-6g4m-72qv-fq3p](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-6g4m-72qv-fq3p).
