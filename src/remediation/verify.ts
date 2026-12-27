import { realpathSync } from 'node:fs';
import { checkCommand, loadPolicy, type ResolvedPolicy } from '../core/policy.js';
import { stripVTControlCharacters } from 'node:util';
import { redactCredentials } from '../core/redactSecrets.js';
import { FailedTestReader, type FailedTests } from '../security/failedTests.js';
import type { FailedCheckOutput } from '../security/checkOutput.js';
import { runGovernedProcess } from '../core/subprocessSandbox.js';
import { pickProjectCheck, type CheckKind } from '../core/projectChecks.js';
import { sha256 } from '../audit/hash.js';
import type { AuditSink } from '../audit/log.js';
import type { SecurityCheckEvidence } from '../security/workflow.js';

/**
 * Dvalin runs the project's checks itself.
 *
 * Asking the agent that just wrote a patch whether its patch is good is the one
 * question it is least able to answer honestly, and no amount of prompt
 * wording fixes that. Running the commands here means the exit codes in the
 * verification gate are observed, not reported — which is what lets the choice
 * of remediation executor be a question of cost and quality rather than trust.
 */
/** Exported so a caller resolving the same commands cannot drift from this list. */
export const DEFAULT_KINDS: CheckKind[] = ['test', 'typecheck', 'build'];

export type VerificationRun = {
  evidence: SecurityCheckEvidence[];
  /**
   * The last lines each check printed, index-aligned with `evidence`.
   *
   * For feeding a failure back to whoever has to fix it. Never copied into a
   * fix record: a record names commands and exit codes, and check output can
   * carry anything the project prints, credentials included (FV-15).
   */
  outputTails: string[];
  /**
   * The tests each check says failed, index-aligned with `evidence`; `undefined`
   * when that could not be read. For comparing two runs, and like the tails never
   * copied into a record.
   */
  failedTests: Array<FailedTests | undefined>;
  /** Checks that could not be found in this project, so nothing was run for them. */
  skipped: CheckKind[];
};

export type VerifyOptions = {
  cwd: string;
  /** Explicit commands, for projects whose checks cannot be detected. */
  commands?: string[];
  /** Which project checks to look for. Defaults to test, typecheck, build. */
  kinds?: CheckKind[];
  timeoutMs?: number;
  /**
   * Write each executed check into the hash-chained audit log.
   *
   * Without this the exit codes exist only in memory: the verdict is sound but
   * nothing afterwards can show what was run. A Verified Fix Record anchors to
   * the chain, so the chain has to contain the checks.
   */
  audit?: AuditSink;
  /**
   * The org policy to run under, instead of the one in `cwd`. The referee passes
   * the base commit's, since the `cwd` it checks holds the change under review.
   */
  policy?: ResolvedPolicy;
  /** Directories outside `cwd` the macOS sandbox lets the checks write to, such as linked dependencies. */
  alsoWritable?: string[];
  /** The environment the commands run in, instead of this process's. */
  env?: NodeJS.ProcessEnv;
};

export async function runProjectVerification(options: VerifyOptions): Promise<VerificationRun> {
  const timeoutMs = options.timeoutMs ?? 300_000;
  const policy = options.policy ?? loadPolicy(options.cwd).policy;
  const evidence: SecurityCheckEvidence[] = [];
  const outputTails: string[] = [];
  const failedTests: VerificationRun['failedTests'] = [];
  const skipped: CheckKind[] = [];
  const record = (run: CheckRun) => {
    evidence.push(run.evidence);
    outputTails.push(run.tail);
    failedTests.push(run.failed);
  };

  if (options.commands?.length) {
    for (const commandLine of options.commands) {
      record(await runOne('custom', splitCommand(commandLine), options.cwd, policy, timeoutMs, options.audit, options.alsoWritable, options.env));
    }
    return { evidence, outputTails, failedTests, skipped };
  }

  // `kinds: []` is a project saying "run no checks", which is different from
  // not asking. It leads to an unverifiable record, which is the honest result.
  for (const kind of options.kinds ?? DEFAULT_KINDS) {
    const picked = await pickProjectCheck(options.cwd, kind, []);
    if (!picked) {
      skipped.push(kind);
      continue;
    }
    record(await runOne(kind, picked, options.cwd, policy, timeoutMs, options.audit, options.alsoWritable, options.env));
  }
  return { evidence, outputTails, failedTests, skipped };
}

/** The checks of a run that did not pass, with what each printed. */
export function failedOutputs(run: VerificationRun): FailedCheckOutput[] {
  return run.evidence.flatMap((check, index) => check.passed
    ? []
    : [{ command: check.command, exitCode: check.exitCode, output: run.outputTails[index] ?? '' }]);
}

