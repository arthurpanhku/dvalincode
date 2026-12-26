import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

import { listRuns, readRecords, type AuditRecord } from '../audit/log.js';
import { renderRecords } from '../audit/report.js';
import type { CodePermissionMode } from '../agent/modes.js';
import {
  executeHarnessRun,
  type HarnessRunExecution,
  type HarnessRunHooks,
  type HarnessRunRequest,
} from '../harness/run.js';
import type { UnattendedPermissionMode } from '../core/policy.js';
import {
  DVALIN_SCANNER_IDS,
  listDvalinScanners,
  runDvalinScanSuite,
  type DvalinScannerDescriptor,
  type DvalinScannerId,
  type DvalinScanSuiteResult,
} from '../remediation/scannerSuite.js';
import { resolveDiffScope, type DiffScope, type DiffScopeOptions } from '../remediation/diffScope.js';
import { deriveCoverage, evaluateSecurityGate, findingFingerprint, type SecurityThreshold } from '../security/contracts.js';
import { loadSecurityConfig } from '../security/config.js';
import { fixRecordVerdict, verifyFixRecord, type FixExecutor, FIX_EXECUTORS } from '../security/fixRecord.js';
import { runWorkflowVerification } from '../security/verifyRun.js';
import {
  createSecurityWorkflow,
  evaluateWorkflowVerificationGate,
  getWorkflowFinding,
  loadSecurityWorkflow,
  verifySecurityWorkflow,
} from '../security/workflow.js';
import { readJournal, type JournalTurnEnd } from '../sessions/journal.js';
import { loadSession, type Session } from '../sessions/store.js';
import { VERSION } from '../version.js';

/**
 * Protocol revisions this server is known to speak, newest first. It exposes
 * tools and nothing else, and the tool lifecycle is unchanged across these
 * three, so all are honoured.
 *
 * The spec makes this a MUST: respond with the requested version when it is
 * supported, otherwise with one that is — echoing an arbitrary string claims
 * support for revisions this server has never implemented, and the client then
 * assumes features that are not there.
 */
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

const SCANNER_IDS: DvalinScannerId[] = DVALIN_SCANNER_IDS;
/** Keeps a large scan from flooding the caller's context window. */
const DEFAULT_FINDING_LIMIT = 50;

