# Asset Provenance

This directory contains DvalinCode-owned visual assets used in the README,
website, and release materials.

The captures of the web GUI and the desktop app were removed in 0.30.0 along
with the products they showed. What is left is the logo, the application icon,
and one rendering of real `verify-pr` output.

| Path | Provenance | Notes |
|---|---|---|
| `logo.png` | Created for DvalinCode | Project logo used in README and release branding. |
| `docs/public/logo-light.png`, `docs/public/logo-dark.png` | Derived from `logo.png` | Theme-aware website variants, generated programmatically (per-pixel: white background → transparent; dark variant additionally inverts the neutral wordmark and lifts brand colors for dark UI). No third-party artwork. |
| `app-icon-dark.svg`, `app-icon-light.svg` | Created for DvalinCode | Application icon, used only for the Windows `.exe` icon and metadata. Moved here from `web/public/` in 0.30.0 when that directory was removed; the artwork is unchanged. No third-party artwork. |
| `dvalin-verdicts.png` | Rendered from real `dvalin verify-pr` output, 2026-12-26 | **Not a raw screen capture.** Produced end to end by `scripts/capture-joblib-verdicts.mjs` from DvalinCode source (after v0.28.0) on macOS, against joblib (BSD-3-Clause) commits `b90f10e` (#1321) and `54f4d21` (#1327), each cherry-picked onto its own parent. The script selects the lines that decide each verdict and drops the rest; the lines kept are verbatim, apart from indentation, wrapping and color. Added to upstream: a policy, a `Dvalin-Declares: rule:dvalin/eval@joblib/parallel.py` trailer, and the attack test in the third case. `test_dispatch_multiprocessing` (3 cases) is deselected because it needs local sockets. That the attack works before and after #1321 and fails after #1327 was checked with pytest alone, without Dvalin. No joblib brand assets or private data. |
| `docs/screenshots/10-claude-code-session.png` | Rendered from a real terminal capture, 2026-09-04 | **Not a raw screen capture.** The session was recorded with `script(1)` on Linux — Claude Code CLI 2.1.260 driving dvalincode 0.18.0 from source, with only `mcp__dvalin__dvalin_scan` allow-listed — and the recorded text was typeset to PNG in a headless browser because the capture host has no graphical terminal. ANSI codes were stripped; the command line and every line of output are otherwise verbatim, and the footer on the image says so. The lower pane restates the same command's `--output-format stream-json` fields (`mcp_servers`, `tool_use`, turn count), so the MCP call itself is visible rather than inferred from the model's prose. |
| `docs/screenshots/11-codex-session.png` | Rendered from a real Codex CLI JSONL session on an Apple-silicon Mac mini, 2026-09-18 | **Not a raw screen capture.** Codex CLI 0.153.2 drove dvalincode 0.19.0 from source in an ephemeral read-only sandbox and called `dvalin_scan` exactly once with the built-in scanner. The self-authored disposable workspace contained one deliberate `eval`; the completed MCP event returned **1 `dvalin/eval` finding at `src/checkout.js:2`, 88/100 · B**, complete built-in coverage, and a blocked `high` gate. The command and Codex's final answer are typeset from the session, while the lower pane selects fields from the same JSONL tool event so the call is visible rather than inferred from prose; line wrapping and the generic shell prompt are presentation only. A `/private/tmp` source mapping keeps the image free of the user's home path. No result was synthesized, and no credentials or private source are shown. |

Tracked screenshots under `docs/screenshots/` and `poc/screenshots/` are product
captures created while testing DvalinCode workflows. They should not include
third-party logos, proprietary source code, private repositories, API keys, or
confidential customer data.

Do not add third-party brand assets, stock imagery, or externally generated
artwork unless the source, license, and permission terms are documented here.
