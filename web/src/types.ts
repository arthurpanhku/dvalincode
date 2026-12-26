export type CheckpointStatus = { changed: number } | { unavailable: string };
export type ChatImage = { mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string };

export type LLMConfig = {
  provider: string;
  apiKey?: string;
  apiKeySet?: boolean;
  keySource?: ProviderKeySource;
  apiKeyEnv?: string;
  baseUrl?: string;
  model?: string;
};

export type ProviderKeySource = 'stored' | 'env' | 'gateway';

export type Profile = {
  provider: string;
  apiKey?: string;
  keySource?: ProviderKeySource;
  apiKeyEnv?: string;
  baseUrl?: string;
  model?: string;
};

export type RotationPolicy = 'round-robin' | 'random' | 'weighted-random';

export type PoolEntry = {
  id: string;
  provider: string;
  apiKey?: string;
  keySource?: ProviderKeySource;
  apiKeyEnv?: string;
  baseUrl?: string;
  model?: string;
  weight: number;
  enabled: boolean;
};

export type ProviderPoolConfig = {
  enabled: boolean;
  policy: RotationPolicy;
  entries: PoolEntry[];
};

export type WebSearchProvider = 'tavily' | 'brave' | 'searxng' | 'exa' | 'keenable';

/** The saved web_search key, as the server returns it (masked). */
export type WebSearchConfig = {
  provider: WebSearchProvider;
  endpoint?: string;
  apiKeySet?: boolean;
};

export type AppConfig = {
  llm: LLMConfig;
  profiles?: Record<string, Profile>;
  pool?: ProviderPoolConfig;
  webSearch?: WebSearchConfig;
  /** False when the free first step (Exa without a key) is turned off. */
  freeWebSearch?: boolean;
};

export type SkillSummary = {
  name: string;
  title: string;
  description: string;
  version: string;
  builtIn?: boolean;
  tools?: string[];
  installed: boolean;
};

export type SessionMeta = {
  id: string;
  createdAt: string;
  updatedAt: string;
  cwd: string;
  goal?: string;
  /** First line of the first user message. */
  title?: string;
  summary?: string;
  messageCount: number;
};

/** Backend ChatMessage shape (from sessions store) */
export type BackendChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{ id: string; name: string; arguments: string }>;
};

/** A turn a crash interrupted, replayed from the session journal on restore. */
export type RecoveredTurn = {
  messageId: string;
  content: string;
};

export type ToolCallEvent = {
  id: string;
  name: string;
  input: unknown;
  output?: string;
  metadata?: Record<string, unknown>;
  error?: string;
  status: 'running' | 'done' | 'error';
  startedAt?: number;
  completedAt?: number;
};

export type ChatMessage =
  | { role: 'user'; content: string; messageId?: string }
  | { role: 'recovered'; content: string; messageId: string }
  | {
      role: 'assistant';
      content: string;
      toolCalls: ToolCallEvent[];
      pending?: boolean;
      replayed?: boolean;
      startedAt?: number;
      completedAt?: number;
    }
  | { role: 'compact'; tokensBefore: number; tokensAfter: number }
  | { role: 'report'; runId: string; markdown: string; checkpoint?: CheckpointStatus };

/** Terminal outcome for one explicitly identified model turn. */
export type ChatTurnOutcome = {
  messageId: string;
  status: 'completed' | 'interrupted' | 'error';
  error?: string;
};

export type ApprovalMode = 'readonly' | 'auto-edit' | 'full-auto' | 'bypass';
export type AgentMode = 'chat' | 'cowork' | 'code' | 'dvalin';
export type WorkspaceMode = 'home' | 'code' | 'dvalin';
export type HomeMode = 'chat' | 'cowork';
export type CodePermissionMode = 'ask' | 'plan' | 'auto' | 'bypass';

export type RemediationFinding = {
  id: string;
  source: string;
  ruleId: string;
  ruleName?: string;
  severity: 'error' | 'warning' | 'note' | 'none';
  securitySeverity?: string;
  message: string;
  path: string;
  startLine?: number;
  endLine?: number;
  helpUri?: string;
  tags: string[];
  snippet?: string;
  prompt: string;
};

export type SarifImportResult = {
  source: string;
  findings: RemediationFinding[];
  totalResults: number;
  skippedResults: number;
};

export type RemediationWorktreeResult = {
  cwd: string;
  branch: string;
  baseCwd: string;
  prompt: string;
};

export type RemediationCaseStatus = 'open' | 'worktree_ready' | 'fixing' | 'verified' | 'dismissed';

export type RemediationCase = {
  id: string;
  findingId: string;
  source: string;
  cwd?: string;
  ruleId: string;
  severity: RemediationFinding['severity'];
  securitySeverity?: string;
  message: string;
  path: string;
  startLine?: number;
  tags: string[];
  prompt: string;
  status: RemediationCaseStatus;
  worktreeCwd?: string;
  branch?: string;
  createdAt: string;
  updatedAt: string;
};

export type DvalinScannerId = 'builtin' | 'semgrep' | 'trivy' | 'osv-scanner' | 'snyk-code' | 'snyk-oss' | 'codeql';

