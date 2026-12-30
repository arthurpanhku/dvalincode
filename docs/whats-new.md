# What's new

**English** · [中文](zh/whats-new.md)

Highlights of each release, newest first. Every change in every version is on
the [releases page](https://github.com/arthurpanhku/dvalincode/releases).

## 🧪 What's New in v0.32.0 — a test that always failed no longer decides

**Upgrade if your project has tests that already fail, or tests on a Mac that use Unix
sockets.** Both made Dvalin answer `FAILED` for real fixes. We found them by running it
on [ten fixes from other projects](/blog/ten-fixes-from-other-projects).

- **A check that was already failing does not count against the change.** When a check
  fails, Dvalin runs it again on the code before the change and compares the failed
  tests by name. If all of them failed there too, the verdict is `NOT DETERMINED`
  instead of `FAILED`. It is never `VERIFIED`, because a test that fails anyway cannot
  show that the change broke nothing. One new failure and it is still `FAILED`.
- **On macOS, tests can use Unix sockets of their own.** They must lie directly in the
  temporary directory that Dvalin makes for each check. Sockets of other programs, such
  as Docker or ssh-agent, stay blocked.

**Before you upgrade:**

- **The GitHub Action's `referee` lets one more kind of pull request through.** One that
  declares no repair used to be blocked when its checks failed. It now passes if those
  checks were already failing. A pull request that declares a repair is still blocked by
  anything except `VERIFIED`. If your workflow uses `@v0`, you get this without changing
  anything.
- **A failing check runs twice,** so those runs take longer.
- **On macOS, checks get a new `TMPDIR`,** and can no longer delete or rename socket
  files outside it. With `network: off`, the directory stays the same and all sockets
  are refused, as before.
- **Fix records may carry a new `before` field on a failed check.** Older versions of
  Dvalin accept such a record but show it as `FAILED`.

**Known limits:**

- Upgrading a Node or Python dependency in a project whose tests already fail is still
  `FAILED`. Only the new version is installed, so Dvalin cannot tell what failed before.
- The comparison needs the names of the failed tests, and reads the output of
  [common test tools](cli.md#checks-that-were-already-failing) only.
- On macOS, a socket in a subdirectory of the temporary directory, in the workspace or
  at a fixed path such as `/tmp/app.sock` is still refused.

---

## 🔧 What's New in v0.31.4 — fewer real fixes rejected

**Upgrade if you verify fixes on a Mac, or build your project before verifying it.**
We ran v0.31.3 on ten real fixes from open-source projects, and it wrongly answered
`FAILED` for four of them. This release fixes the two causes in Dvalin. Both only
rejected good fixes; neither let a bad one through.

- **On macOS, tests can start a local server.** Dvalin's sandbox used to block every
  connection, even a test talking to its own server, so many web projects could not
  pass. Checks can now use ports on this machine. Connecting directly to another
  machine is still blocked.
- **Build output no longer counts as a new vulnerability.** If your working tree held
  files that git ignores, such as a compiled `lib/`, `verify-pr` and the GitHub Action
  could report old findings in them as new. They are now left out of what counts as
  new, and the report names them. Ignored files that were committed anyway still count.

**Before you upgrade on macOS:** code under review can now also reach other services
running on your Mac, such as a database without a password, or a local proxy that
leads to the internet. If a test server listens on every address, other machines on
your network may be able to reach it. To keep the old behavior, set `network: off` in
[your policy](POLICY-REFERENCE.md#network-posture); it also takes external scanners
offline.

**Known limit:** on macOS, tests that use Unix sockets still fail in the sandbox. (v0.32.0 allows a test's own sockets.)

---

## 🔧 What's New in v0.31.3 — maintenance only

**Nothing changes in how Dvalin behaves.** If you are on v0.31.2, there is no need to
hurry. If you are on v0.31.1 or earlier and an agent verifies its fixes over MCP,
upgrade for the security fix in v0.31.2
([GHSA-gcf7-pqfm-jxgm](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-gcf7-pqfm-jxgm)).

- **Dvalin's own tests are more reliable.** Two of them rebuilt the same files while
  others were using them, so a run could fail now and then for no real reason.

---

## 🔒 What's New in v0.31.2 — MCP verdicts see committed repairs

**Upgrade if a coding agent verifies its fixes through Dvalin's MCP server.** If you
use only the CLI or the GitHub Action, nothing changes for you.

- **Security fix: over MCP, hiding a vulnerability could come back as `verified`.**
  `dvalin_begin_verification` did not record the commit the work started from. If
  the agent committed its repair before calling `dvalin_verify_findings`, Dvalin
  compared the repair with itself and saw no change. For a vulnerable dependency,
  committing only an ignore file, or an upgrade together with a gutted test script,
  was judged `verified`. Both are now `failed`, as they are in the CLI. Affects
  v0.18.0 to v0.31.1. Up to v0.28.0, a code finding could be hidden the same way.
  See
  [GHSA-gcf7-pqfm-jxgm](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-gcf7-pqfm-jxgm).
- **Correction:** these notes first said that repairs not committed yet were judged
  correctly. That holds from v0.29.0. Before that, a gutted test script was missed
  even without a commit, and before v0.22.0 so was an added ignore file.
- **Real code fixes can now be `verified` after a commit.** For the same reason, a
  committed fix with a test that reproduces the vulnerability came back as
  `not-determined`.

**What to do:**

- Restart your MCP client after upgrading, so that it starts the new server. If its
  configuration names a version, change that too.
- Check fixes that an agent verified over MCP: those it had committed first, and any
  verified with v0.28.0 or earlier. Run `dvalin verify-pr` from v0.31.2 on the
  branch. Do not rely on `verify-fix` for this: it accepts the wrong records too.
- If a workflow begun by an older version is refused because it "does not record the
  commit it started from", start a new one on the code before the repair, or use
  `dvalin verify-pr`.

---

## 🔒 What's New in v0.31.1 — tighter limits on checks that run on your machine

Upgrade if you verify code you do not fully trust on a Mac, or if you use a
`dvalin.policy.json` with `verify`, `remediate` or the MCP tools. If you only use
the GitHub Action on Linux runners, nothing changes for you.

- **Security fix: on macOS, a check can no longer write anywhere on your disk.** A
  project's checks are the code being judged. They ran without network, but could
  write any file you can. They can now write only to the workspace and temporary
  directories. Affects v0.31.0 and earlier. Reading files is still not limited. See
  [GHSA-86jg-293q-96cj](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-86jg-293q-96cj).
- **Security fix: a repair cannot lift the org policy it started under.** `verify`,
  `remediate` and the MCP verification tool reread `dvalin.policy.json` from the
  workspace, so a repair that deleted or relaxed the file had its checks run
  without those limits. They now keep the policy from the start of the work. An
  edit made meanwhile can add a limit, but not lift one. Affects v0.18.0 to
  v0.31.0; limits in the machine policy were not affected. See
  [GHSA-cg9m-mjwj-4r6p](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-cg9m-mjwj-4r6p).

**What may need a change:**

- On macOS, a check that writes outside the workspace, such as to a cache in your
  home directory, now fails with "Operation not permitted". Have it use a temporary
  directory. npm, pnpm, Yarn, pytest, Go, Bun and uv were tested and work as they
  are; Cargo and Maven were not tested. Go checks take a few seconds longer,
  because each one gets a fresh cache.
- After you relax the policy on purpose, run a new scan. A workflow that is already
  open keeps the old limits.

The security docs now say when the sandbox applies. **On Linux it does so only with
`network: off`**; by default, checks there have your network and file access. See
the [threat model](THREAT-MODEL.md#_7-sandbox-escape).

---

## 🔒 What's New in v0.31.0 — a pull request cannot lift its own limits

Upgrade if you keep a `dvalin.policy.json` in your repository. If you have no org
policy and do not start `mcp-serve` with `--max-permission-mode`, nothing changes
for you.

- **Security fix: pull requests are verified under the base branch's org policy.**
  `verify-pr`, `referee` and `reverify` read `dvalin.policy.json` from the pull
  request being judged, so one that deleted or relaxed the file had its checks run
  without those limits. On Linux, lifting `network: off` also removed the sandbox.
  They now read it from the base commit, and the report says when a change edits
  the file. Affects v0.22.0 to v0.30.1. Limits set in the machine policy were not
  affected. `scan`, `remediate`, `verify` and the MCP tools still read the policy
  in the working tree, so put limits that must hold there in the machine policy.
- **⚠️ Breaking: a policy file that cannot be applied now stops the run.** One with
  broken JSON or an unknown or misspelled key used to be skipped silently, along
  with every valid limit in it. Dvalin now runs nothing, exits **3**, and names the
  file and the problem.
- **⚠️ Breaking: the org policy has two settings left, `commands` and `network`.**
  `modes`, `providers`, `models`, `paths`, `tools`, `mcp`, `maxToolCalls`,
  `maxTokens`, `maxCostUsd` and `unattended` bounded the agent that v0.30.0
  removed, and nothing enforced them any more. `network: endpoint-only` is gone
  too; use `off`, which did the same for the processes Dvalin starts.
- **⚠️ Breaking: `mcp-serve --max-permission-mode` was removed.** It capped the
  agent's task tool, which is gone. An MCP client configured to pass it can no
  longer start the server.

**Before you upgrade:** delete those keys from your policy files, the machine one
included, and change `endpoint-only` to `off`. Remove `--max-permission-mode` and
its value from your MCP client configuration. Fix the policy on the base branch
first: a pull request cannot be refereed while the policy on its base is unusable.
The [policy reference](POLICY-REFERENCE.md) has the full format.

The security docs were also corrected, and pages describing removed controls were
deleted.

---

## What's New in v0.30.1 — one name for the scan-and-fix command

- **`remediate` works on the shipped binary.** 0.30.0 registered the
  scan-and-fix command as `dvalin` on the `dvalincode` entry point and as
  `remediate` on the `dvalin` one — and only the first is compiled into the
  release archives, so `dvalin remediate` existed nowhere you could install it.
  Both entry points now register `remediate`, with `dvalin` kept as an alias, so
  `dvalincode dvalin`, `npx dvalincode dvalin …` and the GitHub Action keep
  working unchanged.
- **Homebrew installs `dvalin` as well as `dvalincode`**, and `brew info` says
  what Dvalin is rather than describing the coding agent that 0.30.0 removed.
  One binary ships; `dvalin` is a second symlink to it.

Nothing else changed. If you are on 0.30.0 and only ever type `dvalincode`, this
release does nothing for you.

---

## ✂️ What's New in v0.30.0 — only the referee is left

Dvalin was two things in one package: a referee for security fixes, and a coding
agent with a terminal UI and a web GUI. The agent is gone, and so is everything
that served it.

- **⚠️ Breaking: the built-in agent, the terminal UI and the web GUI were
  removed.** `ask`, `chat`, `tui`, `run`, `serve`, `tools`, `run-tool`,
  `memory`, `provider`, `data`, `checkpoint`, `trust`, `policy`, `evidence`,
  `report`, `review` and `update` no longer exist. `dvalincode` still works as
  an alias for `dvalin`, and a removed command answers with where its job went
  rather than "unknown command".
  **Nothing about judging a fix changed** — `verify-pr`, `referee`, `reverify`,
  `verify-fix`, `sign-fix` and the fix loop behave exactly as before, and every
  record issued by an older version still re-derives.
- **Fixes come from the agent you already have.** The `--executor` for a `--fix`
  run is now Codex, reached as a subprocess, with room for the others.
  Dvalin shipping an agent of its own made it both the executor and the
  verifier, which is what §2 of its own profile exists to prevent. Removing the
  agent removes the conflict instead of documenting it.
- **The VS Code extension was removed.** It never reached a marketplace and had
  no extension-facing change in its last two releases.
- **Four runtime dependencies fewer** — `express`, `cors`, `express-rate-limit`
  and `ws` served the web GUI. What is left is `commander`, `zod` and
  `fast-glob`. Both security advisories this project has published were in code
  that this release deletes.

What this does not change: the verdict rules, the record format, FVP-1, the
GitHub Action, the pre-commit hook, the MCP server, or `dvalin agents connect`.

---

## 🔒 What's New in v0.29.2 — security fix for provider egress

- **A model provider could redirect requests into your internal network** — the
  guard that keeps provider traffic on the public internet classified a host by
  the shape of its address, so an IPv4-mapped IPv6 literal such as
  `http://[::ffff:169.254.169.254]/` (and NAT64 and 6to4 forms) slipped through
  as public even though the kernel still routes it to the embedded private
  address. A provider endpoint you point Dvalin at — or a redirect from one —
  could reach loopback, your LAN or the cloud metadata service, and read the
  response back. It now classifies the parsed address, so these forms are
  refused. Affects v0.12.0 to v0.29.1; found by @Edneam. Nothing to change in
  your setup — just upgrade.

---

## 🔒 What's New in v0.29.1 — security fix for signed fix records

- **The Action exposed the signing key to the code it was checking** — with
  `signing-key` set, v0.22.0 to v0.29.0 left the private key in the environment
  of the project's checks, which are the pull request's own code. This happened
  with `reverify: true`, and in v0.28.0 and v0.29.0 also with `referee: true`,
  which this entry did not say until 2026-12-27. Anyone who could open a pull
  request that receives your secrets could have copied the key and signed records
  with it. The Action now signs in a separate step, after the checks have
  finished.
  **If you used `signing-key`:** move the Action to `@v0` or `@v0.29.1`,
  create a new key with `dvalin keygen`, and stop trusting the old public key.
  Upgrading only the CLI is not enough, and an Action pinned to `@v0.28.0` to
  keep the old rule must not be given a `signing-key`. If you never set
  `signing-key`, you are not affected. GitHub does not pass secrets to pull
  requests from forks unless the workflow uses `pull_request_target`. Details:
  [GHSA-rhww-6fg4-jpvq](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-rhww-6fg4-jpvq).
- **You can see why a check failed** — `referee`, `reverify`, `verify-pr` and
  `security verify` print the end of a failed check's output to the terminal and
  the Actions log, with known credentials replaced. It is never written to a
  record, the JSON report or a pull request comment.

---

## ⭐ What's New in v0.29.0 — a code fix has to show the vulnerability is gone

Clean scanners and passing tests are not proof of a fix. `globalThis['eval'](x)`
silences the rule for `eval(x)`, passes the same tests, and is just as
exploitable. Until now DvalinCode called that VERIFIED. It no longer does.

- **⚠️ Breaking: a code fix needs a reproduction** — a code finding is
  `VERIFIED` only when a test the change brings fails on the unfixed code and
  passes, unchanged, with the fix. Dvalin runs it on both versions itself.
  Without one the answer is `NOT DETERMINED`. Dependency upgrades are exempt.
  Fix records issued under this rule are `dvalin-fix-record/v5`; older records
  still verify under the rules they were issued with.
- **`dvalin verify-pr`** — one command to run on a pull request, with nothing to
  configure. It finds the base, what the change claims to fix and who wrote it,
  then gives the same verdict the referee would in CI.
  [How it works →](cli.md)
- **⚠️ Breaking: one verdict, three words, three exit codes** — `VERIFIED` (0),
  `FAILED` (5) and `NOT DETERMINED` (6) everywhere: the CLI, MCP tools, the
  Action, the app and the VS Code extension. The referee's `CONFIRMED` and
  `NOT CONFIRMED` are gone, and `NOT DETERMINED` no longer exits 0.
- **Claim a fix in one file** — `Dvalin-Declares: rule:dvalin/eval@src/app.js`
  claims that file only, so repairing one of three `eval` calls no longer fails
  for the other two. The report lists the files the verdict does not cover.
- **Switching off the check is not a fix** — a change now fails if it skips a
  test, rewrites what a check command runs, or relaxes the security step in CI.
  Edits to scanner rule files are undone before the scan that decides.
- **Fewer false failures** — an untracked `.venv` or `node_modules`, or a
  changelog or comment that mentions `eval(...)`, no longer counts against a
  fix. Neither do the result files the Action itself writes, which could fail a
  genuine fix while a similar finding remained elsewhere. For pytest, the reproduction uses the project's own virtualenv.
- **Keenable for `web_search`** — an optional extra search backend, off unless
  you add a key or opt in. Setup is in the guide for that release.

**Before you upgrade**

- **Workflows get the new rule as soon as this version is released**, even with
  the Action pinned to an older tag, because it installs the latest CLI by
  default. A pull request that declares a code fix and brings no such test will
  fail the referee job, which is likely for bots such as Copilot Autofix. Add a
  test that attacks the vulnerable code. To stay on the old rule for now, pin
  both: the Action at `@v0.28.0`, and its `version` input at `'0.28.0'`. Pull
  requests that declare nothing still pass.
- **Scripts that act on exit 0**: `referee` and `reverify` now exit 6 when
  nothing could be established, and `verify-fix` exits 5 or 6 when the record is
  intact but the repair is not verified.
- **Workflows that read the Action's outputs**: use `referee-verdict`,
  `fix-record-verdict` and `reverify-verdict`. The older true/false outputs
  still work but cannot express the third answer.
- **Anyone who checks your fix records** needs v0.29.0 or later to read v5.

**Known limits** — Dvalin cannot tell whether a test exercises the vulnerability
or something else the change altered; the record names the test so that a
reviewer can. On macOS, checks that open local sockets fail in the sandbox.
[What the threat model does not claim →](THREAT-MODEL.md#what-this-model-deliberately-does-not-claim)

---

## ⭐ What's New in v0.28.0 — referee a fix that arrived with no evidence

Most security fixes now arrive from a bot — Dependabot, Copilot Autofix, Snyk.
Each says what it fixed, attaches nothing a reviewer can check, and gets merged
on the strength of its own summary. DvalinCode can now act as the referee: take
the claim, re-derive it, and answer.

- **`dvalin referee`, and `referee: true` in the Action** — point it at a fix
  that came with no Verified Fix Record. It reads what the change claims, scans
  the base and the head, runs the project's own checks under the **base**
  commit's policy, and returns one of three verdicts: `CONFIRMED`,
  `NOT CONFIRMED` (the job fails), or `NOT DETERMINED` — it claims nothing and
  passes. A referee that cannot tell says so rather than guessing.
- **A claim is read only in the change's own voice** — quoted text is stripped,
  so an advisory somebody pasted into a reply is never treated as something
  this change says it fixed.
- **An advisory is matched by every id it is known under** — a scanner may
  report `CVE-2026-137199` as the rule and name `GHSA-ghv9-86vm-4v8m` only in
  the message. Findings now carry both, read from the advisory pages the rule
  links to, so a claim written with either id still matches the finding.
- **`Dvalin-Declares:` for a fix a person wrote** — prose is not a claim. A
  hand-written fix names its advisory ids in a trailer, and `--trailers-only`
  reads nothing else, so a description that merely *mentions* an advisory is
  never refereed as a claim about it.
- **A `review` prototype, and the IDP-1 draft** — a first prototype for the other
  half of the question: not whether a fix is real, but whether a change is what
  a person expected. It reports **residue** — the changed regions nothing
  examined — and never reports a class it did not evaluate as clean.
  *(The prototype was removed in 0.30.0; the profile stands.)*
  [IDP-1 draft →](spec/INTENT-DEVIATION.md)
- **The Action gates by default** — `fail-on` now defaults to `high` rather than
  reporting and passing, because a job that cannot fail tells a reviewer
  nothing. A moving `v0` tag follows each release, so a workflow can name a
  major version instead of a version that goes stale.
- **The security-gate skill installs itself** — `dvalin agents connect` installs
  it into Claude Code and Codex, so the agent fixing the finding is told to fix
  the cause, never to suppress, and not to call a fix done before the verdict
  passes.

---

## ⭐ What's New in v0.27.0 — two products: the CLI and the desktop app

DvalinCode now ships as two products over one engine, each released,
installed and documented on its own.

- **The installer installs one product at a time** — `curl … install.sh | bash`
  installs the CLI only. On macOS, `curl … install.sh | bash -s -- --gui`
  installs only `DvalinCode.app` and touches no `PATH`. The app no longer comes
  along with the CLI, and `DVALINCODE_NO_APP` is gone.
- **A Windows installer for the desktop app** —
  `dvalincode-gui-v*-windows-x64-setup.exe` installs per-user under
  `%LocalAppData%\Programs\DvalinCode`, with no administrator and no UAC
  prompt, adds a Start menu entry and an uninstall entry, and installs the
  Microsoft Edge WebView2 Runtime if it is missing. The `.exe` now carries its
  icon and version, and opens no console window beside the app.
- **Every desktop release is tried on Windows first** — before anything is
  published, the release workflow installs the app, starts it, checks that its
  window loads the UI and signs in to the embedded server, closes it, and
  uninstalls it.
- **The desktop app is for macOS and Windows** — the Linux desktop build, which
  had never been run, is gone. On Linux, run the CLI, and `dvalincode serve` for
  the web UI.
- **The CLI archives carry the CLI only** — `start.sh` and `start.bat` are gone;
  `dvalincode serve` starts the web GUI.
- **A guide per product** — the README is now a landing page, with a
  [CLI guide](cli.md) and a desktop app guide, in English and Chinese.

---

## ⭐ What's New in v0.24.0 — web access, more governed tools, a leaner GUI

- **The GUI server requires an access token** — `dvalincode serve` now refuses
  `/api` and `/ws` without the token it mints at each start, and the desktop
  app's embedded server does too from its next build. The printed launch link
  carries the token once, and the page trades it for an HttpOnly cookie; scripts
  send `Authorization: Bearer`. `DVALINCODE_SERVER_TOKEN` keeps one token across
  restarts. A link without it opens an unlock screen.
- **A leaner GUI** — the web GUI (and the desktop app from its next build) has
  one sidebar for every workspace: New chat (⌘N), the Chat / Code / Dvalin
  switch (Home is now Chat), recent conversations grouped by project, and
  Settings at the bottom. Ask and Collaborate move into the composer's mode
  menu. Controls that did nothing, like the intensity picker and the sidebar
  prompt templates, are gone. Enter no longer sends a message while an input
  method is still composing, the connection comes back after sleep, and the
  light theme renders code legibly.
- **The agent can search and read the web** — `web_search` uses Tavily, Brave
  Search or your own SearXNG endpoint. `web_fetch` reads a public page as text,
  asks once per site per turn, and refuses private, loopback and metadata
  addresses. Both follow the policy's `network` level and are audited by origin.
- **More governed tools** — read-only Git history (`git_log`, `git_show`,
  `git_blame`), regex search, ranged reads, batched `edit_file`, multi-file
  `apply_patch`, an `update_plan` checklist, structured `ask_user` questions,
  and image attachments in the GUI. Each passes the same policy and approval
  checks as every other tool.
- **Secrets stay out of the model** — tool output is filtered for recognizable
  credential formats before it is sent, and `write_file`, `edit_file` and
  `apply_patch` refuse to write the redaction placeholder back over a real key.
- **Budgets and rollback** — a policy can cap model spend with `maxCostUsd`.
  `dvalincode run --checkpoint` snapshots covered files, so
  `dvalincode rollback <run-id>` can restore them after a headless run, whether
  it succeeded or failed.
- **Stricter headless runs** — one policy snapshot holds for the whole run,
  unattended runs refuse a policy they cannot apply, and resumes stay in their
  original workspace. `stream-json` consumers should read
  `tool_call.inputSummary` instead of `tool_call.input`.
- **Release inventories** — every release now ships CycloneDX SBOMs for the CLI
  and the web bundle.

---

## ⭐ What's New in v0.23.0 — connect Dvalin to the agents you already use

- **`dvalin agents` finds the coding agents on this machine** — Claude Code,
  Codex, Cursor, VS Code, Gemini CLI and OpenCode, and where Dvalin is already
  connected to each. It only looks: a command on `PATH`, the folder the agent
  creates, or its macOS app. Nothing is run or written.
- **`dvalin agents connect` wires Dvalin in** — it plans the MCP entry for every
  agent that lacks one and writes only with `--yes`, through the same writers as
  `mcp-install`. That command now also covers Codex (through `codex mcp add`),
  Gemini CLI and OpenCode. [Editors and MCP →](../integrations/mcp/)
- **CC Switch support** — `dvalin agents connect cc-switch` hands Dvalin to
  CC Switch through its own import link, and CC Switch syncs it into every agent
  it manages. `provider set cc-switch` now points at CC Switch's local routing,
  `127.0.0.1:15721`. It used to point at port 3456, which belongs to
  claude-code-router.
- **Import Codex Security scans** — `dvalin import` reads a sealed Codex
  Security scan directory, checking its manifest, hashes and coverage, or a
  SARIF handoff, into remediation cases. A portable Codex security skill and a
  repository-local plugin marketplace ship alongside.
  [Codex Security interop →](../integrations/codex-security/)
- **MCP clients learn the workflow when they connect** — at initialization the
  server tells an agent to scan uncommitted changes, check coverage before
  trusting zero findings, then inspect a finding and ask for independent
  verification.
- **A failed turn keeps its work** — a turn that fails part-way now saves what it
  finished, so its session can resume, and the audit log records its iterations
  and tokens.

---

## ⭐ What's New in v0.14.0 — Dvalin security engineering

- **Home unifies Chat and Cowork** — the GUI now has a single Home workspace
  with read-only Ask and approval-gated Collaborate intents, while keeping the
  same project and conversation context.
- **Code is focused again** — the old Security and Routines panels have been
  removed from Code so its sidebar is dedicated to projects and autonomous
  implementation.
- **Dvalin is a first-class workspace** — orchestrate the built-in scanner plus
  installed Semgrep CE, Trivy, and OSV-Scanner; import SARIF; score and triage
  findings; persist remediation cases; and create isolated repair worktrees.
- **One flow from evidence to draft PR** — selected findings can launch an
  evidence-backed Agent fix, run focused tests/typecheck/build and a fresh scan,
  review the diff, and explicitly publish a draft PR without automatic merge.
- **Agent loops converge sooner and cost less** — investigation-before-edit and
  stall detection reduce repeated failed actions, general tool output is
  bounded, prompts remain append-only for cache reuse, and provider usage now
  accounts for cache hits/misses.
- **Provider and evaluation upgrades** — native Anthropic prompt caching and
  cache accounting are supported, and the SWE-bench Docker harness reports
  official scores, policy violations, stalls, and token/cache metrics.

---

## ⭐ What's New in v0.12.4 — finish the task before stopping

- **Process narration no longer ends a task** — responses such as “let me
  verify the file” are recognized as pending work, and the agent immediately
  continues with the promised action instead of treating them as a final answer.
- **Truncated responses automatically recover** — provider finish reasons are
  preserved, so output cut off by a token limit triggers another model step.
- **Normal coding turns get room to finish** — the per-turn action limit is now
  an emergency 100-action guard rather than a routine 15-action stopping point;
  stricter organization policy limits still take precedence.
- **Completion is explicit** — Code mode is instructed to return a tool-free
  answer only after the requested work and focused validation are complete.

---

## ⭐ What's New in v0.12.3 — resilient long-running Code mode

- **Long coding turns keep going** — Code mode now compacts context during an
  active tool loop, accounts for the full provider request when estimating
  tokens, and raises the default iteration checkpoint from 10 to 40.
- **Interruptions are resumable** — completed tool state is persisted when a
  turn is interrupted or its connection closes, so a follow-up `continue`
  resumes from the actual workspace progress.
- **Visible, quieter agent activity** — running sessions show a sidebar loading
  state, each response reports elapsed work time, and its Action timeline is
  available on click while raw Tool Calls stay collapsed by default.
- **GitHub workflows from Code mode** — network-aware `git` and GitHub CLI
  (`gh`) operations now support pull, push, PR creation, and Actions/repository
  commands through the governed shell approval path.
- **Safer releases** — package and CLI versions are synchronized, and
  `prepublishOnly` runs the build, typecheck, and test suite before publishing.
- **Simple tasks stay simple** — the Action budget is enforced across the whole
  turn instead of resetting on every model iteration, and Code mode is prompted
  to take the shortest direct path and stop when focused validation passes.

---

## ⭐ What's New in v0.12.2 — 🖥️ Desktop app milestone: it just works

- **🖥️ The native desktop app now works out of the box on macOS** — `DvalinCode.app`
  opens a real dock window (WKWebView, no Electron) over the embedded engine.
  Two threading bugs that shipped in every earlier desktop build are fixed:
  the blocking webview loop no longer starves the embedded server (blank
  window), and the webview runs on the main thread as macOS requires (no
  window at all) — the server now lives in a child process of the same binary.
- **📦 The one-line installer installs the app** — on macOS,
  `curl … install.sh | bash` now also puts `DvalinCode.app` (with the
  DvalinCode icon) into `/Applications`, so the desktop window launches
  straight from Launchpad after a CLI install. Opt out with
  `DVALINCODE_NO_APP=1`; pin with `DVALINCODE_GUI_VERSION`.
- **✅ Desktop is no longer "experimental" on macOS** — the window and the
  embedded server are verified working; Windows and Linux desktop builds are
  cross-compiled and remain a preview.

<details>
<summary>v0.9.0 — 🛡️ Secure remediation · Skills · CodeQL hardening</summary>

- **🛡️ Secure remediation workflow** — run a built-in local scan or import SARIF
  from CodeQL, GitHub Code Scanning, Semgrep, and compatible scanners; findings
  become local remediation cases with source context, verification guidance, and
  isolated worktree repair tasks.
- **📚 Skills** — upload, download, inspect, and reuse local skill bundles.
  DvalinCode now ships built-in secure-code-scan and secure-code-remediation
  skills, plus agent tools for listing skills, reading instructions, scanning,
  listing remediation cases, and preparing remediation worktrees.
- **🔐 CodeQL path hardening** — user-controlled workspace, remediation, and
  skill paths now go through explicit root-containment checks, with regression
  tests covering traversal-safe resolution and skill import boundaries.
- **🎨 App icons** — dark and light theme application icons now ship with the web
  bundle and desktop build inputs.

</details>

<details>
<summary>v0.8.0 — 🔒 Governance: controllable · transparent · auditable</summary>

- **🔒 Org policy** — a `dvalin.policy.json` lets a *company*, not the developer, bound the agent: which modes, shell commands, file paths, tools, and models are allowed. Two layers (machine `~/.dvalincode/policy.json` + repo) resolve by **narrowing** — a repo policy can only ever make the machine policy stricter, never widen it. With no policy file, behavior is identical to before. Enforced at a single chokepoint; every denial is an inline `⛔ Blocked by policy` plus a `policy_violation` audit event. [Policy reference →](./POLICY-REFERENCE.md)
- **🔎 `dvalincode trust`** — prints this install's live security posture in one command — active policy + source hashes, audit status, runtime, dependencies — so a reviewer can verify what the agent may and may not do directly, instead of taking claims on trust. `--json` for tooling.
- **`dvalincode policy check`** — validates `dvalin.policy.json` against the schema, prints the resolved policy + canonical hash (after narrowing with the machine layer), and exits non-zero on failure — for CI and policy authoring. [Policy reference →](./POLICY-REFERENCE.md)
- **🧾 Policy-aware audit** — every run records the hash of the governing policy (and which files contributed) in `run_start`, so the tamper-evident log proves *which* rules were in force.
- **📐 Approvability plan** — the through-line was documented in `docs/APPROVABILITY-PLAN.md`: make DvalinCode trivially approvable by any company — controllable, transparent, auditable.

</details>

<details>
<summary>v0.7.0 — 🧪 Desktop app (beta)</summary>

- **🧠 Portable memory & full data export/import** — the upgraded local memory mechanism, plus every session, config, profile, and audit log, can now be bundled into a single file and restored on another machine. Migrate your whole setup in one step: `dvalincode export` / `dvalincode import`, or the **Export / Import** buttons in the GUI Settings panel.
- **📝 Download any AI interaction as Markdown** — every conversation can be saved as a clean Markdown transcript (user turns, assistant replies, tool calls + results, decisions — all inline). Use the download icon on any session in the sidebar, `dvalincode session md <id>`, or `GET /api/sessions/:id/markdown`.
- **🖥️ Native desktop app** — a real application window (not a browser tab) over the same engine: `DvalinCode.app` on macOS, plus Windows/Linux builds. Built with [webview-bun](https://github.com/tr1ckydev/webview-bun) using the OS-native webview (WKWebView / WebView2 / WebKitGTK) — no Electron, stays a small self-contained binary.
- **🧩 A third frontend, one core** — the desktop app, terminal UI, and web GUI all drive the same shared turn-runner. The current `dvalincode` binary is now positioned purely as the **CLI** (terminal + `serve`).
- **Status:** the desktop binaries are **experimental / unverified** — grab them from the latest **pre-release** and please report how the window behaves on your OS.

</details>

<details>
<summary>v0.6.0 — terminal agent · <code>serve</code> · shared turn-runner</summary>

- **🖥️ Terminal agent** — run `dvalincode` bare for an interactive terminal coding agent, Claude-Code-style: streaming responses, inline `[y/N]` write approvals with red/green diffs, `/mode` · `/clear` · `/git` · `/plan` · `/compact` · `/undo` · `/help`, Ctrl-C to interrupt, and a guided first-run provider setup. Defaults to read-only **Chat**, switchable live.
- **🌐 `dvalincode serve`** — the web GUI now lives behind a command, so the *same* binary deploys headless on a server: `dvalincode serve --host 0.0.0.0 --no-open`.
- **🧩 One engine, two frontends** — the terminal UI and web GUI both drive a shared, transport-agnostic turn-runner (`src/agent/session.ts`), keeping them at feature parity.

</details>

<details>
<summary>v0.5.0 — security-grade audit trail · Run Report · theme switcher</summary>

- **🛡️ Security-grade audit trail** — every Cowork/Code run writes a tamper-evident, hash-chained JSONL log to `~/.dvalincode/audit/` (`run_start`, every `tool_call` / `file_*` / `shell_exec` / `approval`, `run_end`). The hash chain makes any after-the-fact edit detectable. No local coding agent ships verifiable behavior logs. [Format + threat model →](./AUDIT-TRAIL.md)
- **📋 Run Report + `dvalincode report` CLI** — a Markdown summary of each run (files read/changed, commands, decisions, test result), rendered as a collapsible card in the GUI and from the CLI:
  ```sh
  dvalincode report --last           # render the most recent run
  dvalincode report <run-id> --format json
  dvalincode report verify <run-id>  # ✓ chain intact / ✗ broken at seq N
  ```
- **🎨 Theme switcher** — choose **dark / light / system** in Settings. `system` follows your OS live; the choice persists across sessions.

</details>

<details>
<summary>v0.4.0 — <code>/compact</code> · <code>dvalin.json</code> team playbook · self-contained binaries</summary>

- **`/compact`** — LLM-based context compaction: replaces conversation history with a structured five-section summary (Goal / Completed / Decisions / Current State / Pending). A divider in the chat thread shows the token reduction (e.g. `8,412 → 1,203 tokens −85%`).
- **`dvalin.json` team playbook** — commit a shared set of automation prompts to your repo. The sidebar loads them automatically and lets teammates run the same one-click routines without any manual setup. Export button converts your personal routines to `dvalin.json` in one click.
- **Self-contained binaries** — single ~25 MB executable per platform; no Node, no Python, no Docker. Auto-opens your browser on launch. Built with `bun --compile` so the web UI is bundled alongside the server binary.

</details>

<details>
<summary>v0.3.0 — Mode-aware sidebar · one-line installer · multi-profile LLM config</summary>

- **Mode-aware sidebar** — Chat shows quick-prompt **Templates**, Cowork shows a **Projects** folder tree, Code shows custom **Routines** (one-click commands like "Run tests" / "Git status" / "Type check"). Add your own routines from the sidebar — they persist in `localStorage`.
- **One-line installer** — `curl … | bash` auto-detects your OS + arch, drops the binary into `~/.dvalincode/`, and patches your `PATH`. No package manager dependencies.
- **Multi-profile LLM config** — save named (provider, model, API key) sets and switch in one click from the sidebar; live per-session cost counter in the topbar so you can compare providers on the fly.

</details>