type JsonRpcId = string | number | null;
type JsonRpcResponse = {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

type JsonRpcRequest = {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: unknown;
};

export type McpServerOptions = {
  cwd: string;
  workspaces: string[];
  maxPermissionMode: UnattendedPermissionMode;
};

export type McpServerDependencies = {
  executeRun: (request: HarnessRunRequest, hooks?: HarnessRunHooks) => Promise<HarnessRunExecution>;
  runScan: (cwd: string, options: { scanners?: DvalinScannerId[]; timeoutMs?: number; scope?: DiffScope }) => Promise<DvalinScanSuiteResult>;
  loadSession: (id: string) => Promise<Session | null>;
  readAuditRecords: typeof readRecords;
  listAuditRuns: typeof listRuns;
  createWorkflow: typeof createSecurityWorkflow;
  loadWorkflow: typeof loadSecurityWorkflow;
  verifyWorkflow: typeof verifySecurityWorkflow;
  runVerification: typeof runWorkflowVerification;
  listScanners: () => Promise<DvalinScannerDescriptor[]>;
};

export type DvalinMcpServer = {
  handleLine(line: string): Promise<JsonRpcResponse | null>;
};

const MCP_TOOLS = [
  {
    name: 'dvalin_scan',
    description:
      'Scan a workspace for injection, hardcoded secrets, XSS, dynamic code execution, and unsafe shell use. '
      + 'Deterministic and read-only: it runs no model, needs no credentials, never edits project files, and does not persist '
      + 'Dvalin state — safe to call by default after writing code. Returns findings with file, line, severity, and rule reference. '
      + 'Call dvalin_begin_verification only when a finding will be repaired and independently re-verified.',
    inputSchema: scanInputSchema(),
    annotations: readAnnotations(true),
    outputSchema: objectOutputSchema(),
  },
  {
    name: 'dvalin_begin_verification',
    description:
      'Scan a workspace and persist a compact local verification workflow. Call this only after dvalin_scan reports a finding '
      + 'that will be repaired; it returns a workflow ID for dvalin_get_finding and dvalin_verify_findings. It never edits project files.',
    inputSchema: scanInputSchema(),
    annotations: stateAnnotations(true),
    outputSchema: objectOutputSchema(),
  },
  {
    name: 'dvalin_run_task',
    description: 'Run a complete governed coding task inside DvalinCode. Long calls are expected; callers should use a generous timeout.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        cwd: { type: 'string' },
        permission_mode: { type: 'string', enum: ['plan', 'auto', 'bypass'] },
        session_id: { type: 'string' },
        max_iterations: { type: 'integer', minimum: 1 },
        timeout_minutes: { type: 'number', exclusiveMinimum: 0 },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    annotations: writeAnnotations(),
    outputSchema: objectOutputSchema(),
  },
  {
    name: 'dvalin_get_session',
    description: 'Get a durable DvalinCode session summary and its latest audit anchor.',
    inputSchema: {
      type: 'object',
      properties: { session_id: { type: 'string' } },
      required: ['session_id'],
      additionalProperties: false,
    },
    annotations: readAnnotations(),
    outputSchema: objectOutputSchema(),
  },
  {
    name: 'dvalin_get_evidence',
    description: 'Render Markdown audit evidence for a DvalinCode run in an allowed workspace (defaults to the latest allowed run).',
    inputSchema: {
      type: 'object',
      properties: { run_id: { type: 'string' } },
      additionalProperties: false,
    },
    annotations: readAnnotations(),
  },
  {
    name: 'dvalin_get_finding',
    description: 'Read one compact finding from a persisted security workflow by fingerprint.',
    inputSchema: {
      type: 'object',
      properties: {
        workflow_id: { type: 'string' },
        fingerprint: { type: 'string' },
      },
      required: ['workflow_id', 'fingerprint'],
      additionalProperties: false,
    },
    annotations: readAnnotations(),
    outputSchema: objectOutputSchema(),
  },
  {
    name: 'dvalin_verify_findings',
    description:
      'Re-scan a persisted workflow and independently verify that the blocked targets are gone and no new severe findings were introduced. '
      + 'Unlike dvalin_scan, this DOES execute the project\'s own checks (test, typecheck, build) so the verdict rests on exit codes Dvalin '
      + 'observed rather than on any report it was given — every command still passes the org policy gate before it runs. '
      + 'A repair of a code finding is VERIFIED only if it comes with a regression test that fails on the unfixed code and passes on the fix; '
      + 'without one the verdict is NOT DETERMINED. '
      + 'Returns a Verified Fix Record: a portable, offline re-verifiable statement of what was checked and what was found.',
    inputSchema: {
      type: 'object',
      properties: {
        workflow_id: { type: 'string' },
        timeout_seconds: { type: 'number', exclusiveMinimum: 0 },
        executor: {
          type: 'string',
          enum: [...FIX_EXECUTORS],
          description: 'Who wrote the repair. Recorded on the fix record as metadata; it never affects the verdict.',
        },
      },
      required: ['workflow_id'],
      additionalProperties: false,
    },
    annotations: stateAnnotations(true),
    outputSchema: objectOutputSchema(),
  },
  {
    name: 'dvalin_verify_fix',
    description:
      'Re-derive a Verified Fix Record offline. Recomputes the record hash and re-checks that its verdict follows from its own evidence, '
      + 'so a record that was edited after it was issued fails here. Needs no workspace, no network, and no Dvalin state — '
      + 'call it to confirm that a fix record handed to you is sound before relying on it.',
    inputSchema: {
      type: 'object',
      properties: {
        record: { type: 'object', description: 'The fix record JSON, as issued by dvalin_verify_findings or `dvalin verify --record`.' },
      },
      required: ['record'],
      additionalProperties: false,
    },
    annotations: readAnnotations(),
    outputSchema: objectOutputSchema(),
  },
  {
    name: 'dvalin_list_scanners',
    description: 'List built-in and optional scanner engines, availability, and reviewable install commands.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: readAnnotations(),
    outputSchema: objectOutputSchema(),
  },
] as const;

export async function createMcpServer(
  options: McpServerOptions,
  overrides: Partial<McpServerDependencies> = {},
): Promise<DvalinMcpServer> {
  const deps: McpServerDependencies = {
    executeRun: executeHarnessRun,
    runScan: runDvalinScanSuite,
    loadSession,
    readAuditRecords: readRecords,
    listAuditRuns: listRuns,
    createWorkflow: createSecurityWorkflow,
    loadWorkflow: loadSecurityWorkflow,
    verifyWorkflow: verifySecurityWorkflow,
    runVerification: runWorkflowVerification,
    listScanners: listDvalinScanners,
    ...overrides,
  };
  const serverCwd = await realpath(path.resolve(options.cwd));
  const allowedWorkspaces = await Promise.all(options.workspaces.map(workspace => realpath(path.resolve(workspace))));

  const handleLine = async (line: string): Promise<JsonRpcResponse | null> => {
    let request: JsonRpcRequest;
    try {
      request = JSON.parse(line) as JsonRpcRequest;
    } catch {
      return rpcError(null, -32700, 'Parse error');
    }
    if (!isRequest(request)) return rpcError(requestId(request), -32600, 'Invalid Request');
    if (request.id === undefined) return null;

    if (request.method === 'initialize') {
      const requestedVersion = asRecord(request.params)?.protocolVersion;
      return rpcResult(request.id, {
        protocolVersion: negotiateProtocolVersion(requestedVersion),
        capabilities: { tools: {} },
        serverInfo: { name: 'dvalincode', version: VERSION },
        instructions:
          'Use dvalin_scan with diff="uncommitted" after security-sensitive code changes. '
          + 'Check coverage.status before treating zero findings as clean. Only call '
          + 'dvalin_begin_verification when a finding will be repaired, then inspect it with '
          + 'dvalin_get_finding and finish with dvalin_verify_findings. Use dvalin_verify_fix '
          + 'to validate an existing fix record offline.',
      });
    }
    if (request.method === 'tools/list') {
      return rpcResult(request.id, { tools: MCP_TOOLS });
    }
    if (request.method === 'tools/call') {
      const params = asRecord(request.params);
      if (!params || typeof params.name !== 'string') return rpcError(request.id, -32602, 'Invalid params');
      const args = asRecord(params.arguments) ?? {};
      try {
        const result = await callTool(params.name, args, {
          deps,
          serverCwd,
          allowedWorkspaces,
          maxPermissionMode: options.maxPermissionMode,
        });
        return rpcResult(request.id, result);
      } catch (err) {
        return rpcResult(request.id, toolResult(err instanceof Error ? err.message : String(err), true));
      }
    }
    return rpcError(request.id, -32601, 'Method not found');
  };

  return { handleLine };
}

export async function runMcpStdio(
  options: McpServerOptions,
  io: { input: Readable; output: Writable } = { input: process.stdin, output: process.stdout },
): Promise<void> {
  const server = await createMcpServer(options);
  const lines = createInterface({ input: io.input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    const response = await server.handleLine(line);
    if (response) io.output.write(JSON.stringify(response) + '\n');
  }
}

/** Requested version when supported; otherwise the newest this server speaks. */
export function negotiateProtocolVersion(requested: unknown): string {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested as never)
    ? (requested as string)
    : LATEST_PROTOCOL_VERSION;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  context: {
    deps: McpServerDependencies;
    serverCwd: string;
    allowedWorkspaces: string[];
    maxPermissionMode: UnattendedPermissionMode;
  },
): Promise<{ content: Array<{ type: 'text'; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean }> {
  if (name === 'dvalin_scan' || name === 'dvalin_begin_verification') {
    const cwd = args.cwd === undefined ? context.serverCwd : requireString(args.cwd, 'cwd');
    const resolvedCwd = await resolveAllowedWorkspace(cwd, context.allowedWorkspaces);
    const scanners = optionalScannerIds(args.scanners);
    const limit = optionalPositiveNumber(args.limit, 'limit', true) ?? DEFAULT_FINDING_LIMIT;
    const timeoutSeconds = optionalPositiveNumber(args.timeout_seconds, 'timeout_seconds', false);
    const includePrompts = args.include_remediation_prompts === true;
    const threshold = optionalSecurityThreshold(args.fail_on) ?? 'high';

    const scope = args.diff === undefined
      ? undefined
      : await resolveDiffScope(resolvedCwd, diffScopeOptions(requireString(args.diff, 'diff')));

    const result = await context.deps.runScan(resolvedCwd, {
      scanners,
      timeoutMs: timeoutSeconds === undefined ? undefined : timeoutSeconds * 1000,
      scope,
    });
    const gate = evaluateSecurityGate({ result, threshold, mode: 'all' });
    const coverage = deriveCoverage(result);
    const workflow = name === 'dvalin_begin_verification'
      ? await context.deps.createWorkflow({ root: resolvedCwd, result, gate, coverage })
      : undefined;

    // Trimmed by default: the per-finding repair prompt and source snippet are
    // ~1KB each, and a caller that wants context can read the file itself.
    const findings = result.findings.slice(0, limit).map(finding => ({
      fingerprint: findingFingerprint(finding),
      ruleId: finding.ruleId,
      ruleName: finding.ruleName,
      severity: finding.severity,
      securitySeverity: finding.securitySeverity,
      message: finding.message,
      path: finding.path,
      startLine: finding.startLine,
      endLine: finding.endLine,
      helpUri: finding.helpUri,
      tags: finding.tags,
      ...(includePrompts ? { prompt: finding.prompt } : {}),
    }));

    const body = {
      schemaVersion: 1,
      scanId: result.id,
      ...(workflow ? { workflowId: workflow.id } : {}),
      score: result.score,
      grade: result.grade,
      metrics: result.metrics,
      ...(result.scope ? { scope: result.scope } : {}),
      totalFindings: result.findings.length,
      returnedFindings: findings.length,
      findings,
      scanners: result.scanners.map(scanner => ({
        id: scanner.id,
        status: scanner.status,
        findings: scanner.findings,
        ...(scanner.error ? { error: scanner.error } : {}),
      })),
      coverage,
      gate,
    };
    return toolResult(JSON.stringify(body), false, body);
  }

  if (name === 'dvalin_run_task') {
    const prompt = requireString(args.prompt, 'prompt');
    if (!prompt.trim()) throw new Error('prompt must not be empty');
    const cwd = args.cwd === undefined ? context.serverCwd : requireString(args.cwd, 'cwd');
    const resolvedCwd = await resolveAllowedWorkspace(cwd, context.allowedWorkspaces);
    const permissionMode = optionalPermissionMode(args.permission_mode);
    const sessionId = optionalString(args.session_id, 'session_id');
    const maxIterations = optionalPositiveNumber(args.max_iterations, 'max_iterations', true);
    const timeoutMinutes = optionalPositiveNumber(args.timeout_minutes, 'timeout_minutes', false);

    const execution = await context.deps.executeRun({
      content: prompt,
      cwd: resolvedCwd,
      sessionId,
      mode: 'code',
      permissionMode: permissionMode as CodePermissionMode | undefined,
      maxIterations,
      timeoutMinutes,
      maxPermissionMode: context.maxPermissionMode,
      unattended: true,
      origin: 'mcp-serve',
    });
    return toolResult(JSON.stringify(execution.result), execution.exitCode !== 0, execution.result as unknown as Record<string, unknown>);
  }

  if (name === 'dvalin_get_session') {
    const sessionId = requireString(args.session_id, 'session_id');
    const session = await context.deps.loadSession(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    await resolveAllowedWorkspace(session.cwd, context.allowedWorkspaces);
    const latest = [...readJournal(session.id)].reverse().find(
      (entry): entry is JournalTurnEnd & { seq: number; ts: string } =>
        entry.type === 'turn_end' && !!(entry.runId || entry.auditHead),
    );
    const body = {
      sessionId: session.id,
      cwd: session.cwd,
      summary: session.summary ?? '',
      messageCount: session.messages.length,
      runId: latest?.runId,
      auditHead: latest?.auditHead,
    };
    return toolResult(JSON.stringify(body), false, body);
  }

  if (name === 'dvalin_get_evidence') {
    const requestedRunId = optionalString(args.run_id, 'run_id');
    const { readAuditRecords, listAuditRuns } = context.deps;
    for (const runId of requestedRunId === undefined ? listAuditRuns() : [requestedRunId]) {
      const records = await readAllowedAuditRun(runId, readAuditRecords, context.allowedWorkspaces);
      if (records) return toolResult(renderRecords(runId, records));
    }
    throw new Error('No matching audit run in an allowed workspace.');
  }

  if (name === 'dvalin_get_finding') {
    const workflowId = requireString(args.workflow_id, 'workflow_id');
    const fingerprint = requireString(args.fingerprint, 'fingerprint');
    const workflow = await context.deps.loadWorkflow(workflowId);
    await resolveAllowedWorkspace(workflow.root, context.allowedWorkspaces);
    const finding = getWorkflowFinding(workflow, fingerprint);
    if (!finding) throw new Error(`Finding not found in workflow ${workflowId}: ${fingerprint}`);
    const body = { schemaVersion: 1, workflowId, finding };
    return toolResult(JSON.stringify(body), false, body);
  }

  if (name === 'dvalin_verify_findings') {
    const workflowId = requireString(args.workflow_id, 'workflow_id');
    const timeoutSeconds = optionalPositiveNumber(args.timeout_seconds, 'timeout_seconds', false);
    const executorInput = optionalString(args.executor, 'executor');
    // Validated here rather than trusted: an unrecognised value would produce a
    // record that fails its own shape check, so it would read as VERIFIED while
    // no verifier would accept it.
    if (executorInput !== undefined && !(FIX_EXECUTORS as readonly string[]).includes(executorInput)) {
      throw new Error(`executor must be one of ${FIX_EXECUTORS.join(', ')}`);
    }
    const executor = executorInput as FixExecutor | undefined;
    const workflow = await context.deps.loadWorkflow(workflowId);
    // Confines the verification to a permitted workspace before any project
    // command is chosen, let alone run.
    await resolveAllowedWorkspace(workflow.root, context.allowedWorkspaces);
    const config = await loadSecurityConfig(workflow.root);
    const updated = await context.deps.runVerification({
      workflow,
      checks: config.config.checks,
      timeoutMs: timeoutSeconds === undefined ? undefined : timeoutSeconds * 1000,
      executor,
      runScan: context.deps.runScan,
    });
    const body = {
      schemaVersion: 1,
      workflowId: updated.id,
      state: updated.state,
      assurance: updated.verification?.assurance,
      gate: updated.gate,
      coverage: updated.coverage,
      scanId: updated.latestScan.id,
      score: updated.latestScan.score,
      grade: updated.latestScan.grade,
      findings: updated.latestScan.findings.length,
      // The word the agent is told to act on. A bare `record` left each client
      // to read `verdict.verified` and spell the result itself, which is how a
      // record that established nothing came back to an agent as "not verified"
      // — a sentence it can argue with — instead of "NOT DETERMINED", which
      // names what is missing.
      verdict: updated.verification?.record ? fixRecordVerdict(updated.verification.record) : 'not-determined',
      record: updated.verification?.record,
    };
    // A failing security gate is a successful tool execution with a negative
    // domain result, not an MCP transport/tool error.
    return toolResult(JSON.stringify(body), false, body);
  }

  if (name === 'dvalin_verify_fix') {
    const check = verifyFixRecord(args.record);
    const body = {
      schemaVersion: 1,
      ok: check.ok,
      reasons: check.reasons,
      // `ok` is integrity, `verdict` is the repair. Both, because a record that
      // re-derives perfectly can still say the repair failed, and a caller that
      // reads only one of them gets the wrong half.
      verdict: check.record ? fixRecordVerdict(check.record) : 'not-determined',
      verified: check.record?.verdict.verified ?? false,
      assurance: check.record?.assurance,
      recordHash: check.record?.recordHash,
      // Re-derivation shows the record is self-consistent, not who issued it;
      // the signatures are what a caller weighs for the second question.
      signatures: check.signatures ?? [],
    };
    // A record that fails re-derivation is an answer, not a transport failure.
    return toolResult(JSON.stringify(body), false, body);
  }

  if (name === 'dvalin_list_scanners') {
    const scanners = await context.deps.listScanners();
    const body = { schemaVersion: 1, scanners };
    return toolResult(JSON.stringify(body), false, body);
  }

  throw new Error(`Unknown tool: ${name}`);
}

async function readAllowedAuditRun(
  runId: string,
  readAuditRecords: typeof readRecords,
  allowed: string[],
): Promise<AuditRecord[] | undefined> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(runId)) return undefined;
  try {
    const records = readAuditRecords(runId);
    const start = records[0];
    if (start?.type === 'run_start' && typeof start.cwd === 'string' && path.isAbsolute(start.cwd)) {
      await resolveAllowedWorkspace(start.cwd, allowed);
      return records;
    }
  } catch {
    // Unreadable and out-of-scope logs have the same public response.
  }
  return undefined;
}

async function resolveAllowedWorkspace(candidate: string, allowed: string[]): Promise<string> {
  let resolved: string;
  try {
    resolved = await realpath(path.resolve(candidate));
  } catch {
    throw new Error(`Workspace does not exist: ${path.resolve(candidate)}`);
  }
  const permitted = allowed.some(root => {
    const relative = path.relative(root, resolved);
    return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
  });
  if (!permitted) throw new Error(`cwd is outside the mcp-serve workspace allowlist: ${resolved}`);
  return resolved;
}

function isRequest(value: unknown): value is JsonRpcRequest {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return record.jsonrpc === '2.0' && typeof record.method === 'string';
}

function requestId(value: unknown): JsonRpcId {
  const id = asRecord(value)?.id;
  return typeof id === 'string' || typeof id === 'number' || id === null ? id : null;
}

function rpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/** `uncommitted` and `staged` are names, not revisions; anything else is a ref. */
function diffScopeOptions(value: string): DiffScopeOptions {
  if (value === 'uncommitted') return {};
  if (value === 'staged') return { staged: true };
  return { ref: value };
}

function toolResult(
  text: string,
  isError = false,
  structuredContent?: Record<string, unknown>,
): { content: Array<{ type: 'text'; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean } {
  return {
    content: [{ type: 'text', text }],
    ...(structuredContent ? { structuredContent } : {}),
    ...(isError ? { isError: true } : {}),
  };
}

function objectOutputSchema(): Record<string, unknown> {
  return { type: 'object', additionalProperties: true };
}

function scanInputSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      cwd: { type: 'string', description: 'Workspace to scan. Defaults to the server workspace.' },
      scanners: {
        type: 'array',
        items: { type: 'string', enum: SCANNER_IDS },
        description: 'Defaults to builtin only, which needs nothing installed. The others are used when on PATH.',
      },
      limit: { type: 'integer', minimum: 1, description: `Maximum findings returned (default ${DEFAULT_FINDING_LIMIT}).` },
      diff: {
        type: 'string',
        description:
          'Narrow the scan to changed lines only — use this after writing code, to see what your edit introduced rather than '
          + "everything already in the repository. Accepts \"uncommitted\" (working tree vs HEAD, including new files), "
          + '"staged" (the git index), or any git revision or range such as "origin/main...HEAD". Omit to scan the whole workspace.',
      },
      timeout_seconds: { type: 'number', exclusiveMinimum: 0 },
      fail_on: {
        type: 'string',
        enum: ['critical', 'high', 'medium', 'low', 'none'],
        description: 'Gate threshold (default: high).',
      },
      include_remediation_prompts: {
        type: 'boolean',
        description: 'Include the per-finding repair prompt. Verbose; off by default.',
      },
    },
    additionalProperties: false,
  };
}

