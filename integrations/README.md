# Integrations

Ways to reach Dvalin from something other than its own CLI.

Dvalin judges fixes; it does not write them. Every path here exists so the
thing that *does* write them — your agent, your scanner, your CI — can hand the
work over and get a verdict back. **Integrations are welcome:** if the tool you
want to connect is not here, open an issue. This is the part of the project most
improved by someone else's use case.

| Path | What it is |
|---|---|
| [`dvalin-security/`](dvalin-security/) | A portable Codex/Claude plugin payload: shared skill plus the local Dvalin MCP server. |
| [`codex-security/`](codex-security/) | Optional SARIF interoperability between two independently runnable, potentially competing security workflows. |
| [`claude-code/`](claude-code/) | A Claude Code skill that runs a Dvalin scan and reads the result. |
| [`agents/`](agents/) | Portable security-gate instructions for coding agents. |
| [`mcp/`](mcp/) | Editors and MCP: `dvalincode mcp-install codex\|cursor\|vscode\|claude-code\|gemini\|opencode`, `dvalincode agents` to find and connect them all, CC Switch, and why the formats differ. |
| [`../action.yml`](../action.yml) | The GitHub Action — a verdict on the pull request diff, and it can re-execute the verification itself. |
| [`../.pre-commit-hooks.yaml`](../.pre-commit-hooks.yaml) | A hook for the `pre-commit` framework. |
| `dvalin mcp-serve` | The MCP server, for any agent that speaks MCP. See the [CLI guide](../docs/cli.md). |
| `dvalin init --ci github\|gitlab` | Writes a CI gate for either provider. |
| SARIF 2.1 | `dvalin import <report>` reads any scanner's SARIF; `dvalin scan --sarif` writes it for GitHub code scanning. |
| [FVP-1](../docs/spec/FIX-VERIFICATION.md) | The record format, with a [JSON Schema](../docs/spec/fix-record.schema.json). Re-derivable offline by a reader that has never run Dvalin. |

## Scanner engines

Findings can come from the built-in rules or from engines you already run:
Semgrep, CodeQL, Trivy, OSV-Scanner, Snyk Code and Snyk OSS. Dvalin runs them,
reads their results, and re-runs them itself when it verifies — it never takes
a scanner's word for the second scan, because that is the scan the verdict
rests on.

## "Skills" here means Claude Code's `SKILL.md`

Dvalin had an instruction-bundle format of its own until 0.30.0; it went with
the built-in agent. What lives in `claude-code/skills/` is Anthropic's
`SKILL.md` directory format, loaded by Claude Code.
