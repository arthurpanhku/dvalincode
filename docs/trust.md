# Trust and governance

**English** · [中文](zh/trust.md)

A verdict is worth only as much as the runtime that issues it. This page
collects what a security reviewer needs to check Dvalin itself: an
organization, not the developer, bounds the commands it runs and whether they
reach the network; every verification is hash-chained into a tamper-evident
audit log; and no model is consulted for a verdict.

If you are the person who has to approve this class of tool, start with the
[threat model](THREAT-MODEL.md) and the
[build provenance](https://github.com/arthurpanhku/dvalincode/attestations) of each release.

## Controllable, transparent, auditable

- **Org policy** — A `dvalin.policy.json` bounds the commands Dvalin runs and
  whether they reach the network. A repo policy can only *narrow* the
  machine-level one, never widen it. Each run records the resolved policy's
  hash, and a policy file that cannot be applied stops the run instead of being
  skipped. [Policy reference →](POLICY-REFERENCE.md)
- **Audit trail** — Every verification emits a tamper-evident, hash-chained
  JSONL log of the commands it ran, their exit codes, and what the policy
  blocked. [Audit trail →](AUDIT-TRAIL.md)
- **Open specs** — **PCP-1** writes the provider-boundary contract (egress
  containment, credential containment, audit, policy binding) as a
  vendor-neutral profile with test procedures, so any agent runtime can run it
  against its own adapters and publish the result: a checklist anyone can hold
  us to as well. [Provider Conformance Profile →](spec/PROVIDER-CONFORMANCE.md) ·
  [Fix Verification Profile (FVP-1) →](spec/FIX-VERIFICATION.md)

A verdict can be checked after the fact, offline and without the workspace:

```sh
dvalin verify-fix record.json    # re-derive the hash and the verdict from the record's own evidence
```

## Evidence for a security review

DvalinCode maintains project-level governance evidence for open-source and
enterprise review:

- **Threat model** — what a change under review could do to its own verdict, plus
  MCP access, egress, audit tampering, supply chain and sandbox escape, each
  mapped to the control that defends it and the residual gap.
  [Threat model →](THREAT-MODEL.md)
- **OpenSSF Scorecard support** — scheduled Scorecard workflow, SARIF upload,
  CodeQL, Dependabot, CODEOWNERS, least-privilege workflow permissions, and
  SHA-pinned GitHub Actions. [Control map →](security/OPENSSF-SCORECARD.md)
- **ISO/IEC 42001 alignment** — an AI management system scope, AI policy, role
  map, risk register, AI change classification, required records, and review
  cadence. [AIMS alignment →](governance/ISO-42001-AIMS.md)
- **AI change impact assessment** — a reusable template for changes that affect
  model/provider behavior, prompts, permissions, tools, audit logs, or release
  security. [Template →](governance/AI-CHANGE-IMPACT-ASSESSMENT.md)
- **Release provenance** — every release archive carries a Sigstore build
  attestation; check one with `gh attestation verify <file> --repo arthurpanhku/dvalincode`.
- **Regulated-use posture** — local-first data handling, policy-bounded
  commands, minimized audit records, and release supply-chain evidence for
  finance, healthcare, security-sensitive SaaS, and internal enterprise use.

These documents are implementation evidence and operating procedures; they do
not claim third-party ISO certification.
