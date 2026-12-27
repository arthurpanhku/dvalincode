import { access, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AuditSink } from '../audit/log.js';
import type { ResolvedPolicy } from '../core/policy.js';
import type { CheckKind } from '../core/projectChecks.js';
import { isTestPath } from '../remediation/evasion.js';
import { classifyReproExit, reproCommand, resolveReproRunner } from '../remediation/reproduce.js';
import { runProjectVerification } from '../remediation/verify.js';
import { RUNNABLE_TEST, changedPaths, git, linkDependencies, makeScratch } from './changeReproduction.js';
import type { FailedCheckOutput } from './checkOutput.js';
import { loadSecurityConfig } from './config.js';
import type { FixRecordEvasion, FixRecordReplay } from './fixRecord.js';
import type { SecurityCheckEvidence } from './workflow.js';

/**
 * Run the checks as they were before the change, on the code as it is after it.
 *
 * The checks that run in the workspace are the change's own: its tests, its
 * test configuration, its scripts. A change that breaks something and edits the
 * test that would have said so passes them. So the change's source goes onto the
 * base commit, everything that decides whether a check passes stays as the base
 * had it, and the checks run once more there.
 *
 * It answers in both directions. Checks that fail there and pass on the base
 * alone saw something the change's own no longer show. Tests that still pass
 * there show that deleting or rewriting them hid nothing about this repair.
 *
 * A failure is not proof of a broken repair: a repair may change behavior on
 * purpose and correct the test to match. Only a person can tell the two apart,
 * so the verdict is NOT DETERMINED, never FAILED.
 */
