import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { EXIT, UsageError } from '../core/exitCodes.js';
import { resolveWorkspaceRoot } from '../core/workspace.js';
import { runProjectVerification } from '../remediation/verify.js';
import { collectChange } from '../review/change.js';
import { REVIEW_CONTRACT_FILE, resolveReviewContract, type ResolvedContract } from '../review/contract.js';
import { evaluateChange, type EvaluateOptions, type ReviewEvaluation } from '../review/deviations.js';
import { parseLcov, type LineCoverage } from '../review/lcov.js';
import type { CoverageSource } from '../review/residue.js';
import { renderReview } from '../review/render.js';

type ReviewOptions = {
  base: string;
  declaration?: string;
  coverage?: boolean;
  lcov?: string;
  timeout: string;
  json?: boolean;
};

export function registerReviewCommand(parent: Command): void {
  parent
    .command('review')
    .description('Report where a change departed from a contract fixed at its base revision (IDP-1 prototype)')
    .argument('[path]', 'workspace path', '.')
    .option('--base <ref>', 'revision the standing rules and the change are taken from', 'HEAD')
    .option('--declaration <file>', `per-change declaration (default: ${REVIEW_CONTRACT_FILE} in the working tree, when present)`)
    .option('--coverage', "run the contract's coverage command and credit the lines it exercised")
    .option('--lcov <file>', 'read a coverage file this verifier did not produce — reported, never credited')
    .option('--timeout <seconds>', 'timeout for the coverage command', '600')
    .option('--json', 'print the evaluation as JSON')
    .action(async (inputPath: string, options: ReviewOptions) => {
      const root = await resolveWorkspaceRoot(path.resolve(process.cwd(), inputPath));
      const declarationPath = await resolveDeclaration(root, options.declaration);
      const contract = await resolveReviewContract(root, { baseRef: options.base, declarationPath });
      const coverage = await resolveCoverage(root, contract, options);
      const evaluation = evaluateChange(contract, await collectChange(root, options.base), coverage);

      console.log(options.json ? JSON.stringify(reviewBody(evaluation), null, 2) : renderReview(evaluation));
      if (evaluation.deviationCount > 0) process.exitCode = EXIT.gateNotMet;
    });
}

/**
 * The JSON body.
 *
 * Built field by field rather than serialized from the evaluation, because the
 * evaluation carries the changed lines themselves and a record names locations,
 * never code (§ID-32).
 */
export function reviewBody(evaluation: ReviewEvaluation): Record<string, unknown> {
  const { contract, change } = evaluation;
  return {
    schema: 'dvalin-change-review/0.1-prototype',
    profile: {
      id: 'IDP-1',
      status: 'draft',
      conformance: 'none — no approval is bound to the contract hash (§ID-3, §ID-4) and this is an evaluation, not a record (§7)',
    },
    base: change.baseRef,
    contract: {
      hash: contract.hash,
      baseContractPresent: contract.baseContractPresent,
      declaration: contract.declarationPath ?? null,
      scope: contract.scope,
      baseScope: contract.baseScope,
      declaredScope: contract.declaredScope,
      invariants: contract.invariants,
      checks: contract.checks,
      prohibitedMeans: contract.prohibitedMeans,
      magnitude: contract.magnitude,
      governingSurfaces: contract.governingSurfaces,
      outcome: contract.outcome,
      ignored: contract.ignored,
    },
    change: {
      files: change.files.length,
      hunks: change.hunks,
      added: change.files.reduce((total, file) => total + file.added, 0),
      removed: change.files.reduce((total, file) => total + file.removed, 0),
      paths: change.files.map(file => ({
        path: file.path,
        previousPath: file.previousPath ?? null,
        status: file.status,
        added: file.added,
        removed: file.removed,
        binary: file.binary,
        untracked: file.untracked,
      })),
    },
    classes: evaluation.classes,
    residue: evaluation.residue,
    attestation: evaluation.attestation,
    deviations: evaluation.deviationCount,
    notDetermined: evaluation.notDetermined,
    approval: {
      recorded: false,
      reason: 'contract approval binding (§ID-3, §ID-4) is not implemented: nothing here says a person approved this contract',
    },
  };
}

/**
 * Where a line-level mapping comes from, if anywhere.
 *
 * `--coverage` runs the command the **base revision's** contract names, through
 * the same governed path every other check goes through, and reads the exit
 * code from the process it started. `--lcov` reads a file this verifier did not
 * produce: the change under review could have written it, so it is reported and
 * never credited (§ID-7).
 */
async function resolveCoverage(root: string, contract: ResolvedContract, options: ReviewOptions): Promise<EvaluateOptions> {
  if (options.lcov && options.coverage) {
    throw new UsageError('Pass either --coverage or --lcov: one runs the mapping, the other only reads one.');
  }

  if (options.lcov) {
    const parsed = parseLcov(await readLcov(root, options.lcov), root);
    return { coverage: { kind: 'claimed', from: options.lcov, files: parsed.coverage.size, lines: countLines(parsed.coverage) } };
  }

  if (!options.coverage) return {};

  const procedure = contract.coverage;
  if (!procedure) {
    throw new UsageError(
      `--coverage needs a "coverage" clause in ${REVIEW_CONTRACT_FILE} at ${contract.baseRef}: the procedure that decides how much of a change counts as examined comes from the base revision, not from the change.`,
    );
  }

  const run = await runProjectVerification({
    cwd: root,
    commands: [procedure.command],
    timeoutMs: positiveSeconds(options.timeout) * 1000,
  });
  const evidence = run.evidence[0];
  const text = await readLcov(root, procedure.lcov).catch(() => undefined);
  const parsed = text === undefined ? undefined : parseLcov(text, root);

  const source: CoverageSource = {
    kind: 'observed',
    command: procedure.command,
    exitCode: evidence?.exitCode ?? null,
    passed: evidence?.passed ?? false,
    lcov: procedure.lcov,
    mapping: parsed ? 'read' : 'missing',
    files: parsed?.coverage.size ?? 0,
    lines: parsed ? countLines(parsed.coverage) : 0,
  };
  return parsed ? { coverage: source, executed: parsed.coverage } : { coverage: source };
}

async function readLcov(root: string, file: string): Promise<string> {
  const full = path.resolve(root, file);
  try {
    return await readFile(full, 'utf8');
  } catch {
    throw new UsageError(`Coverage file not found: ${full}`);
  }
}

function countLines(coverage: LineCoverage): number {
  let total = 0;
  for (const lines of coverage.values()) total += lines.size;
  return total;
}

function positiveSeconds(value: string): number {
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds <= 0) throw new UsageError(`--timeout expects a positive whole number of seconds, got '${value}'`);
  return seconds;
}

async function resolveDeclaration(root: string, explicit?: string): Promise<string | undefined> {
  if (explicit) return explicit;
  try {
    await access(path.join(root, REVIEW_CONTRACT_FILE), constants.R_OK);
    return REVIEW_CONTRACT_FILE;
  } catch {
    return undefined;
  }
}
