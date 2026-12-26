# Audit Trail

Every verification run emits a **tamper-evident, hash-chained JSONL log**: what
Dvalin started, what it observed, and what a policy refused. It is the record of
the *procedure*, alongside the fix record that is the claim about the *result*.

A fix record defends itself (its hash is over a canonical serialization and its
verdict must re-derive from its own evidence). This log defends the sequence —
that the runs happened in the order and shape it says, and that none was quietly
removed from the middle.

## Where logs live

One file per run:

```
~/.dvalincode/audit/run-<timestamp>-<id>.jsonl
```

Override the directory with the `DVALINCODE_AUDIT_DIR` environment variable
(used by the test suite to avoid touching your home directory).

## Event model

Each line is one JSON record: an event plus chain metadata
(`seq`, `ts`, `prevHash`).

| Event | Captures |
|-------|----------|
| `run_start` | run id, cwd, git HEAD, the resolved policy's hash |
| `shell_exec` | executable, exit code, sandbox (`seatbelt` / `bwrap` / `none`) |
| `tool_call` | what was run and whether it succeeded, with a minimized structural summary |
| `policy_violation` | the rule that blocked, and the target it blocked |
| `run_end` | status and counts |

A reader of older logs will also meet `provider_request`, `web_request`,
`file_read`, `file_write`, `file_delete` and `approval`. Nothing emits them since
0.30.0 — they belonged to the built-in agent — but the renderer still understands
them, because a log written in 2026 has to stay readable.

`run_end.status` is `done` only when the turn finished its task. A turn that
paused at a safety limit records why: `max_iterations`, `max_tool_calls`, or
`stalled` (still no progress after a corrective checkpoint). The other two
values are `interrupted` and `error`. Logs written before this distinction
existed record those pauses as `done`. An `interrupted` or `error` run counts
the iterations and tokens it used before it stopped; older logs record an
`error` run as 0 iterations with no token counts.

**Data policy:** task text, file contents, replacement text, memory contents, shell
arguments, prompts, provider headers, and provider bodies are never stored. Sensitive
inputs are represented by SHA-256 plus byte length. File paths and executable names
remain visible because they are required for an actionable run report.

## The hash chain

The chain anchors to the run id: `prevHash` of the genesis record is
`sha256(runId)`. Each record's hash is `sha256(canonicalJSON(record))`, where
`canonicalJSON` sorts object keys recursively so the digest is deterministic
across machines. The next record carries that hash as its `prevHash`.

Editing, inserting, deleting, or reordering any line breaks the chain at the
first record whose `prevHash` no longer matches — `report verify` reports the
exact `seq`.

## CLI

There is no longer a command that renders or verifies the chain: `report` went
with the agent in 0.30.0. The chain is verified in process — `verifyRecords`
re-derives it and names the first `seq` whose `prevHash` no longer matches — and
the log is JSONL, so `jq` reads it without any tool of ours.

What a reader usually wants instead is the fix record, which *does* have a
command and needs neither the workspace nor the network:

```sh
dvalin verify-fix <record.json>
```

## Threat model

**What the audit trail defends:**

- **Post-hoc forensics** — a reliable record of every process Dvalin started,
  its exit code, the sandbox it ran under, and every policy refusal.
- **Behavior trace / accountability** — answers "what did the agent actually do
  this run?" with structure, not scrollback.
- **Accidental or in-band tampering detection** — any edit to the log that does
  not recompute the entire downstream chain is detected.

**What it does _not_ defend:**

- **A local root attacker.** The hash chain is tamper-**evident**, not
  tamper-**proof**. Anyone who can rewrite the file can recompute every hash from
  the genesis link and forge a consistent chain. The value is
  forensic/accountability, not cryptographic custody. We do not oversell this.
- **Content recovery.** Logs store hashes and line counts, not file contents — by
  design. Reconstructing exact past content from the log is not possible.

To raise the bar against a local attacker you would ship the chain head to an
append-only external sink (out of scope for v0.5).

## Mapping to agentic-AI risk (OWASP LLM Top 10)

The audit trail is the evidence layer that the enforced **Policy Engine** (P0-2)
builds on. Together they address:

- **Over-permissioned actions** — `policy_violation` events record every blocked
  operation; the policy layer enforces, the audit layer proves.
- **Prompt-injection-driven unauthorized writes** — every `file_write` /
  `file_delete` is logged with hashes, so an injection-driven change is visible
  after the fact even if it slipped through.
- **Sensitive-file exfiltration to the LLM** — `file_read` events make it
  auditable which files were fed to the model.
