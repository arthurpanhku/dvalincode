import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveInsideWorkspace, resolveWorkspaceRoot } from '../core/workspace.js';
import type { DvalinScannerId } from './scannerSuite.js';

type SarifArtifactLocation = {
  uri?: string;
  uriBaseId?: string;
};

type SarifRegion = {
  startLine?: number;
  startColumn?: number;
  endLine?: number;
  endColumn?: number;
};

type SarifLocation = {
  physicalLocation?: {
    artifactLocation?: SarifArtifactLocation;
    region?: SarifRegion;
  };
  message?: {
    text?: string;
  };
};

type SarifResult = {
  ruleId?: string;
  level?: string;
  message?: {
    text?: string;
  };
  locations?: SarifLocation[];
  partialFingerprints?: Record<string, string>;
  fingerprints?: Record<string, string>;
  /** SARIF 2.1 §3.27.23. Snyk Code reports ignored issues this way. */
  suppressions?: Array<{ kind?: string; status?: string }>;
};

export type SarifRule = {
  id?: string;
  name?: string;
  shortDescription?: {
    text?: string;
  };
  fullDescription?: {
    text?: string;
  };
  /**
   * SARIF 2.1 §3.49.12. OSV-Scanner puts the advisory's other identifiers here
   * and nowhere else structured: the rule id is the CVE, and the GHSA the same
   * advisory is known by appears only as a link in this text.
   */
  help?: {
    text?: string;
    markdown?: string;
  };
  helpUri?: string;
  properties?: {
    tags?: string[];
    precision?: string;
    problem?: {
      severity?: string;
    };
    security_severity?: string;
    /** The spelling GitHub code scanning defines, and Semgrep, Trivy and Snyk emit. */
    'security-severity'?: string;
  };
};

type SarifRun = {
  tool?: {
    driver?: {
      name?: string;
      rules?: SarifRule[];
    };
  };
  results?: SarifResult[];
};

type SarifLog = {
  version?: string;
  runs?: SarifRun[];
};

export type RemediationFinding = {
  id: string;
  source: string;
  /**
   * The fleet engine that produced this finding, stamped by the suite. Absent
   * for SARIF imported from a tool outside the fleet, where no engine of ours
   * can be said to have covered it.
   */
  scanner?: DvalinScannerId;
  ruleId: string;
  ruleName?: string;
  severity: 'error' | 'warning' | 'note' | 'none';
  securitySeverity?: string;
  message: string;
  path: string;
  startLine?: number;
  endLine?: number;
  helpUri?: string;
  /**
   * Other identifiers for the same advisory, read from the advisory pages the
   * rule links to. Absent when the rule links to none. See `advisoryAliases`.
   */
  aliases?: string[];
  tags: string[];
  snippet?: string;
  /** Portable identity retained from a supported external evidence producer. */
  external?: {
    provider: string;
    scanId?: string;
    findingId?: string;
    occurrenceId?: string;
    fingerprint?: string;
  };
  prompt: string;
};

export type SarifImportResult = {
  source: string;
  findings: RemediationFinding[];
  totalResults: number;
  skippedResults: number;
  /** Results the producing tool marked suppressed; not findings, counted so they are not invisible. */
  suppressedResults?: number;
};

