# Contributing

Thanks for helping improve DvalinCode. Contributions of all sizes are welcome — docs, tests, bug reports, and features.

**The North Star** (it decides every design argument): *make DvalinCode trivially approvable by any company's security review* — controllable, transparent, auditable — while staying as convenient as any mainstream coding agent.

## Getting started

```sh
git clone https://github.com/arthurpanhku/dvalincode
cd dvalincode
npm install
npm run check        # typecheck + full test suite — must be green before and after your change
npm run build && node dist/index.js trust   # see the governance surface you're working on
npm run pins:verify  # confirm every pinned action's version comment against upstream tags (needs network)
```

`pins:verify` is deliberately outside `npm run check`, which stays offline. CI
runs it as the `action-pins` job: every third-party action here is pinned by
commit digest with the version named in a comment above it, and Dependabot bumps
the digest without touching that comment. The job is what stops the two drifting
apart. If it fails, correct the comment — never the digest.

Good entry points are labeled [`good first issue`](https://github.com/arthurpanhku/dvalincode/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). Larger items live in [ROADMAP.md](ROADMAP.md) and issues labeled `help wanted`. If you want to work on something, comment on the issue so we don't duplicate effort — **maintainers aim to respond to new PRs and issues within 48 hours.**

## Building from source

Requires [Bun](https://bun.sh) (`curl -fsSL https://bun.sh/install | bash`).

```sh
npm install
npm run dev:all                 # start backend (3001) + Vite (5173)
```

Build release binaries for every platform:

```sh
bash scripts/build-release.sh   # → release/ with tar.gz / zip + SHA256SUMS.txt
bash scripts/build-release.sh darwin    # macOS only
bash scripts/build-release.sh windows   # Windows only
```

Before publishing a release:

```sh
(cd release && shasum -a 256 -c SHA256SUMS.txt)
unzip -l release/dvalincode-v*-windows-x64.zip | grep 'web/dist/index.html'
tar tzf release/dvalincode-v*-macos-arm64.tar.gz | grep 'DvalinCode.app/Contents/Resources/AppIcon.icns'
```

Windows smoke test: unzip `dvalincode-v*-windows-x64.zip` on Windows and run `dvalincode-windows-x64.exe serve` from the extracted folder. The server should open `http://localhost:3000`. If it reports an `ENOENT` path under `B:\~BUN\root\web\dist`, the compiled Bun virtual path detection has regressed; the packaged binary must resolve `web/dist` beside the extracted executable.

Note: Bun only allows Windows `.exe` icon/metadata injection when compiling on Windows. macOS/Linux cross-builds still produce a valid Windows archive, but without an embedded `.exe` icon.

Build the desktop app — and, on a Windows host with [Inno Setup 6](https://jrsoftware.org/isinfo.php), its installer:

```sh
npm run build:gui:darwin    # macOS .app
npm run build:gui:windows   # Windows .exe + dvalincode-gui-v*-windows-x64-setup.exe
npm run icon:windows        # regenerate installer/windows/dvalincode.ico from the app icon SVG
```

The installer is defined by [`installer/windows/dvalincode.iss`](installer/windows/dvalincode.iss) and is compiled only on Windows, because Inno Setup is a Windows program. On any other host the rest of the Windows build still runs and the installer step is skipped with a note.

## Architecture in five lines

- `src/agent/` — the turn loop (`session.ts` → `loop.ts` → `runner.ts`); all three frontends (TUI, web, desktop) drive the same `runAgentTurn`.
- `src/tools/` — every capability is a typed `Tool` registered in `registry.ts`. **`registry.run` is the single policy + permission + audit chokepoint.**
- `src/core/policy.ts` — org policy, resolved by *narrowing* (a repo policy can only tighten a machine policy, never widen it).
- `src/audit/` — tamper-evident, hash-chained, minimized run logs. `src/mcp/`, `src/providers/` — all outbound network goes through a governed fetch.
- `docs/` — design docs with acceptance matrices ([EGRESS-THREAT-MODEL](docs/EGRESS-THREAT-MODEL.md), [GOVERNED-MCP](docs/GOVERNED-MCP.md), [DURABLE-SESSION](docs/DURABLE-SESSION.md)). Read the one covering your area before coding.

## The governance rules (non-negotiable)

These are what make the project what it is. A PR that violates one will be asked to restructure, no matter how useful the feature:

1. **No side doors.** Anything that produces a side effect, network egress, or a permission change must pass through the existing chokepoints (`registry.run`, `governedProviderFetch` / `governedMcpFetch`, `runGovernedProcess`) — never a direct `fetch`/`exec`/`spawn`.
2. **Narrowing only.** Policy changes may add restrictions; they may never let a repo-level source widen a machine-level one, and must keep the canonical policy hash stable for unchanged policies.
3. **Minimize, don't leak.** Audit records carry hashes, sizes, and structure — never prompts, file contents, shell arguments, or credentials.
4. **Honest enforcement.** If a control can't be enforced on some platform, it fails closed or reports `unavailable` — it is never silently advisory. Document exemptions in the threat model instead of hiding them.
5. **Minimal runtime deps is a feature.** The runtime dependency list is deliberately short (a handful of vetted packages — see `package.json`); every new runtime dependency widens the supply-chain surface a reviewer must approve, so it needs a very strong case. Prefer hand-rolling small clients (see `src/mcp/client.ts` for the pattern).

## Everyday guidelines

- Keep tools small and explicit; add a Zod schema for every tool input.
- Put permission-sensitive behavior behind the permission model and declare `policyTargets`.
- Add tests for new core behavior — governance guarantees get *bypass tests* (prove the block actually blocks).
- Match the surrounding code's style; no drive-by reformatting.
- Do not copy code, prompts, or product text from proprietary or unclear-license projects.

## Pull requests

- Conventional-commit style titles (`feat:`, `fix:`, `docs:`, `test:` …).
- Say **what** changed, **why**, and **how you tested it** (paste the `npm run check` tail).
- Security-sensitive changes (policy, audit, egress, sandbox, credentials): note the impact explicitly and update the relevant threat-model doc in the same PR.
- One logical change per PR — small PRs get reviewed fast.

## Reporting security issues

**Not** via public issues — see [SECURITY.md](SECURITY.md) for private reporting and scope.