function readAnnotations(openWorld = false): Record<string, boolean> {
  return { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: openWorld };
}

function writeAnnotations(): Record<string, boolean> {
  return { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
}

function stateAnnotations(openWorld = false): Record<string, boolean> {
  return { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: openWorld };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return requireString(value, field);
}

function optionalPermissionMode(value: unknown): UnattendedPermissionMode | undefined {
  if (value === undefined) return undefined;
  if (value === 'plan' || value === 'auto' || value === 'bypass') return value;
  throw new Error('permission_mode must be plan, auto, or bypass');
}

function optionalSecurityThreshold(value: unknown): SecurityThreshold | undefined {
  if (value === undefined) return undefined;
  if (value === 'critical' || value === 'high' || value === 'medium' || value === 'low' || value === 'none') return value;
  throw new Error('fail_on must be critical, high, medium, low, or none');
}

/**
 * Omitted means `builtin` only — the one engine that needs nothing installed,
 * so the default call works on any machine without prior setup.
 */
function optionalScannerIds(value: unknown): DvalinScannerId[] {
  if (value === undefined) return ['builtin'];
  if (!Array.isArray(value)) throw new Error('scanners must be an array');
  const unknown = value.filter(id => !SCANNER_IDS.includes(id as DvalinScannerId));
  if (unknown.length) throw new Error(`Unknown scanner(s): ${unknown.join(', ')}. Choose from ${SCANNER_IDS.join(', ')}.`);
  if (!value.length) throw new Error('scanners must not be empty');
  return [...new Set(value as DvalinScannerId[])];
}

function optionalPositiveNumber(value: unknown, field: string, integer: boolean): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || (integer && !Number.isInteger(value))) {
    throw new Error(`${field} must be a positive ${integer ? 'integer' : 'number'}`);
  }
  return value;
}
