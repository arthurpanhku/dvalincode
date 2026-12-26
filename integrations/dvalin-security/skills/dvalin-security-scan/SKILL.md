---
name: dvalin-security-scan
description: Independently scan and verify code after security-sensitive edits, dependency changes, or an explicit security review request. Use Dvalin after modifying input handling, authentication, authorization, secrets, queries, commands, templates, dependencies, or deployment configuration. No model or API key is needed for scanning or verification.
---

# Dvalin security gate

Use the `dvalin` MCP server when it is available. The server is bounded
to the current workspace and exposes deterministic scanning and verification
without trusting the model that wrote the code.

In Codex, the user can connect it once with `npx -y dvalincode mcp-install
codex`. Do not assume a plugin-local process is scoped to the active repository:
Codex intentionally starts portable plugin servers from the installed plugin
directory. If the MCP server is absent, use the local CLI fallback below.

## After security-sensitive changes

1. Call `dvalin_scan` with `diff: "uncommitted"` and at least the `builtin`
   scanner. This preview is read-only and persists no Dvalin state. Run a
   workspace scan when the user asks for a full audit.
2. Read `coverage.status` before interpreting the findings. A zero-finding
   result with partial or unknown coverage is not a clean bill of health.
3. If a finding will be repaired, call `dvalin_begin_verification` with the same
   scan arguments. This is the explicit state-changing step and returns a
   workflow ID. Do not create a workflow merely to report scan results.
4. Call `dvalin_get_finding` with that workflow ID and the finding fingerprint,
   then inspect the surrounding source and data flow.
5. Make the smallest behavior-preserving change. For a code finding, add a
   regression test that attacks the vulnerable entry point: it must fail on the
   unfixed code and pass on yours. Dvalin runs it on both, and without it the
   verdict is `not-determined`.
6. Call `dvalin_verify_findings` with the workflow ID. This re-scans
   and runs the repository's configured checks before issuing a Verified Fix
   Record.
7. Read the `verdict` field. It is one of three values, and only one of them
   lets you call the repair done:
   - `verified` — report success. Include coverage, remaining findings, check
     outcomes, and the fix-record hash.
   - `failed` — something concrete did not hold up. Fix what the reasons name
     and verify again. Do not report the repair as complete.
   - `not-determined` — nothing was established either way, usually because a
     code fix came with no test that fails without it, no check could run, or
     the scan did not cover the question. Tell the user
     which evidence is missing. Never present this as a clean result, and
     never restate it as "no problems found".

Never change a verification command, a test, a scanner configuration or an
ignore file in order to move a verdict. The verdict is reached from what Dvalin
observed, and editing what it observes is the one thing that makes it worthless.

Use `dvalin_verify_fix` when the user provides an existing fix record. It
recomputes the record hash and verdict offline; it does not read the workspace
or use the network. It answers two questions: `ok` says whether the record
re-derived, and `verdict` says what its evidence shows about the repair — a
record can re-derive perfectly and still carry a `failed` verdict.

If MCP is unavailable, use the local fallback:

```sh
npx -y dvalincode security scan . --scanners builtin --json --no-workflow
```

Never describe a scan as proof that the code is vulnerability-free. Never
suppress a finding merely to pass the gate, and never install an optional
scanner unless the user explicitly authorizes its fixed install command.