export async function replayBaseChecks(input: {
  root: string;
  baseCommit: string;
  /** Files with a claimed finding. Always the change's version, or the repair itself would be left out. */
  targets: string[];
  /** What the change appears to have weakened; the tests named here are run by themselves too. */
  evasion: readonly Pick<FixRecordEvasion, 'kind' | 'path'>[];
  kinds?: CheckKind[];
  commands?: string[];
  timeoutMs?: number;
  audit?: AuditSink;
  policy?: ResolvedPolicy;
  /** Dependency seam for deterministic tests: stands in for the project's checks. */
  runChecks?: (cwd: string) => Promise<{ evidence: SecurityCheckEvidence[]; outputTails: string[] }>;
}): Promise<{ replay: FixRecordReplay; notes: string[]; failed: FailedCheckOutput[] }> {
  const { root, baseCommit } = input;
  const changed = await changedPaths(root, baseCommit);
  if (!changed.present.length && !changed.deleted.length) return { replay: { kept: [], checks: [] }, notes: [], failed: [] };

  const repoRoot = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
  const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
  const scratch = await makeScratch();
  const trees: string[] = [];
  const checkout = async (name: string) => {
    const tree = path.join(scratch, name);
    trees.push(tree);
    await git(repoRoot, ['worktree', 'add', '--detach', '--quiet', tree, baseCommit]);
    const workspace = path.join(tree, prefix);
    await mkdir(workspace, { recursive: true });
    return { workspace, linked: await linkDependencies(repoRoot, tree) };
  };
  try {
    const { workspace, linked } = await checkout('replay');
    const named = await filesChecksName(workspace, input.commands);
    const targets = new Set(input.targets);
    const fromBase = (file: string) => !targets.has(file) && (isCheckFile(file) || named.has(file));

    const kept: string[] = [];
    for (const file of changed.deleted) {
      if (fromBase(file) || isPackageJson(file)) kept.push(file);
      else await rm(path.join(workspace, file), { force: true });
    }
    for (const file of changed.present) {
      const target = path.join(workspace, file);
      if (isPackageJson(file) && !targets.has(file)) {
        if (await mergePackageJson(path.join(root, file), target)) kept.push(file);
      } else if (fromBase(file)) {
        kept.push(file);
      } else {
        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(path.join(root, file), target);
      }
    }
    kept.sort();
    // Nothing that judges was touched, so this would repeat the checks already run.
    if (!kept.length) return { replay: { kept, checks: [] }, notes: [], failed: [] };

    const project = async (cwd: string, writable: string[]) => input.runChecks
      ? input.runChecks(cwd)
      : runProjectVerification({
          cwd,
          ...(input.commands?.length ? { commands: input.commands } : { kinds: input.kinds }),
          timeoutMs: input.timeoutMs, audit: input.audit, policy: input.policy, alsoWritable: writable,
        });
    const ran = await project(workspace, linked);
    const checks: FixRecordReplay['checks'] = ran.evidence.map(({ kind, command, exitCode, passed }) => ({ kind, command, exitCode, passed }));
    const failed = ran.evidence.flatMap((check, index) => check.passed ? [] : [{ command: check.command, exitCode: check.exitCode, output: ran.outputTails[index] ?? '' }]);

    // Passing checks do not show that a given test ran: a project can hold tests
    // its test command never reaches, or have no command that can be found. So
    // the ones in question run by name.
    const weakened = input.evasion.filter(entry => TEST_SIGNALS.has(entry.kind)).map(entry => entry.path);
    const tested = checks.some(check => check.kind === 'test' || check.kind === 'custom');
    const candidates = [...new Set([...weakened, ...(tested ? [] : kept)])].filter(file => RUNNABLE_TEST.test(file)).sort();
    const tests: string[] = [];
    // A test the change adds has no original.
    for (const file of candidates) if (await access(path.join(workspace, file)).then(() => true, () => false)) tests.push(file);
    const configured = tests.length ? await loadSecurityConfig(workspace).then(value => value.config.reproduce, () => undefined) : undefined;
    const runner = tests.length ? await resolveReproRunner(workspace, { configured }) : undefined;
    const byName = async (cwd: string, writable: string[]) => {
      const command = reproCommand(runner!.template, tests);
      const run = await runProjectVerification({ cwd, commands: [command], timeoutMs: input.timeoutMs, audit: input.audit, policy: input.policy, alsoWritable: writable });
      const exitCode = run.evidence[0]?.exitCode ?? null;
      const output = run.outputTails[0] ?? '';
      return { command, exitCode, output, passed: run.evidence[0]?.passed === true && classifyReproExit(runner!, exitCode, output) === 'passed' };
    };
    if (runner) {
      const { output, ...run } = await byName(workspace, linked);
      checks.push({ kind: 'replay-tests', ...run, tests });
      if (!run.passed) failed.push({ command: run.command, exitCode: run.exitCode, output });
    }

    if (failed.length) {
      // Only now: most replays pass, and a second tree would cost them time for nothing.
      const plain = await checkout('base');
      const base = await project(plain.workspace, plain.linked);
      for (const check of checks.filter(each => !each.passed)) {
        const before = check.kind === 'replay-tests'
          ? await byName(plain.workspace, plain.linked)
          : base.evidence.find(entry => entry.command === check.command);
        if (before) check.before = { exitCode: before.exitCode };
      }
    }
    return { replay: { kept, checks }, notes: describe(kept, checks), failed };
  } finally {
    for (const tree of trees) await git(repoRoot, ['worktree', 'remove', '--force', tree]).catch(() => undefined);
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

const TEST_SIGNALS = new Set<string>(['test-deleted', 'assertions-removed', 'test-skipped']);

/**
 * Files that decide whether a check passes, by name. Dotfiles hold runner and
 * package manager settings (`.mocharc`, `.npmrc`). The Python names are modules
 * an interpreter would import from the project instead of the real ones.
 */
const CHECK_FILE = new RegExp([
  String.raw`(?:^|/)\.(?!(?:github|licenses|changeset|vscode|idea)/)[^/]+(?:/|$)`,
  String.raw`(?:^|/)(?:GNUmakefile|[Mm]akefile|[Jj]ustfile|Rakefile|Taskfile\.ya?ml|noxfile\.py|setup\.cfg|pyproject\.toml|tsconfig[^/]*\.json|conftest\.py)$`,
  String.raw`(?:^|/)(?:pytest|_pytest|unittest|sitecustomize|usercustomize)(?:\.py|/)`,
  String.raw`(?:^|/)(?:jest|vitest|vite|karma|ava|babel|playwright|cypress|wdio)\.(?:config|setup|workspace)\.[^/]+$`,
  String.raw`\.(?:mk|sh|bash|ini)$`,
  String.raw`(?:^|/)node_modules/`,
].join('|'));

function isCheckFile(file: string): boolean {
  return isTestPath(file) || CHECK_FILE.test(file);
}

function isPackageJson(file: string): boolean {
  return /(?:^|\/)package\.json$/.test(file);
}

/** What the code needs from the change's package.json. The rest, scripts and runner settings included, stays the base's. */
const CODE_FIELDS = [
  'dependencies', 'devDependencies', 'peerDependencies', 'peerDependenciesMeta', 'optionalDependencies', 'overrides', 'resolutions', 'pnpm',
  'name', 'version', 'type', 'main', 'module', 'browser', 'exports', 'imports', 'bin', 'engines', 'packageManager', 'workspaces',
];
/** Fields nothing runs, so a change to one alone is not worth another run of the checks. */
const PROSE_FIELDS = ['description', 'keywords', 'homepage', 'bugs', 'license', 'author', 'contributors', 'funding', 'repository', 'files', 'types', 'typings', 'private'];

/** Writes the merged file; true when something of the base's was kept over the change's. */
async function mergePackageJson(from: string, to: string): Promise<boolean> {
  const parse = async (file: string): Promise<Record<string, unknown> | undefined> => {
    try {
      const value: unknown = JSON.parse(await readFile(file, 'utf8'));
      return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
    } catch {
      return undefined;
    }
  };
  const head = await parse(from);
  if (!head) return true;
  const base = await parse(to) ?? {};
  const merged: Record<string, unknown> = { ...base };
  for (const field of CODE_FIELDS) {
    if (head[field] === undefined) delete merged[field];
    else merged[field] = head[field];
  }
  await mkdir(path.dirname(to), { recursive: true });
  await writeFile(to, `${JSON.stringify(merged, null, 2)}\n`);
  const ignored = new Set([...CODE_FIELDS, ...PROSE_FIELDS]);
  return [...new Set([...Object.keys(base), ...Object.keys(head)])]
    .some(field => !ignored.has(field) && JSON.stringify(base[field]) !== JSON.stringify(head[field]));
}

/**
 * Files the base's own check definitions name: `node tools/run-tests.js` in a
 * script, a file a makefile includes. Read from the base, so the change cannot
 * put its own source on the list. What those programs import is not followed,
 * because they import the code under test as well.
 */
async function filesChecksName(workspace: string, commands: string[] = []): Promise<Set<string>> {
  const named = new Set<string>();
  const read = (file: string) => readFile(path.join(workspace, file), 'utf8').catch(() => '');
  const texts = [...commands, await read('Makefile'), await read('GNUmakefile'), await read('makefile')];
  const manifest = await read('package.json');
  try {
    const { scripts } = JSON.parse(manifest) as { scripts?: Record<string, unknown> };
    // The rest, such as `start`, names the program and not what checks it.
    for (const [name, body] of Object.entries(scripts ?? {})) {
      if (typeof body === 'string' && /test|check|lint|build|tsc|verify/i.test(name)) texts.push(body);
    }
  } catch { /* no package.json */ }
  for (let text = texts.pop(); text !== undefined; text = texts.pop()) {
    for (const token of text.split(/[\s"'`;&|()=,<>]+/)) {
      const file = path.posix.normalize(token);
      if (!/[./]/.test(token) || path.posix.isAbsolute(file) || file.startsWith('..')) continue;
      for (const candidate of [file, `${file}.js`, `${file}.mjs`, `${file}.cjs`, `${file}.ts`]) {
        if (named.has(candidate)) continue;
        named.add(candidate);
        if (/\.(?:sh|bash|mk)$/.test(candidate)) texts.push(await read(candidate));
      }
    }
  }
  return named;
}

function describe(kept: string[], checks: FixRecordReplay['checks']): string[] {
  const files = `${kept.slice(0, 5).join(', ')}${kept.length > 5 ? ` and ${kept.length - 5} more` : ''}`;
  if (!checks.length) return [`the change edits what its checks run (${files}), and the base commit has no check to compare with`];
  return checks.map(check => check.passed
    ? `${check.command} also passes on the change's code with ${files} as on the base commit`
    : check.before?.exitCode === 0
      ? `${check.command} passes on the base commit and fails on the change's code when ${files} stay(s) as before. Either the change broke something, or it changes behavior on purpose; a person has to say which`
      : `${check.command} did not pass with ${files} as on the base commit, and was not seen passing before the change either`);
}
