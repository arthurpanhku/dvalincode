# AI Change Impact Assessment — PR #356 (Keenable Web Search)

## Change Summary

- PR / issue: #356 (`feat(web_search): add Keenable as an opt-in search fallback`)
- Owner: @KGKallasmaa
- Date: 2026-12-21
- Change class: A2 (opt-in third-party web search backend; no default behavior change)
- Components changed:
  - `src/tools/webSearch.ts`
  - `src/server/configStore.ts`
  - `src/server/routes/config.ts`
  - `web/src/components/SettingsPanel.tsx`
  - `web/src/types.ts`
  - `docs/EGRESS-THREAT-MODEL.md`, `docs/agent.md`, `docs/zh/agent.md`
  - `tests/webTools.test.ts`, `tests/server/webSearchConfig.test.ts`

## Intended Use

- What user workflow does this change support?
  Allows users who already have a Keenable API key (or who explicitly opt in to
  keyless Keenable via `DVALINCODE_KEENABLE_KEYLESS=1` while free search is
  enabled) to use Keenable as an additional `web_search` backend.
- Which modes are affected: Chat / Cowork / Code / terminal / web / server?
  Server (`/web-search` config route and `web_search` tool) and web Settings
  UI, which exposes `keenable` as an optional provider choice.
- Does the change alter default behavior?
  No. Without a configured Keenable key or `DVALINCODE_KEENABLE_KEYLESS=1`,
  backend selection and egress targets are unchanged.

## Stakeholders

- Maintainer: @arthurpanhku
- User or organization admin: controls provider selection in Settings,
  `freeWebSearch`, environment variables, and egress policy.
- Security reviewer: @arthurpanhku
- Affected third-party providers: Keenable (`https://api.keenable.ai`)

## Data and Privacy

- What user data can be read, transformed, stored, or sent to a provider?
  Only the `web_search` query string and `max_results` are sent to
  `https://api.keenable.ai/v1/search` (keyed, `x-api-key` header) or
  `https://api.keenable.ai/v1/search/public` (keyless, `X-Keenable-Title:
  DvalinCode`). Per Keenable's privacy policy, keyless queries are logged and
  stored; disabling `freeWebSearch` (`freeWebSearch: false`) disables keyless
  Keenable as well as free Exa.
- Are prompts, provider responses, file contents, API keys, or secrets stored?
  A Keenable API key saved through Settings is stored in the local config store
  with the same handling as Tavily, Brave, and Exa keys. Queries and API keys
  are not written to audit logs.
- Does `.dvalincodeignore` or policy enforcement still apply?
  Yes. All Keenable requests pass through `governedWebRequest` with
  `sameOriginOnly: true`, so domain allow/deny rules and SSRF protections
  apply identically to existing search backends.
- Does audit logging remain minimized?
  Yes. Unit tests verify neither the search query nor the API key appears in
  recorded audit events.

## Autonomy and Permission Impact

- Does the change expand file write, delete, shell, network, model, or tool
  access?
  Adds one opt-in HTTPS egress target (`api.keenable.ai`) for `web_search`
  only when explicitly configured by the user. No new tools or permissions are
  introduced.
- Does it change when user approval is required?
  No.
- Does it change Plan/Ask/Auto/Bypass behavior?
  No.
- What prevents prompt injection from escalating permissions?
  Search results remain untrusted tool output handled identically to existing
  providers; backend selection is driven strictly by user config and process
  environment, never by model input.

## Model and Supplier Impact

- Are new model providers, endpoints, SDKs, or hosted services introduced?
  Adds hosted search endpoints `https://api.keenable.ai/v1/search` and
  `https://api.keenable.ai/v1/search/public` using built-in `fetch` via
  `governedWebRequest`. No new SDK or runtime dependency is added.
- Are provider requests routed through the governed egress path?
  Yes (`governedWebRequest` with `sameOriginOnly: true`).
- Are provider errors, rate limits, and retries safe and observable?
  Yes. HTTP errors are surfaced cleanly and fall through to remaining backends
  except on `PolicyViolationError` or aborted signals.

## Security and Supply Chain

- Are dependencies added or updated?
  No.
- Are GitHub Actions pinned to commit SHAs?
  No workflow files are changed.
- Do CI, CodeQL, Scorecard, and release verification still run?
  Yes.
- Are new secrets required? If yes, where are they stored and scoped?
  Optional `KEENABLE_API_KEY` (env var or local Settings config store, same
  scope as existing search API keys).

## Testing and Evidence

- Unit tests: `tests/webTools.test.ts` (backend ordering including
  `freeWebSearch: false` with `DVALINCODE_KEENABLE_KEYLESS=1`, keyed/keyless
  headers, audit redaction) and `tests/server/webSearchConfig.test.ts`.
- Integration or e2e tests: existing CI test suite.
- Manual verification: verified request/response shapes against Keenable's
  public API reference.
- Audit/report verification: unit test confirms query and API key are absent
  from audit sink events.
- Screenshots or logs: CI run on PR #356.

## Residual Risk

- Remaining risks: users who opt into keyless Keenable while `freeWebSearch`
  is enabled send search queries to a third-party service that logs keyless
  requests and enforces per-IP rate limits.
- Accepted exceptions: none.
- Owner: @KGKallasmaa
- Review date: 2026-12-21

## Decision

- [ ] Approved
- [ ] Approved with conditions
- [ ] Rejected

Reviewer: @arthurpanhku
Date:
