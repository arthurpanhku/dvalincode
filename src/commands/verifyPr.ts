import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import type { Command } from 'commander';
import { EXIT, UsageError } from '../core/exitCodes.js';
import { printFailedCheck } from '../security/checkOutput.js';
import { resolveWorkspaceRoot } from '../core/workspace.js';
import { parseDvalinScannerIds } from './dvalin.js';
import {
  DECLARED_EXECUTORS,
  normalizeDeclaredIds,
  parseDeclarationTrailers,
  parseDeclaredIds,
} from '../security/refereeClaim.js';
import { resolvePrContext, type PrContext } from '../security/prContext.js';
import { reverifyFixRecord, type ReverificationReport } from '../security/reverify.js';
import { signFixRecord, takeSigningKey } from '../security/fixRecordSignature.js';
import { VERDICT_EXIT, VERDICT_ICON, VERDICT_LABEL, VERDICT_MERGE_ADVICE } from '../security/verdict.js';
import { parseThreshold, positiveInteger, renderReverification } from './security.js';

type VerifyPrOptions = {
  base?: string;
  claimsFrom?: string;
  trailersOnly?: boolean;
  declare: string[];
  executor?: string;
  scanners?: string;
  failOn?: string;
  timeout: string;
  poc: string[];
  record?: string;
  signKey?: string;
  json?: boolean;
};

/**
 * The front door.
 *
 * Everything under `security` answers a question someone already knows to ask:
 * which scanners, which base, which claim, which record. This answers the
 * question people actually arrive with — *an agent says it fixed the
 * vulnerability; can I merge this?* — and finds the rest out for itself.
 *
 * It adds no judgement of its own. Base, claim and executor are discovered and
 * then handed to the same `reverifyFixRecord` that `security referee` calls, so
 * a verdict here and a verdict in CI are the same verdict reached by the same
 * code. What is new is only that nobody had to know what to type.
 */
