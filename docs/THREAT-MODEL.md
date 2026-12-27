# DvalinCode Threat Model (v0)

This is the umbrella threat model: the full attack surface of an agentic coding
runtime, the trust boundaries it crosses, and — for each surface — the control
that defends it today and the **residual risk** that remains. Per-area deep-dives
live in their own docs and are linked inline; this document is the map that ties
them together and states honestly what is and isn't covered.

Guiding stance: **the change under review is untrusted, and so is everything it
says about itself.** A verdict's authority does not come from a claim, a model,
or the project's configuration at the head revision; it comes from evidence the
verifier produced by running things itself. Everything below follows from that
one idea.

## Adversary model

| Adversary | Capability we assume | Wants to |
|---|---|---|
| **The change under review** | Is the code Dvalin runs as the project's checks, and authors the claim Dvalin reads | Make a verdict say VERIFIED without the repair being real; reach anything the verifier holds |
| **Malicious repository** | Controls the project's own policy, checks, and scanner configuration | Have the verifier judge the change by rules the change chose |
| **Compromised dependency / release channel** | Can alter a dependency or a published binary | Execute attacker code inside the runtime |
| **Network position** | Can observe or redirect outbound traffic | Exfiltrate code or secrets from a scanner or check that reaches the network |
| **Curious or malicious local user** | Same OS user as the install | Read secrets; quietly alter or delete the audit trail |
| **An MCP client Dvalin serves** | Speaks MCP to `dvalin mcp-serve` over stdio | Have the referee scan or report outside the workspaces it was launched with |

**Trust anchors (what a reviewer relies on):** the resolved org policy and its
hash; the OS sandbox primitives; the hash-chained audit log; the release
supply-chain controls; and, for an attributable record, the signing identity.
**Explicitly *not* trusted:** the change under review, the claim it makes about
itself, the project's own configuration at the head revision, and — for hard
custody — a hostile local root (the audit trail is tamper-*evident*, not
tamper-*proof*). No model is trusted because no verdict consults one.

## Trust boundaries

```
                    ┌─────────────────────── trusted: policy + OS sandbox + audit chain
   untrusted        │
   the change   ───▶│  its claim ──▶ [ re-derived from evidence, never believed ]
   its own code ───▶│  its checks ─▶ [ runGovernedProcess: command policy; OS sandbox per §7 ]
   its config   ───▶│  the rules ──▶ [ taken from the base revision, not the head ]
   MCP requests ───▶│  a scan ─────▶ [ resolveAllowedWorkspace: launch allowlist ]
```

The whole design goal is that **no arrow from the untrusted side reaches an
effect without crossing a labeled control box.**

## Attack surfaces



### 1. The change under review runs as the project's checks

- **What.** FV-3 requires the verifier to start the project's checks itself and
  read their exit codes. Those checks are the reviewed change's own code. It can
  therefore run arbitrary code inside the verification, and read anything the
  verifying process holds.
- **Defended by.** The verifier holds nothing worth taking: no model credential,
  no agent state, and — since 0.29.1 — no signing key. A fresh record is signed
  in a later step, after the checks have finished, and only if its hash is the
  one the verification reported (FVP-1 §FV-31). Checks run under the command
  policy. On macOS they also always run in a sandbox that can use only
  this machine's own ports and their own Unix sockets. On Linux they do **only under `network: off`** (§7).
- **Residual risk.** By default, checks on Linux are not sandboxed: they have the
  network and file access of the user running Dvalin, and most CI runs on Linux.
  On macOS they can reach only this machine's own ports and their own Unix
  sockets (§7) and can write only to the workspace and temporary directories, but up to v0.31.0 they could write any file that user can.
  Set `network: off` with Bubblewrap installed, or use a disposable runner that
  holds no secrets. Steps of one job share a machine. To sign for code you do
  not trust at all, verify in one job and sign in another. This was a
  real exposure, not a hypothetical: the Action in v0.22.0 to v0.29.0 left the
  signing key readable by the checks. See
  [GHSA-rhww-6fg4-jpvq](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-rhww-6fg4-jpvq).

### 2. The change chooses the rules it is judged by

- **What.** A change adds a policy, a check, a scanner configuration or a
  suppression that makes its own finding stop being reported.
