# Roadmap

**North Star:** make DvalinCode trivially approvable by any company's security review — controllable, transparent, auditable — while staying as convenient as any mainstream coding agent.

**Core goal:** *every repair carries its own independent proof.* As more code is
written by agents, the scarce thing stops being a fix and becomes a reason to
believe one. Dvalin decides whether a repair worked without asking whoever wrote
it, and issues that decision as a record anyone can re-derive offline — for a
repair written by our agent, by Claude Code, by Codex, or by a person.
[FVP-1 →](docs/spec/FIX-VERIFICATION.md)

Every item below is governed by one architectural rule: *no capability may bypass the policy + audit chokepoints* (see [CONTRIBUTING.md](CONTRIBUTING.md) → "governance rules"). Design docs with acceptance matrices land in `docs/` before implementation.

Issues are the source of truth for status; this file is the map. Want one of these? Comment on its issue — most have a `help wanted` or `good first issue` label.

## Recently shipped ✅

- **Web search and page reading** — `web_search` (a Tavily or Brave key, set in
  Settings) and `web_fetch` (no key) give the agent the internet without a new
  trust boundary: both obey `network` policy, `web_fetch` asks once per site per
  turn and never reaches private addresses, and every request is audited by
  origin only ([#297](https://github.com/arthurpanhku/dvalincode/pull/297)).
- **From first scan to merge gate in one step** — `dvalin init` now detects the
  project's checks, records the existing backlog as a baseline, and writes a CI
  gate for GitHub or GitLab (with a Code Quality report for the merge request
  widget, `--gitlab-codequality`). A [pre-commit hook](.pre-commit-hooks.yaml)
  runs the same policy before each commit. Every step a new project had to find
  on its own was a step where adoption stopped.
- **CodeQL as an engine** — for teams gated on GitHub code scanning, `--scanners
  codeql` verifies with the default code-scanning queries, so a Dvalin "verified"
  and the merge gate agree. Languages that need the project's build are reported
  as deferred, so such a scan reads `partial`, never clean.

- **Signed, re-executed fix records** — offline re-derivation proves a record is
  self-consistent, which a forgery also is. `dvalin reverify` (and the Action's
  `reverify: true`) now re-executes a claim on the runner: it scans the base to
  confirm the claimed targets existed, scans the head, runs the checks under the
  base commit's policy, and issues a fresh record. Records can carry Ed25519
  signatures (`keygen`, `sign-fix`, `--sign-key`), and `verify-fix
  --trusted-key` requires one from a key you name. The CI signing key is scrubbed
  from the environment before the reviewed code's checks run.
  [FVP-1 §4a, §5a →](docs/spec/FIX-VERIFICATION.md)
- **Verification on every first-party surface** — the server now returns the
  versioned scan envelope; Web/Desktop render real coverage and gate state;
  the TUI exposes offline `verify-fix`; and VS Code carries coverage into its
  status, Problems context, output channel, and offline VFR command. A partial
  zero-finding scan is never presented as complete assurance.
  [Plan →](docs/VERIFICATION-SURFACES-PLAN.md)
- **Verification in headless output** ([#205](https://github.com/arthurpanhku/dvalincode/issues/205)) —
  `dvalincode run` now reports what its scanning covered and any Verified Fix
  Record it filed, in `json` and `stream-json` as well as text. The surface with
  no human present was the last one where "no findings" could mean a half-blind
  scan. Coverage is reported, not folded into the exit code: a turn that
  finished its task with an engine missing did not fail, and the caller gates on
  it deliberately.
- **Codex + Claude plugin payload** — one distributable directory contains both
  native manifests, a shared auto-discovered security-gate skill, and the same
  local MCP server. The clients can execute repairs; Dvalin remains the
  independent verifier.
- **Proof on the pull request** — the GitHub Action re-derives a fix record on
  the runner from the file alone, recomputing the hash and re-deriving the
  verdict from the record's own evidence, so a reviewer need not trust the
  pipeline that produced it. A record edited after it was issued fails the job.
  Every scan comment also states what the scan covered.
- **Verified Fix Record** — the three verification paths (`--fix --verify`, `dvalin verify`, and the MCP server) now share one implementation that re-scans, runs the project's own checks, and reads the exit codes itself. The result is a portable record — targets before and after, commands and observed exit codes, coverage on both sides, an audit-chain anchor, a hash over canonical JSON — re-derivable offline with `dvalin verify-fix` or the `dvalin_verify_fix` MCP tool. The executor is recorded and never consulted. [FVP-1 →](docs/spec/FIX-VERIFICATION.md)
- **Honest scan coverage** — every scan reports `complete` / `partial` / `unknown`, and a baseline finding whose engine did not run is now reported as `unknown` rather than as *resolved*. Absent because unlooked-for is not absent because fixed.
- **FVP-1, an open profile** — the fix-verification contract (executor/verifier separation, observed exit codes, re-derivable records, coverage honesty) published as a vendor-neutral spec any security tool can implement and be held to, this one included.
- **stdio / local MCP servers** ([#52](https://github.com/arthurpanhku/dvalincode/issues/52)) — local MCP without any network egress, so a server stays usable under `network: off`. Starting one is command execution that happens outside `registry.run`, so it is gated by `checkCommand` before spawn and runs under the shell tool's subprocess sandbox; servers are per-run children stopped when the turn ends. [Design →](docs/GOVERNED-MCP.md#local-stdio-servers)
- **Release Evidence Pack** — every release now ships `dvalincode-v<version>-evidence.json`, produced by the shipped binary from two real governed runs (one allowed, one blocked by policy) and re-verifiable offline before you install anything. [Design →](docs/RELEASE-EVIDENCE.md)
- **PCP-1, an open profile** — the provider-boundary contract ([egress, credentials, audit, policy binding](docs/spec/PROVIDER-CONFORMANCE.md)) published as a vendor-neutral spec any agent runtime can implement and report against, not just a DvalinCode test file.
- **Evidence Pack v1** ([#51](https://github.com/arthurpanhku/dvalincode/issues/51)) — offline-verifiable governance bundle (resolved policy + hash, audit chains, enforcement posture) mapped to OpenSSF / ISO-42001 clauses.
- **`run-tool` policy bypass fixed** ([#45](https://github.com/arthurpanhku/dvalincode/issues/45)) — the CLI entrypoint now resolves org policy like every other surface.
- **Durable-session transport wiring** ([#46](https://github.com/arthurpanhku/dvalincode/issues/46) · [#47](https://github.com/arthurpanhku/dvalincode/issues/47)) — stable `messageId` for idempotent replay, plus recovered-turn notices in the TUI and web UI.
- **MCP discovery audit anchoring** — acting turns record discovery outcomes in the same chain as tool calls ([#56](https://github.com/arthurpanhku/dvalincode/issues/56)).
- **Governed harness mode** ([#115](https://github.com/arthurpanhku/dvalincode/pull/115)) — headless runs, an MCP server surface, and the unattended permission tier.

## Web and core workflow development

The [implementation plan and acceptance matrix](docs/ROADMAP-TOOLS-PLAN.md)
track this batch. These entries describe the working tree ahead of release.

| Ref | Implementation status |
|---|---|
| [#297](https://github.com/arthurpanhku/dvalincode/pull/297) | Web search and public page reads shipped. Credentialed search redirects are now restricted to the configured origin. |
| [#298](https://github.com/arthurpanhku/dvalincode/issues/298) | Tool output redaction and count-only audit are implemented. |
| [#299](https://github.com/arthurpanhku/dvalincode/issues/299) | Loopback design and acceptance criteria are written. Process supervision and loopback enforcement remain open. |
| [#300](https://github.com/arthurpanhku/dvalincode/issues/300) | Opt-in workspace snapshots, conflict-checked rollback, CLI listing, Web Rollback / Keep, and `run --checkpoint` are implemented. Commit UI and coverage for ignored output and Git index changes remain open. |
| [#301](https://github.com/arthurpanhku/dvalincode/issues/301) | Opt-in, governed diagnostics after file edits are implemented. |
| [#302](https://github.com/arthurpanhku/dvalincode/issues/302) | Bounded parallel batches for opted-in reads are implemented. |
| [#303](https://github.com/arthurpanhku/dvalincode/issues/303) | Policy ceilings for text on direct OpenAI and Anthropic endpoints are implemented. Other providers and image accounting remain open. |
| [#304](https://github.com/arthurpanhku/dvalincode/issues/304) | CycloneDX generation and Authenticode workflow wiring are implemented. A credentialed release run is pending. |
| [#305](https://github.com/arthurpanhku/dvalincode/issues/305) | Structured questions are available in TUI and Web/Desktop. |
| [#306](https://github.com/arthurpanhku/dvalincode/issues/306) | Web/Desktop accepts active-turn image attachments for supported models. |
| [#307](https://github.com/arthurpanhku/dvalincode/issues/307) | Operator-configured pre/post tool commands use the governed check path. |
| [#308](https://github.com/arthurpanhku/dvalincode/issues/308) | Common check diagnostics include file, line and message alongside raw output. |
| [#309](https://github.com/arthurpanhku/dvalincode/issues/309) | Multi-file replacements in existing UTF-8 files support preflight, diff and hash-checked undo. |
| [#310](https://github.com/arthurpanhku/dvalincode/issues/310) | SearXNG is selectable via Settings or the operator environment for publicly reachable endpoints. |

## Now / next up

| Item | Why it matters | Ref |
|---|---|---|
| **Verifier-driven fix loop** | CI scanners (Snyk) block a change, an agent's patch is blocked again, and a person relays output and rebases by hand. Dvalin referees the loop: same scanner as the gate (Snyk engines — shipped), change-added suppressions neutralized (shipped), a bounded `--until-clean` loop with delta-only feedback and stop rules (shipped), reproduce-then-fix for code findings plus evasion detection (shipped), rebase inside the loop and CI re-execution of the reproduction (shipped), `dvalin loop-stats` over the round logs — rounds to green, stop rule, what stayed open (shipped). Next: run it on real repositories with real agents and publish the numbers. | [Strategy](docs/SECURITY-AGENT-STRATEGY.md#positioning-the-referee-of-the-remediation-loop) |
| **Distribution + live conformance** | Publish the dual Codex/Claude payload and VS Code extension, then upgrade the weekly harness from configuration/handshake checks to a real `dvalin_scan` call on both current clients. Publish the dated compatibility result instead of an evergreen claim. | [Integrations](integrations/) · [Harness](.github/workflows/harness-interop.yml) |
| **Fix-verification adoption** | Measure repositories reaching their first VFR, surface its hash in PR/release evidence, and shorten install-to-proof time. The contract is visible now; the remaining work is activation rather than another UI projection. | [Plan](docs/VERIFICATION-SURFACES-PLAN.md) · [FVP-1](docs/spec/FIX-VERIFICATION.md) |
| **Judging the change, not only the fix** | FVP-1 settles whether a repair was real; it cannot settle whether a change is what a person expected, and asking a model reproduces the defect FVP-1 exists to avoid one layer up. Draft profile: fix the standard before the change, detect departures from it mechanically, and name what nothing examined so human attention goes there. `dvalin review` is a prototype: the diff-decidable classes, plus residue from a coverage mapping it runs itself and credits from nothing else. It claims no conformance level, because approval binding and the record are not built. The first question is whether a contract can be approved more cheaply than the diff can be read. | [IDP-1 draft](docs/spec/INTENT-DEVIATION.md) · [Plan](docs/INTENT-DEVIATION-PLAN.md) |
| **Provider adapter conformance suite** | The executable half of [PCP-1](docs/spec/PROVIDER-CONFORMANCE.md) — the shared contract every provider must pass (egress containment, credential containment, audit, policy binding). Turns "should we trust a new provider?" into an objective gate. | [#118](https://github.com/arthurpanhku/dvalincode/issues/118) |
| **Structured approval engine** | Upgrade boolean approvals to scoped grants ("allow `npm test` for this run") — subject, scope, expiry, recorded in audit. | [#53](https://github.com/arthurpanhku/dvalincode/issues/53) |
| **Harness-mode + unattended-tier test coverage** | Pin the most governance-sensitive path (no human in the loop) with bypass-proof tests. | [#119](https://github.com/arthurpanhku/dvalincode/issues/119) |
| **Secrets stay out of model requests** | Follow-up: extend format coverage and measure redaction on representative tool output. | [#298](https://github.com/arthurpanhku/dvalincode/issues/298) |

## Next

| Item | Why it matters | Ref |
|---|---|---|
| **Read-only Explore subagent** | Parallel read-only exploration that inherits the parent policy and gets its own audit chain linked to the parent run. | [#54](https://github.com/arthurpanhku/dvalincode/issues/54) |
| **Remediation worktree under the sandbox profile** | Close the documented exemption for the two local git calls (needs sandbox write access to the remediation dir first). | [#55](https://github.com/arthurpanhku/dvalincode/issues/55) |
| **Local dev-server loop (design first)** | Implement run-scoped process supervision and an enforced loopback-only profile. The design and acceptance criteria are recorded in the implementation plan. | [#299](https://github.com/arthurpanhku/dvalincode/issues/299) |
| **Run-level rollback** | Extend snapshot coverage and add the commit flow. | [#300](https://github.com/arthurpanhku/dvalincode/issues/300) · [Plan 09](requirements/plans/09-checkpoint-rollback.md) |
| **Diagnostics after edits** | Extend project diagnostics to language-server navigation. | [#301](https://github.com/arthurpanhku/dvalincode/issues/301) |
| **Parallel read-only tool calls** | Evaluate additional tools for opt-in concurrency. | [#302](https://github.com/arthurpanhku/dvalincode/issues/302) |
| **Token and cost budgets in policy** | Extend budget accounting to more provider endpoints and image requests. | [#303](https://github.com/arthurpanhku/dvalincode/issues/303) |
| **SBOM and Windows signing in releases** | Configure CI signing credentials and verify the signed Windows release end to end. | [#304](https://github.com/arthurpanhku/dvalincode/issues/304) · [Threat model §6](docs/THREAT-MODEL.md) |

## Later

- **Native provider adapters** (Anthropic, Responses API) behind `governedProviderFetch` — reasoning, caching, structured output; model capability manifest + policy-driven model allowlists.
- **Windows subprocess network isolation** (currently honest fail-closed / `unavailable`).
- **ACP editor interop** — one adapter on `runAgentTurn` instead of N editor plugins.
- **Server-mediated enforcement** — hard policy custody beyond local tamper-evidence (the "A5" track in [APPROVABILITY-PLAN.md](docs/APPROVABILITY-PLAN.md)).

## Non-goals

Deliberate, not omissions:

- **In-process plugin loading** (from npm or local dirs) — arbitrary code inside the trust boundary is the opposite of approvable. Extensibility goes through governed MCP and skills.
- **Operating our own cloud sync / sharing service or marketplace** — the value proposition is local-first custody. Shipping a local skill + MCP payload through a client vendor's plugin directory is distribution, not a new trust boundary owned by Dvalin.
- **Feature parity with large agent runtimes** — we compete on *approvability*, not surface area.
- **An AI-native detection engine** — reasoning models as the primary scanner is a well-funded race we would enter last and with the least data. Dvalin stays engine-neutral: it orchestrates whatever engines you have, and competes on the evidence and verification layer above them, where the executor of a repair is not also its judge.
- **Persistent unattended PTY** — the one-shot, sandboxed shell is a security feature; long-lived interactive terminals need a governance design first.