type CheckRun = { evidence: SecurityCheckEvidence; tail: string; failed?: FailedTests };

async function runOne(
  kind: string,
  picked: { command: string; args: string[] },
  cwd: string,
  policy: ResolvedPolicy,
  timeoutMs: number,
  audit?: AuditSink,
  alsoWritable?: string[],
  env?: NodeJS.ProcessEnv,
): Promise<CheckRun> {
  const commandLine = [picked.command, ...picked.args].join(' ');
  try {
    return await execute(kind, picked, commandLine, cwd, policy, timeoutMs, audit, alsoWritable, env);
  } catch (error) {
    // A check that could not be executed did not pass. Letting the throw escape
    // would abandon the remaining checks and lose the verification entirely,
    // when the honest record is simply that this one produced no exit code.
    audit?.append({
      type: 'tool_call',
      tool: 'run_check',
      argsSummary: `${kind}: ${error instanceof Error ? error.message : String(error)}`,
      status: 'error',
      durationMs: 0,
    });
    return { evidence: { kind, command: commandLine, exitCode: null, passed: false }, tail: error instanceof Error ? error.message : String(error) };
  }
}

/** Enough of a failing check's output to act on, not the whole log. */
const TAIL_LINES = 40;

function tailOf(output: string): string {
  // Before the cut: a credential that straddles it would no longer be recognized.
  return redactCredentials(stripVTControlCharacters(output)).trimEnd().split('\n').slice(-TAIL_LINES).join('\n');
}

async function execute(
  kind: string,
  picked: { command: string; args: string[] },
  commandLine: string,
  cwd: string,
  policy: ResolvedPolicy,
  timeoutMs: number,
  audit?: AuditSink,
  alsoWritable?: string[],
  env?: NodeJS.ProcessEnv,
): Promise<CheckRun> {

  // The same gate every other governed command passes. A policy that forbids a
  // command does not get bypassed because the caller is the verifier.
  const decision = checkCommand(policy, commandLine);
  if (!decision.allowed) {
    audit?.append({ type: 'policy_violation', rule: decision.rule ?? 'command denied', tool: 'run_check', target: picked.command });
    return { evidence: { kind, command: commandLine, exitCode: null, passed: false }, tail: `blocked by policy: ${decision.rule ?? 'command denied'}` };
  }

  const startedAt = Date.now();
  const reader = new FailedTestReader([...new Set([realpathSync(cwd), cwd])]);
  const result = await runGovernedProcess({
    command: picked.command,
    args: picked.args,
    cwd,
    timeoutMs,
    policy,
    toolName: 'dvalin_verify',
    alsoWritable,
    env,
    preferSandboxWhenUnrestricted: true,
    keepOutput: 'end',
    onOutput: reader.read,
  });

  // Same shape the tool-layer tap emits for `run_check`, so anything already
  // reading the chain for check evidence keeps working.
  audit?.append({
    type: 'tool_call',
    tool: 'run_check',
    argsSummary: kind,
    status: result.exitCode === 0 && !result.timedOut ? 'ok' : 'error',
    durationMs: Date.now() - startedAt,
  });
  audit?.append({
    type: 'shell_exec',
    command: picked.command,
    argsCount: picked.args.length,
    inputHash: sha256(commandLine),
    exitCode: result.exitCode,
    sandbox: result.sandbox === 'seatbelt' || result.sandbox === 'bwrap' ? result.sandbox : 'none',
  });

  return {
    evidence: {
      kind,
      command: commandLine,
      exitCode: result.exitCode,
      // A timeout is not a pass, whatever the exit code ends up being.
      passed: result.exitCode === 0 && !result.timedOut,
    },
    failed: result.timedOut ? undefined : reader.done(),
    tail: tailOf(`${result.timedOut ? '[timed out]\n' : ''}${result.output ?? ''}`),
  };
}

/**
 * Split a configured command into argv.
 *
 * Deliberately not a shell: a check command is a program and its arguments, and
 * running it through a shell would hand the project's own configuration a way
 * to run something else. Quotes are honoured only so an argument may contain a
 * space — `npm test -- --grep "two words"` — and nothing else about them is
 * interpreted.
 */
export function splitCommand(commandLine: string): { command: string; args: string[] } {
  const parts = commandLine.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  const argv = parts.map(part =>
    (part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))
      ? part.slice(1, -1)
      : part,
  );
  return { command: argv[0] ?? '', args: argv.slice(1) };
}