- **Defended by.** FV-4: the checks, gate and scanners come from the **base**
  revision, never the head, and so does the org policy they run under
  ([details](POLICY-REFERENCE.md#a-pull-request-is-judged-under-the-base-s-repo-policy)).
  Local `verify` and `remediate` have no base branch to trust, so they keep the
  org policy the work started with.
  Suppressions the change adds are reverted before each
  scan and are themselves an open problem until removed. A code finding needs a
  reproduction that fails without the fix and passes with it, run by the verifier
  on both revisions, so silencing a pattern is not enough. That reproduction is the
  author's own. `--poc` adds an attack the author did not supply, which can only
  count against the change.
- **Residual risk.** A base revision that was already configured to see nothing
  is judged by its own blindness; coverage is recorded, and a below-complete
  scan is surfaced rather than hidden (FV-20 through FV-24).

### 3. An MCP client reaches past its workspace

- **What.** Dvalin is an MCP **server**. A client asks it to scan, read evidence
  or re-derive a record outside the workspaces it was launched with.
- **Defended by.** Every workspace argument is resolved against the launch
  allowlist (`--workspace`, defaulting to the launch directory) with symlinks
  resolved, before anything is read. The tools that change state are limited to
  issuing and verifying records; running a coding task was removed in 0.30.0.
- **Residual risk.** A client that can start the server chooses its allowlist. A
  stdio server is a child of whoever launched it and inherits that trust.

### 4. Data exfiltration through a subprocess

- **What.** A check, a scanner or a git operation sends source or secrets to an
  attacker endpoint.
- **Defended by.** The `network` policy (`off` / `on`) enforced at the one
  boundary that remains: the processes Dvalin starts. Under `off` they run in the
  OS network sandbox, fail-closed — Dvalin refuses to spawn rather than run
  unrestricted where no sandbox can enforce it. Provider HTTP and the built-in
  web tools, the other two boundaries this section used to list, went with the
  agent.
- **Residual risk.** The default is `on`, which on Linux and Windows restricts
  nothing; on macOS the project's checks stay offline anyway, but scanners do
  not (§7). Documented exemptions (local git in remediation), and any
  library that opens a socket outside the sandboxed paths. **Windows has no
  enforcement mechanism** — see §7.

### 5. Audit-log tampering or deletion ([AUDIT-TRAIL.md](AUDIT-TRAIL.md))

- **What.** An attacker edits, reorders, inserts or deletes audit records to hide
  what a verification actually observed.
- **Defended by.** Append-only, hash-chained JSONL: each record carries the prior
  record's hash, and `verifyRecords` re-derives the chain to pinpoint any edit,
  insert, delete or reorder. A fix record is separately self-defending: its
  `recordHash` is computed over a canonical serialization (FV-12b) and its verdict
  must re-derive from its own evidence (FV-13), so a record whose verdict was
  edited and whose hash was then recomputed still fails re-derivation.
- **Residual risk.** Tamper-**evident**, not tamper-**proof**. A local root can
  delete an entire run file or truncate the newest tail; the chain proves that
  what remains is intact and (via session-journal anchors) makes some deletions
  detectable, but it does not *prevent* destruction. Hard custody is a non-goal
  here; what a reader can do instead is re-execute the verification somewhere the
  issuer does not control (FVP-1 §5a).

### 6. Supply-chain compromise ([OPENSSF-SCORECARD.md](security/OPENSSF-SCORECARD.md))

- **What.** A poisoned dependency or a tampered release binary executes attacker
  code inside the runtime.
- **Defended by.** SHA-pinned GitHub Actions, least-privilege workflow
  permissions, Dependabot, CodeQL, CODEOWNERS review routing, release checksums
  and build provenance attestations. The CLI and Web workflow generates separate
  runtime dependency SBOMs and can sign the Windows executable before packaging.
  The desktop release builds each platform's artifacts in its own job and
  concatenates their checksum files into one `SHA256SUMS-gui.txt`, which is
  verified in the workflow before it is attested and published — including the
  Windows setup executable, so the installer is covered by the same checksum
  and provenance as the binary inside it.
- **Residual risk.** Authenticode and macOS Developer ID signatures depend on
  release credentials. The SBOMs inventory npm runtime dependency graphs from
  the lockfiles. The compiled runtime is covered by artifact checksums.
  **The Windows installer is not yet Authenticode signed**: a user has to click
  past SmartScreen, which is exactly the habit a tampered copy relies on, and
  the checksum is the only verification available until a certificate is in
  place. When the Edge WebView2 Runtime is absent, the installer downloads
  Microsoft's bootstrapper over TLS from `go.microsoft.com` at install time and
  runs it; that fetch is trusted on TLS and Microsoft's own signature alone,
  and it is skipped entirely on the machines that already have the runtime.

### 7. Sandbox escape

- **What.** A shell subprocess breaks out of its isolation to reach the network or
  the filesystem outside its allowed scope.
- **Defended by.** macOS Seatbelt (`sandbox-exec`, `deny network*`) and Linux
  Bubblewrap (`--unshare-net`). Whether a process is sandboxed depends on the
  platform and the `network` policy:

  | | `network: on` (default) | `network: off` |
  |---|---|---|
  | macOS, project checks | Seatbelt, local ports and own sockets only, limited writes | Seatbelt, no network, limited writes |
  | macOS, external scanners | not sandboxed | Seatbelt, no network |
  | Linux, both | **not sandboxed** | Bubblewrap, no network; refused if it is not installed |
  | Windows, both | **not sandboxed** | refused |

  Under `off` this is **fail-closed**: if the restriction can't be enforced, the
  launch is blocked, not run advisory. Bubblewrap also makes everything outside
  the workspace read-only and gives the process an empty `/tmp`. Seatbelt lets a
  project check write only to the workspace, the temporary directories and `/dev`
  (up to v0.31.0 it did not limit writes at all). While a change's tests are
  reproduced, that includes the dependency directories Dvalin links in, if they
  are inside the repository. Go and uv get a cache that is deleted after each
  check. Scanners on macOS are only kept offline: they are programs you
  installed, and they keep databases in the home directory.
- **Local ports.** Under `network: on`, macOS checks can use this machine's own
  ports, because many tests start a server. (Up to v0.31.3 they could not, and real
  fixes were judged `FAILED` for it.) That includes services already running there: an
  open database, or a local proxy that would pass traffic on to the internet. A
  server listening on every address may be reachable from the local network, as when
  the tests run without Dvalin. `network: off` refuses local ports.
- **Unix sockets.** Under `network: on`, macOS checks can use Unix sockets that lie
  directly in a temporary directory made for that check and deleted after it. Another
  program's socket could hand over its keys (ssh-agent) or the machine (Docker), so the
  check can neither connect to one elsewhere nor move, link or swap one into that
  directory. A directory that holds a socket can still be moved in, which is why
  sockets in subdirectories are refused. `network: off` refuses all Unix sockets.
- **Not limited.** Neither sandbox limits which files can be read. The workspace
  includes its `.git` directory, so a check can change hooks and git settings
  there. Seatbelt starts from "allow", so it does not stop a check from asking
  another program on the machine to act for it.
- **Residual risk.** Under the default policy there is no isolation to escape on
  Linux or Windows. **Windows has no v1 mechanism** — restricted policies
  fail-closed (block the launch) rather than sandbox it.

### 8. Path traversal out of trusted roots

- **What.** A path from a claim, an MCP request or a scanner result that points
  outside the workspace or the remediation worktree (e.g. `../../.ssh/id_rsa`).
- **Defended by.** Explicit root containment (`assertInsidePath` + `realpath`) on
  every externally supplied path. The MCP server resolves each workspace argument
  against its launch allowlist before reading anything, and a re-execution takes
  only target identifiers and the executor from a claimed record — never a path
  it has not resolved itself (FV-28).
- **Residual risk.** Coverage is per-entrypoint: a new surface that accepts a
  path must route through the same containment.

### 9. Secret leakage into logs or prompts

- **What.** Prompts, file contents, shell arguments, API keys, or MCP auth headers
  end up in the audit trail or an exported artifact.
- **Defended by.** Audit **data minimization**: records carry hashes, sizes and
  structure — never raw content or credentials. FV-15 forbids a fix record from
  carrying credentials, tokens or the contents of scanned files: it names
  locations and rules. The end of a failed check's output is printed to the
  terminal and the Actions log with known credentials replaced, and is never
  written to a record, the JSON report or a pull request comment.
- **Residual risk.** Minimization is by construction, not scanning; a new
  free-text field added without it would be a regression. Credential replacement
  in check output is pattern-based, so it is defence in depth rather than a
  completeness guarantee — which is why that output never enters an artifact.


## Coverage summary

| # | Surface | Primary control | Status |
|---|---|---|---|
| 1 | The change runs as the checks | verifier holds no key; signing is a later step | **enforced** (one job is still one machine) |
| 2 | The change picks its own rules | rules taken from the base revision; reproduction required; the base revision's own tests run on the change's code | **enforced** |
| 3 | MCP client past its workspace | launch allowlist + realpath | **enforced** |
| 4 | Egress / exfiltration | network policy at the subprocess boundary, fail-closed | **enforced** under `network: off` (documented exemptions); open by default, except macOS checks |
| 5 | Audit tampering | hash chain + verify + bundle hash | **tamper-evident** (not tamper-proof) |
| 6 | Supply chain | pinned CI, Dependabot, CodeQL, SHA256SUMS | **partial** (unsigned binaries, no SBOM) |
| 7 | Sandbox escape | Seatbelt / Bubblewrap, fail-closed | macOS: checks always, scanners under `network: off`; Linux: **only under `network: off`**; Windows: **unavailable** |
| 8 | Path traversal | root containment + ignore file | **enforced** |
| 9 | Secret leakage | audit minimization + secret scan | **enforced** (best-effort redaction) |

## What this model deliberately does not claim

- Tamper-**proof** audit custody against a hostile local root (see §5).
- Isolation between the checks and a signing key held in the same job (see §1).
  Verify in one job and sign in another where the change is wholly untrusted.
- A verdict about code quality, correctness, or defects outside the recorded
  coverage — FVP-1 §0 is inherited in full.
- Isolation of the checks on Linux under the default policy, or of what they can
  read on any platform (see §7).
- Windows subprocess network isolation (see §7).
- Signed binaries (see §6); build provenance *is* attested through Sigstore.

These are honest gaps, each mapped to a roadmap item — not silent omissions. The
point of publishing them is the same as the point of the whole project: a
reviewer should be able to see exactly where the boundary is, and verify it.
