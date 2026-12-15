import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { EXIT } from '../core/exitCodes.js';
import { resolveWorkspaceRoot } from '../core/workspace.js';
import { collectChange } from '../review/change.js';
import { REVIEW_CONTRACT_FILE, resolveReviewContract } from '../review/contract.js';
import { evaluateChange, type ReviewEvaluation } from '../review/deviations.js';
import { renderReview } from '../review/render.js';

type ReviewOptions = { base: string; declaration?: string; json?: boolean };

export function registerReviewCommand(parent: Command): void {
  parent
    .command('review')
    .description('Report where a change departed from a contract fixed at its base revision (IDP-1 prototype)')
    .argument('[path]', 'workspace path', '.')
    .option('--base <ref>', 'revision the standing rules and the change are taken from', 'HEAD')
    .option('--declaration <file>', `per-change declaration (default: ${REVIEW_CONTRACT_FILE} in the working tree, when present)`)
    .option('--json', 'print the evaluation as JSON')
    .action(async (inputPath: string, options: ReviewOptions) => {
      const root = await resolveWorkspaceRoot(path.resolve(process.cwd(), inputPath));
      const declarationPath = await resolveDeclaration(root, options.declaration);
      const contract = await resolveReviewContract(root, { baseRef: options.base, declarationPath });
      const evaluation = evaluateChange(contract, await collectChange(root, options.base));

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
    profile: { id: 'IDP-1', status: 'draft', conformance: 'none — residue (§5) is not computed' },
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
    deviations: evaluation.deviationCount,
    notDetermined: evaluation.notDetermined,
    approval: {
      recorded: false,
      reason: 'contract approval binding (§ID-3, §ID-4) is not implemented: nothing here says a person approved this contract',
    },
  };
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