export type DvalinScanner = {
  id: DvalinScannerId;
  name: string;
  category: 'sast' | 'supply-chain' | 'secrets' | 'misconfiguration';
  description: string;
  available: boolean;
  installCommand?: string;
  homepage: string;
  /** Sends code or dependency data to a third-party service; never enabled without an explicit click. */
  remote?: boolean;
};

export type DvalinScannerRun = DvalinScanner & {
  status: 'completed' | 'missing' | 'error';
  findings: number;
  durationMs: number;
  error?: string;
};

export type DvalinSecurityCoverage = {
  status: 'complete' | 'partial' | 'unknown';
  scanners: Array<{ id: DvalinScannerId; status: DvalinScannerRun['status'] }>;
  exclusions: string[];
  deferred: string[];
  notes: string[];
};

export type DvalinSecurityGate = {
  passed: boolean;
  mode: 'all' | 'new';
  threshold: 'critical' | 'high' | 'medium' | 'low' | 'none';
  considered: number;
  blocking: unknown[];
};

export type DvalinScanResult = {
  id: string;
  source: 'Dvalin Security Suite';
  startedAt: string;
  completedAt: string;
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  findings: RemediationFinding[];
  totalResults: number;
  skippedResults: number;
  scanners: DvalinScannerRun[];
  metrics: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    files: number;
    rules: number;
  };
  cases: RemediationCase[];
  /** Versioned verification fields added beside the legacy scan response. */
  coverage?: DvalinSecurityCoverage;
  gate?: DvalinSecurityGate;
  delta?: unknown | null;
  workflowId?: string | null;
  schemaVersion?: number;
};

export type DvalinFixRecordCheck = {
  kind: string;
  command: string;
  exitCode: number | null;
  passed: boolean;
};

/** Public subset of the portable fix record consumed by the Web UI. */
export type DvalinVerifiedFixRecord = {
  schema: 'dvalin-fix-record/v1' | 'dvalin-fix-record/v2' | 'dvalin-fix-record/v3' | 'dvalin-fix-record/v4' | 'dvalin-fix-record/v5';
  generatedAt: string;
  tool: { name: 'dvalincode'; version: string };
  workflowId?: string;
  projectId: string;
  executor: 'dvalin' | 'codex' | 'claude-code' | 'copilot' | 'human' | 'unknown';
  before: {
    scanId: string;
    completedAt: string;
    coverage: DvalinSecurityCoverage;
    targets: unknown[];
  };
  after: {
    scanId: string;
    completedAt: string;
    coverage: DvalinSecurityCoverage;
    remainingTargets: unknown[];
    introduced?: unknown[] | null;
    evasion?: Array<{ kind: string; path: string; line?: number; detail?: string; marker?: string; command?: string }> | null;
  };
  gate?: { threshold: DvalinSecurityGate['threshold']; mode: DvalinSecurityGate['mode'] };
  outcome?: 'verified' | 'target-remains' | 'regressed' | 'evaded' | 'unverifiable';
  checks: DvalinFixRecordCheck[];
  assurance: 'scan-only' | 'scan-and-checks';
  verdict: { verified: boolean; reasons: string[] };
  audit?: { runId: string; headHash: string };
  policyHash?: string;
  recordHash: string;
};

/** The three-state verdict; canonical definition in `src/security/verdict.ts`. */
export type DvalinVerdict = 'verified' | 'failed' | 'not-determined';

export const DVALIN_VERDICT_LABEL: Record<DvalinVerdict, string> = {
  verified: 'Verified repair',
  failed: 'Repair failed',
  'not-determined': 'Not determined',
};

export type DvalinFixRecordVerification = {
  ok: boolean;
  reasons: string[];
  /** Absent only when talking to a server older than 0.29.0. */
  verdict?: DvalinVerdict;
  record: DvalinVerifiedFixRecord | null;
};

export type DiffLine = { type: 'add' | 'remove' | 'keep'; content: string };

export type PendingApproval = {
  id: string;
  toolName: string;
  input: unknown;
};

export type ServerEvent =
  | { type: 'session_id'; sessionId: string }
  | { type: 'recovered_turn'; messageId: string; content: string }
  | { type: 'token_delta'; content: string }
  | { type: 'tool_call'; name: string; id: string; input: unknown }
  | { type: 'tool_result'; name: string; id: string; output: string; metadata?: Record<string, unknown> }
  | { type: 'tool_error'; name: string; id: string; error: string }
  | { type: 'approval_request'; id: string; toolName: string; input: unknown }
  | { type: 'response'; content: string }
  | { type: 'run_report'; runId: string; markdown: string; checkpoint?: CheckpointStatus }
  | {
      type: 'done';
      sessionId: string;
      iterations: number;
      usage?: {
        inputTokens: number;
        outputTokens: number;
        cachedInputTokens?: number;
        cacheMissInputTokens?: number;
        cacheWriteInputTokens?: number;
      };
      replayed?: boolean;
    }
  | { type: 'interrupted' }
  | { type: 'error'; message: string }
  | { type: 'compact_done'; tokensBefore: number; tokensAfter: number; summary: string }
  | { type: 'provider_selected'; providerId: string };