export function registerVerifyPrCommand(parent: Command): void {
  parent
    .command('verify-pr')
    .description('Judge the change in this checkout: find its base and its claim, re-scan both ends, run the checks, and say whether it is safe to merge')
    .argument('[path]', 'workspace holding the change', '.')
    .option('--base <ref>', 'the revision to measure against; discovered from the pull request, the tracked branch or the default branch when omitted')
    .option('--claims-from <file>', "text the change wrote about itself; defaults to the pull request body, then this branch's commit messages")
    .option('--trailers-only', `read only \`Dvalin-Declares:\` lines from the claim text (the default for anything a person may have written)`)
    .option('--declare <id>', 'an identifier the change claims to repair (<id>, or <id>@<path> for one file), in addition to any found; repeatable', (value: string, previous: string[]) => [...previous, value], [])
    .option('--executor <name>', `who wrote the change: ${DECLARED_EXECUTORS.join(', ')}; discovered from the pull request author when omitted`)
    .option('--scanners <list>', "replace the base policy's scanners")
    .option('--fail-on <severity>', "replace the base policy's regression threshold: critical, high, medium, low, none")
    .option('--timeout <seconds>', 'timeout for each scanner and check', '300')
    .option('--poc <file>', 'a proof of concept that did not come from the change: exit 10 if the attack works, 0 if it does not; repeatable', (value: string, previous: string[]) => [...previous, value], [])
    .option('--record <file>', 'write the Verified Fix Record this run issues')
    .option('--sign-key <file>', 'sign the issued record with this Ed25519 private key (default: DVALIN_SIGNING_KEY / DVALIN_SIGNING_KEY_FILE)')
    .option('--json', 'print the context and the report as JSON')
    .action(async (inputPath: string, options: VerifyPrOptions) => {
      const root = await resolveWorkspaceRoot(path.resolve(process.cwd(), inputPath));
      const resolved = await resolvePrContext(root, {
        base: options.base,
        claimsFrom: options.claimsFrom ? path.resolve(process.cwd(), options.claimsFrom) : undefined,
        trailersOnly: options.trailersOnly,
        executor: options.executor,
      });

      if (!resolved.ok) {
        // Not a verdict and not a crash: the comparison could not be set up.
        // Every one of these is fixed by whoever ran the command, so it is a
        // usage error — and it exits 2 rather than 6 on purpose, because a
        // workflow that tolerates NOT DETERMINED must not silently tolerate a
        // job that has been misconfigured since the day it was added.
        if (options.json) {
          console.log(JSON.stringify({
            schemaVersion: 1,
            verdict: null,
            resolved: false,
            reason: resolved.failure.reason,
            remedy: resolved.failure.remedy,
          }, null, 2));
          process.exitCode = EXIT.usageError;
          return;
        }
        throw new UsageError(`${resolved.failure.reason}\n  → ${resolved.failure.remedy}`);
      }

      const context = resolved.context;
      const fromText = context.claim.trailersOnly
        ? parseDeclarationTrailers(context.claim.text)
        : parseDeclaredIds(context.claim.text);
      // Ids typed on the command line come first: a person naming one is a
      // narrower statement than whatever a body happened to contain.
      const declaredIds = normalizeDeclaredIds([...options.declare, ...fromText]);

      // Resolved before minutes of work, and taken out of the environment
      // before the checks run — the checks are the reviewed change's own code.
      const signingKey = takeSigningKey(options.signKey);
      const report = await reverifyFixRecord({
        onFailedCheck: printFailedCheck,
        declared: {
          declaredIds,
          executor: context.executor,
          origin: describeClaimOrigin(context),
          sourceText: context.claim.text,
        },
        root,
        base: context.base.commit,
        poc: options.poc.map(file => path.resolve(process.cwd(), file)),
        scanners: options.scanners ? parseDvalinScannerIds(options.scanners) : undefined,
        threshold: options.failOn ? parseThreshold(options.failOn) : undefined,
        timeoutMs: positiveInteger(options.timeout, '--timeout') * 1000,
      });
      if (signingKey) report.record = signFixRecord(report.record, signingKey);

      if (options.record) {
        const target = path.resolve(process.cwd(), options.record);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, `${JSON.stringify(report.record, null, 2)}\n`, 'utf8');
        if (!options.json) console.log(`Fix record written to ${target}`);
      }

      if (options.json) {
        console.log(JSON.stringify({
          schemaVersion: 1,
          verdict: report.verdict,
          resolved: true,
          context,
          report,
        }, null, 2));
      } else {
        console.log(renderVerifyPr(context, report));
      }
      process.exitCode = VERDICT_EXIT[report.verdict];
    });
}

/** How the claim is described in the record and the report, origin included. */
/** `main @ 737645e33900`, but not `737645e339… @ 737645e339` when the base was named by sha. */
function describeBase(context: PrContext): string {
  const short = context.base.commit.slice(0, 12);
  return context.base.commit.startsWith(context.base.ref) ? short : `${context.base.ref} @ ${short}`;
}

function describeClaimOrigin(context: PrContext): string {
  return context.claim.trailersOnly
    ? `${context.claim.origin} (Dvalin-Declares trailers only)`
    : context.claim.origin;
}

/**
 * The part a reviewer reads before clicking merge.
 *
 * Headline, recommendation, then what was compared and where each half of that
 * came from — because a verdict against a base nobody checked is a verdict
 * about nothing. The evidence itself is the referee report, unchanged: one
 * renderer, so this cannot drift into saying something the record does not.
 */
export function renderVerifyPr(context: PrContext, report: ReverificationReport): string {
  const lines = [
    `${VERDICT_ICON[report.verdict]} DVALIN VERDICT: ${VERDICT_LABEL[report.verdict]}`,
    `   ${VERDICT_MERGE_ADVICE[report.verdict]}`,
    '',
    `   base: ${describeBase(context)}`
      + `${context.base.mergeBase ? ' (merge base)' : ' (branch tip — no merge base reachable)'}`
      + ` · found via ${context.base.origin}`,
    `   head: ${context.head.branch ? `${context.head.branch} @ ` : ''}${context.head.commit.slice(0, 12)}`,
    `   executor: ${context.executor} (${context.executorOrigin}, recorded and not consulted)`,
    `   claim read from: ${describeClaimOrigin(context)}`,
  ];
  for (const note of context.notes) lines.push(`   · ${note}`);
  lines.push('', renderReverification(report, { advice: false }));
  return lines.join('\n');
}
