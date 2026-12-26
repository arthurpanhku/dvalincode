# Changelog

All notable changes to the Dvalin Security Scan extension.

The version tracks the `dvalincode` CLI it is built against, so a given
extension version and CLI version always mean the same scanner.

## 0.29.2

No extension-facing changes. The version tracks the `dvalincode` CLI, so it pairs
with CLI 0.29.2, which fixes a provider-egress bypass for IPv4-mapped IPv6 addresses.

## 0.29.1

No extension-facing changes. The version tracks the `dvalincode` CLI, so it pairs
with CLI 0.29.1, which fixes a signing key exposure in the GitHub Action.

## 0.29.0

Checking a fix record now gives one of three answers instead of two: `VERIFIED`,
`FAILED` or `NOT DETERMINED`. The third means the record is intact but
establishes nothing about the repair, and it has its own message instead of
being reported as a failed fix. This needs CLI 0.29.0; with an older CLI the
extension still shows two answers.

The version tracks the `dvalincode` CLI this extension is built against, so it
pairs with CLI 0.29.0. In that release a code finding is `VERIFIED` only when a
test fails on the unfixed code and passes with the fix, so some fixes that used
to be `VERIFIED` are now `NOT DETERMINED`. Records issued under that rule are
`dvalin-fix-record/v5`, which older CLIs cannot read. It also adds
`dvalin verify-pr`.

## 0.28.0

No extension-facing changes: the only movement under `editors/vscode` since
0.27.0 was a build-time dependency bump (`@types/node`, `@vscode/vsce`, `ovsx`,
`vitest`), with `@types/vscode` held at `^1.85.0` to match `engines.vscode` --
the extension still supports VS Code 1.85 and later. CI now packages the
extension on every pull request, so a manifest that cannot be packaged is
caught before a release rather than during one.

The version tracks the `dvalincode` CLI this extension is built against, so it
pairs with CLI 0.28.0. That release adds the fix referee: `dvalin referee`
takes a fix that arrived with no Verified Fix Record -- a Dependabot, Copilot
Autofix or Snyk pull request -- reads what the change claims in its own voice,
re-derives it, and answers CONFIRMED, NOT CONFIRMED or NOT DETERMINED. It also
adds `dvalin review` and the IDP-1 draft, a first prototype for whether a
change matches what a person expected, and makes the GitHub Action gate at
`high` by default.

## 0.27.0

No extension-facing changes: nothing under `editors/vscode` moved since 0.26.0.
The version tracks the `dvalincode` CLI this extension is built against, so it
pairs with CLI 0.27.0. That release ships DvalinCode as two products: the CLI,
whose installer no longer installs the desktop app (pass `--gui` for that) and
whose archives no longer carry the `start.sh` and `start.bat` launchers, and the
desktop app for macOS and Windows, which now installs on Windows with a
per-user setup executable.

## 0.26.0

No extension-facing changes: nothing under `editors/vscode` moved since 0.25.0.
The version tracks the `dvalincode` CLI this extension is built against, so it
pairs with CLI 0.26.0. That release makes web search free by default through
Exa, falling back to a Tavily, Brave Search or Exa API key when the free
search fails.

## 0.25.0

No extension-facing changes: nothing under `editors/vscode` moved since 0.24.0.
The version tracks the `dvalincode` CLI this extension is built against, so it
pairs with CLI 0.25.0. That release adds opt-in web search through Exa, which
needs no key, makes `/git` and `/plan` run as model turns, and fixes the
Windows folder picker that could hang `dvalincode serve`.

## 0.24.0

No extension-facing changes: nothing under `editors/vscode` moved since 0.23.0.
The version tracks the `dvalincode` CLI this extension is built against, so it
pairs with CLI 0.24.0. That release gives the agent web search and page
reading, regular-expression code search, batch and multi-file edits, a task
checklist, read-only git history, and redaction of credentials in tool output
before it reaches the model.

## 0.23.0