const MAX_FINDINGS = 200;
const CONTEXT_RADIUS = 4;

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function stableFindingId(parts: string[]): string {
  return parts
    .join(':')
    .replace(/[^a-zA-Z0-9._:-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 180);
}

/**
 * Advisory pages. A link to one of these is the tool stating which advisory the
 * finding *is*, which is why an id read from one counts as the finding's own
 * identity. An id merely mentioned in the surrounding prose does not: advisory
 * text routinely names neighbouring advisories, and `identifiersOf` in the
 * referee excludes the message for exactly that reason.
 *
 * OSV-Scanner is the engine this exists for. Its SARIF reports
 * `CVE-2026-137199` as the rule id and links `https://osv.dev/GHSA-ghv9-86vm-4v8m`
 * for the same advisory; a Dependabot pull request names the GHSA. Without this
 * the two never meet, and every Dependabot claim this project could check
 * reports as naming no finding at all.
 */
const ADVISORY_PAGE_PATTERNS: RegExp[] = [
  // OSV ids are not only GHSA and CVE — PYSEC, GO, RUSTSEC and others resolve
  // here too, so the id is taken as the path segment's own shape.
  /https?:\/\/osv\.dev\/(?:vulnerability\/)?([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+)/g,
  /https?:\/\/github\.com\/advisories\/(GHSA(?:-[A-Za-z0-9]{4}){3})/g,
  /https?:\/\/nvd\.nist\.gov\/vuln\/detail\/(CVE-\d{4}-\d{4,7})/g,
  /https?:\/\/(?:www\.)?cve\.org\/CVERecord\?id=(CVE-\d{4}-\d{4,7})/g,
];

/**
 * A cap, because the aliases travel into fix records and a help text is written
 * upstream. Sixteen is far above what any real advisory carries — the 89 rules
 * OSV-Scanner reported for this repository carried at most two.
 */
const MAX_ALIASES = 16;

/**
 * Identifiers for the same advisory, read from the advisory pages a rule links
 * to. The rule's own id is left out: it is already the finding's `ruleId`.
 */
export function advisoryAliases(rule: SarifRule | undefined): string[] {
  if (!rule) return [];
  const own = (rule.id ?? '').toLowerCase();
  const seen = new Map<string, string>();
  for (const text of [rule.helpUri, rule.help?.markdown, rule.help?.text]) {
    if (!text) continue;
    for (const pattern of ADVISORY_PAGE_PATTERNS) {
      // Fresh lastIndex per text: these are module-level /g patterns.
      pattern.lastIndex = 0;
      for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
        const id = match[1];
        const key = id.toLowerCase();
        if (key === own || seen.has(key)) continue;
        seen.set(key, id);
        if (seen.size >= MAX_ALIASES) return [...seen.values()];
      }
    }
  }
  return [...seen.values()];
}

function ruleMap(run: SarifRun): Map<string, SarifRule> {
  const rules = new Map<string, SarifRule>();
  for (const rule of run.tool?.driver?.rules ?? []) {
    if (rule.id) rules.set(rule.id, rule);
  }
  return rules;
}

function normalizeLevel(level?: string): RemediationFinding['severity'] {
  if (level === 'error' || level === 'warning' || level === 'note' || level === 'none') return level;
  return 'warning';
}

export async function normalizeSarifPath(uri: string | undefined, cwd?: string): Promise<string | undefined> {
  if (!uri) return undefined;
  const trimmed = uri.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return undefined;
  }

  let decoded: string;
  try {
    if (/^file:/i.test(trimmed)) decoded = fileURLToPath(trimmed);
    else {
      const looksLikeWindowsPath = path.win32.isAbsolute(trimmed);
      if (!looksLikeWindowsPath && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return undefined;
      decoded = decodeURIComponent(trimmed);
    }
  } catch {
    return undefined;
  }
  const normalized = path.normalize(decoded);

  if (!cwd) {
    const portable = normalized.replace(/\\/g, '/');
    if (path.isAbsolute(normalized) || path.win32.isAbsolute(normalized)
      || portable === '..' || portable.startsWith('../')) return undefined;
    return portable.replace(/^\.\//, '');
  }

  const root = await resolveWorkspaceRoot(cwd);
  if (path.win32.isAbsolute(normalized) && !path.isAbsolute(normalized)) return undefined;
  const candidates = path.isAbsolute(normalized)
    ? [path.relative(path.resolve(cwd), normalized), path.relative(root, normalized)]
    : [normalized];
  for (const candidate of new Set(candidates)) {
    try {
      const resolved = await resolveInsideWorkspace(root, candidate);
      const relative = path.relative(root, resolved).replace(/\\/g, '/');
      if (relative && relative !== '..' && !relative.startsWith('../')) return relative;
    } catch {
      // Try the canonical-root-relative form before rejecting an absolute URI.
    }
  }
  return undefined;
}

export async function readSnippet(cwd: string | undefined, findingPath: string, startLine: number | undefined): Promise<string | undefined> {
  if (!cwd || !startLine || path.isAbsolute(findingPath)) return undefined;
  try {
    const resolved = await resolveInsideWorkspace(cwd, findingPath);
    const lines = (await readFile(resolved, 'utf8')).split(/\r?\n/);
    const start = Math.max(1, startLine - CONTEXT_RADIUS);
    const end = Math.min(lines.length, startLine + CONTEXT_RADIUS);
    return lines
      .slice(start - 1, end)
      .map((line, index) => `${String(start + index).padStart(4, ' ')} | ${line}`)
      .join('\n');
  } catch {
    return undefined;
  }
}

export function buildRemediationPrompt(finding: Omit<RemediationFinding, 'prompt'>): string {
  const location = `${finding.path}${finding.startLine ? `:${finding.startLine}` : ''}`;
  const tags = finding.tags.length > 0 ? finding.tags.join(', ') : 'none';
  const snippet = finding.snippet
    ? `\nRelevant source context:\n\`\`\`\n${finding.snippet}\n\`\`\`\n`
    : '\nNo source snippet was available. Read the target file before editing.\n';

  return [
    'Secure remediation task:',
    '',
    `Tool: ${finding.source}`,
    `Rule: ${finding.ruleId}${finding.ruleName ? ` (${finding.ruleName})` : ''}`,
    `Severity: ${finding.securitySeverity ?? finding.severity}`,
    `Location: ${location}`,
    `Tags: ${tags}`,
    finding.helpUri ? `Reference: ${finding.helpUri}` : undefined,
    '',
    'Finding:',
    finding.message,
    snippet,
    'Instructions:',
    '1. Inspect the affected code and any directly related callers/tests before editing.',
    '2. Apply the smallest safe fix that removes the vulnerability class, not just the symptom.',
    '3. Preserve existing behavior unless the vulnerable behavior must change.',
    '4. Run the most relevant tests or type checks available in this project.',
    '5. Return a remediation report with changed files, verification commands, remaining risk, and PR-ready summary.',
  ].filter(Boolean).join('\n');
}

export async function parseSarifForRemediation(report: unknown, opts: { cwd?: string } = {}): Promise<SarifImportResult> {
  const root = asObject(report);
  if (!root || !Array.isArray(root.runs)) {
    throw new Error('Invalid SARIF report: expected a top-level runs array');
  }

  const sarif = root as SarifLog;
  const findings: RemediationFinding[] = [];
  let totalResults = 0;
  let skippedResults = 0;
  let suppressedResults = 0;

  for (const [runIndex, run] of (sarif.runs ?? []).entries()) {
    const source = run.tool?.driver?.name ?? 'SARIF';
    const rules = ruleMap(run);

    for (const [resultIndex, result] of (run.results ?? []).entries()) {
      totalResults += 1;
      // The tool's own ignore decision. Whether that decision may be trusted
      // is the caller's question — a verifier judging a change neutralizes
      // suppressions the change added before scanning (see suppressionGuard).
      if (isSuppressed(result)) {
        suppressedResults += 1;
        continue;
      }
      if (findings.length >= MAX_FINDINGS) {
        skippedResults += 1;
        continue;
      }

      const location = result.locations?.[0];
      const physical = location?.physicalLocation;
      const findingPath = await normalizeSarifPath(physical?.artifactLocation?.uri, opts.cwd);
      if (!findingPath) {
        skippedResults += 1;
        continue;
      }

      const ruleId = result.ruleId ?? 'unknown-rule';
      const rule = rules.get(ruleId);
      const startLine = physical?.region?.startLine;
      const endLine = physical?.region?.endLine;
      const snippet = await readSnippet(opts.cwd, findingPath, startLine);
      const aliases = advisoryAliases(rule);
      const fingerprint = result.partialFingerprints?.primaryLocationLineHash
        ?? result.partialFingerprints?.primaryLocationStartColumnFingerprint
        ?? result.fingerprints?.primaryLocationLineHash
        ?? `${runIndex}-${resultIndex}`;

      const baseFinding = {
        id: stableFindingId([source, ruleId, findingPath, String(startLine ?? 0), fingerprint]),
        source,
        ruleId,
        ruleName: rule?.name ?? rule?.shortDescription?.text,
        severity: normalizeLevel(result.level),
        securitySeverity: rule?.properties?.['security-severity'] ?? rule?.properties?.security_severity ?? rule?.properties?.problem?.severity,
        message: result.message?.text ?? location?.message?.text ?? rule?.fullDescription?.text ?? 'Security finding',
        path: findingPath,
        startLine,
        endLine,
        helpUri: rule?.helpUri,
        // Omitted when there is none, so a finding without aliases snapshots
        // byte-for-byte as it did before this field existed.
        ...(aliases.length ? { aliases } : {}),
        tags: rule?.properties?.tags ?? [],
        snippet,
      } satisfies Omit<RemediationFinding, 'prompt'>;

      findings.push({
        ...baseFinding,
        prompt: buildRemediationPrompt(baseFinding),
      });
    }
  }

  return {
    source: findings[0]?.source ?? 'SARIF',
    findings,
    totalResults,
    skippedResults,
    ...(suppressedResults ? { suppressedResults } : {}),
  };
}

/**
 * SARIF §3.35: a suppression without a status, or with `accepted`, suppresses
 * the result. `underReview` and `rejected` do not — a proposed ignore nobody
 * has accepted is still a finding.
 */
function isSuppressed(result: SarifResult): boolean {
  return Array.isArray(result.suppressions)
    && result.suppressions.some(suppression => !suppression?.status || suppression.status === 'accepted');
}