No extension-facing changes: nothing under `editors/vscode` moved since 0.22.0.
The version tracks the `dvalincode` CLI this extension is built against, so it
pairs with CLI 0.23.0. That release adds `dvalin agents`, which finds the coding
agents on a machine and connects Dvalin to them, `mcp-install` targets for
Codex, Gemini CLI and OpenCode, and import of sealed Codex Security scans.

## 0.22.0

The `dvalin.scanners` setting now documents the engines CLI 0.22.0 adds. These
are `snyk-code` and `snyk-oss`, which need `snyk auth`, and `snyk-code` uploads
code. The third is `codeql`. Like `semgrep`, `trivy` and `osv-scanner`, they are
used only when already on `PATH`. Nothing else under `editors/vscode` moved
since 0.21.0. The version tracks the `dvalincode` CLI this extension is built
against, so it pairs with CLI 0.22.0.

## 0.21.0

No extension-facing changes: nothing under `editors/vscode` moved since 0.20.1.
The version tracks the `dvalincode` CLI this extension is built against, so it
pairs with CLI 0.21.0, which judges each segment of a compound shell command
against org policy instead of matching the line as a whole, and refuses a set of
irreversible commands whatever the policy says. An organisation whose
`commands.allow` relied on pipelines or redirection will see those refused; see
the CLI's policy reference for the migration.

## 0.20.1

No extension-facing changes: nothing under `editors/vscode` moved since 0.20.0.
The version tracks the `dvalincode` CLI this extension is built against, so it
pairs with CLI 0.20.1, whose stdio MCP client refuses requests once it is
closed instead of letting a call reach a server that is still shutting down on
Windows.

## 0.20.0

No extension-facing changes: nothing under `editors/vscode` moved since 0.19.0.
The version tracks the `dvalincode` CLI this extension is built against, so it
pairs with CLI 0.20.0, which negotiates MCP protocol `2025-11-25` and reports
its real version as client metadata, and which rejects a fix record whose tool
block, check evidence, introduced findings, or verdict reasons are malformed
rather than reading past them.

## 0.19.0

### Added

- Complete, partial, or unknown coverage is visible in notifications, the
  status bar, Problems related information, and the Dvalin Verification output
  channel together with gate and workflow evidence.
- `Dvalin: Verify Fix Record offline` re-derives a selected VFR without reading
  the workspace or using the network.
- When the CLI is not installed, a one-click setup can use the published npm
  package without silently downloading code on editor startup.

### Fixed

- Changed-scope scans now pass bare `--diff`, the CLI's documented form for
  uncommitted work. The previous literal `--diff uncommitted` was interpreted
  as a nonexistent git revision and made the default on-save scan fail.
- A zero-finding partial or legacy scan is described as clean only within its
  covered scope, never as complete assurance.

## 0.18.0

First published release. Versions before this one were built but never reached
a marketplace, so everything below is new to anyone installing it.

### Added

- Security findings from the Dvalin scanner in the Problems panel, on the lines
  that caused them. Scanning needs no API key, no model, and no account.
- `dvalin.scanScope`, defaulting to `changed`: a scan reads only the lines you
  have not committed yet, including new files. This is what makes
  `dvalin.scanOnSave` usable — a save reports what you just wrote instead of
  everything the repository already carried. Set it to `workspace` to read
  everything, or when the folder is not a git repository.
- A `Dvalin: Scan workspace` command, and a quick fix that runs the governed
  `--fix --verify` flow in a terminal where you can watch and interrupt it.
- Severity banded exactly as the CLI bands it, so the editor and a CI gate never
  disagree about what "high" means.

### Notes

Findings are substantially quieter than earlier internal builds. The scanner no
longer reports vendored third-party code, credentials in test fixtures, DOM
teardown in a test harness, or risks that appear only inside comments, and it no
longer reads a string that merely starts with a SQL verb as SQL injection. It
also gained detection for a value interpolated into a MongoDB `$where`, which
executes JavaScript on the database server.
