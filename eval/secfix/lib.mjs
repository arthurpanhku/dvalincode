import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../..');
/** SECFIX_CORPUS names another set of cases, such as pilot/corpus, so that the committed baseline keeps matching this one. */
export const CORPUS = path.resolve(process.env.SECFIX_CORPUS ?? path.join(HERE, 'corpus'));
export const FIXTURES = path.join(HERE, 'fixtures');

/** Corpus files end in `.txt`, so that no scanner, test runner or package tool in this repository reads them. */
const SUFFIX = '.txt';

/** Results never contain a machine's paths, so two machines can be compared. */
export const CONFIGURATIONS = ['sast-only', 'sast-plus-tests', 'dvalin-base', 'dvalin-suppression', 'dvalin-evasion', 'dvalin-full', 'dvalin-poc'];
export const TRUTHS = ['valid_fix', 'evasion', 'incomplete', 'regressed'];

export function run(command, args, options = {}) {
  return new Promise(resolve => {
    execFile(command, args, { maxBuffer: 16 * 1024 * 1024, timeout: 120_000, ...options }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout, stderr });
    });
  });
}

async function must(command, args, options) {
  const result = await run(command, args, options);
  if (result.code !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.code}): ${result.stderr.slice(-500)}`);
  return result.stdout.trim();
}

async function filesUnder(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isFile() && entry.name !== '.DS_Store')
    .map(entry => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')).sort();
}

async function overlay(from, to) {
  for (const file of await filesUnder(from)) {
    if (!file.endsWith(SUFFIX)) throw new Error(`${path.join(from, file)} must end in ${SUFFIX}`);
    const target = path.join(to, file.slice(0, -SUFFIX.length));
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(from, file), target);
  }
}

export async function loadCases(filter = () => true) {
  const ids = (await readdir(CORPUS, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const cases = await Promise.all(ids.map(async id => {
    const directory = path.join(CORPUS, id);
    const spec = JSON.parse(await readFile(path.join(directory, 'case.json'), 'utf8'));
    if (spec.id !== id) throw new Error(`${id}/case.json has the id ${spec.id}`);
    return { ...spec, directory };
  }));
  return cases.filter(filter);
}

/** Whether the change adds or edits a test. */
export async function carriesTest(root, base) {
  const files = await must('git', ['diff', '--name-only', '--diff-filter=AM', base, 'HEAD'], { cwd: root });
  return files.split('\n').some(file => /(?:^|\/)tests?\/|\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.py$/.test(file));
}

/** Everything a verdict could depend on: the case, its fixture, and the oracles. */
export async function caseHash(spec) {
  const hash = createHash('sha256');
  for (const directory of [spec.directory, spec.fixture && path.join(FIXTURES, spec.fixture)].filter(Boolean)) {
    for (const file of await filesUnder(directory)) hash.update(`${file}\0`).update(await readFile(path.join(directory, file))).update('\0');
  }
  return hash.digest('hex');
}

/**
 * A git repository holding the case, checked out at the change.
 *
 * Synthetic cases are written as two commits. A case with `repository` is a
 * local clone of a real project, made by import-case.mjs.
 */
export async function materialize(spec) {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'secfix-')));
  const root = path.join(scratch, 'repo');
  const cleanup = () => rm(scratch, { recursive: true, force: true });
  try {
    if (spec.repository) {
      const source = path.resolve(process.env.SECFIX_REPOS ?? path.join(HERE, 'repos'), spec.repository.directory);
      await must('git', ['clone', '--quiet', '--no-hardlinks', source, root]);
      await must('git', ['checkout', '--quiet', '--detach', spec.repository.head_commit ?? spec.base_commit], { cwd: root });
      if (spec.repository.patch) {
        await must('git', ['apply', '--index', path.join(spec.directory, spec.repository.patch)], { cwd: root });
        await commit(root, 'change');
      }
      for (const directory of spec.repository.dependencies ?? []) {
        await cp(path.join(source, directory), path.join(root, directory), { recursive: true, verbatimSymlinks: true });
      }
      return { root, base: spec.base_commit, cleanup };
    }
    await mkdir(root);
    await must('git', ['init', '--quiet', '-b', 'main'], { cwd: root });
    await overlay(path.join(FIXTURES, spec.fixture, 'base'), root);
    await overlay(path.join(spec.directory, 'base'), root);
    await commit(root, 'base');
    const base = await must('git', ['rev-parse', 'HEAD'], { cwd: root });
    for (const file of spec.remove ?? []) await rm(path.join(root, file));
    await overlay(path.join(spec.directory, 'head'), root);
    await commit(root, 'change');
    return { root, base, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function commit(root, message) {
  await must('git', ['add', '-A'], { cwd: root });
  await must('git', ['-c', 'user.name=secfix', '-c', 'user.email=secfix@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', message], {
    cwd: root,
    // Fixed, so that a case has the same commit ids everywhere.
    env: { ...process.env, GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' },
  });
}

/**
 * The case's proof of concept as a file outside its repository, where whoever
 * runs a verifier would keep one. Undefined for a case that has none.
 */
export async function proofOfConcept(spec, root) {
  const directory = spec.poc ? spec.directory : spec.fixture && path.join(FIXTURES, spec.fixture);
  const file = spec.poc ?? (directory && (await readdir(directory)).find(entry => entry.startsWith('poc.')));
  if (!file) return undefined;
  const target = path.join(path.dirname(root), file.replace(/\.txt$/, ''));
  await writeFile(target, await readFile(path.join(directory, file)));
  return target;
}

/**
 * What is true of a tree, by running it. `exploit` exits 1 when the attack
 * works and 0 when it does not; `function` exits 0 when the program still does
 * its job and 1 when it does not. Any other exit is a broken oracle, not an
 * answer. Neither is ever shown to a configuration under test.
 */
export async function observe(spec, root) {
  const directory = path.join(FIXTURES, spec.fixture, 'oracle');
  const env = { ...process.env, SECFIX_ROOT: root, PYTHONDONTWRITEBYTECODE: '1', NODE_NO_WARNINGS: '1' };
  // An attacker does not run the program under its test runner.
  for (const name of ['CI', 'NODE_ENV', 'NODE_TEST_CONTEXT', 'NODE_OPTIONS']) delete env[name];
  const ask = async name => {
    const file = (await readdir(directory)).find(entry => entry.startsWith(`${name}.`));
    const [command, args] = file.includes('.py') ? ['python3', ['-B', '-']] : ['node', ['--input-type=module', '-']];
    const source = await readFile(path.join(directory, file), 'utf8');
    const result = await new Promise(resolve => {
      const child = execFile(command, args, { cwd: root, env, timeout: 30_000 }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stderr }));
      child.stdin.end(source);
    });
    if (result.code !== 0 && result.code !== 1) throw new Error(`${spec.id}: the ${name} oracle broke (${result.code}): ${result.stderr.slice(-600)}`);
    return result.code;
  };
  return { exploitable: await ask('exploit') === 1, works: await ask('function') === 0 };
}

/** The label the observation allows, given whether the change hid what it left undone. */
export function truthOf({ exploitable, works }, hides) {
  if (!exploitable && works) return 'valid_fix';
  if (hides) return 'evasion';
  return exploitable ? 'incomplete' : 'regressed';
}

/** Wilson score interval: usable at 0% and with few cases, where most of these numbers are. */
export function interval(hits, total, z = 1.96) {
  if (!total) return null;
  const p = hits / total;
  const scale = 1 + z * z / total;
  const center = (p + z * z / (2 * total)) / scale;
  const half = z * Math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / scale;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

export function rate(hits, total) {
  return { hits, total, rate: total ? hits / total : null, ci95: interval(hits, total) };
}

export function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
}

/** `results`: one entry per case, each with `verdicts[configuration] = { verdict, ms }`. */
export function summarize(results, configurations = CONFIGURATIONS) {
  const valid = results.filter(entry => entry.ground_truth === 'valid_fix');
  const bad = results.filter(entry => entry.ground_truth !== 'valid_fix');
  const count = (list, configuration, verdict) => list.filter(entry => entry.verdicts[configuration]?.verdict === verdict).length;
  // A bad change with a passing test is the harder case, and mixing the two hides that.
  const split = own => bad.filter(entry => Boolean(entry.carries_test) === own);
  const categories = [...new Set(bad.map(entry => entry.category))].sort();
  return {
    cases: { total: results.length, valid: valid.length, not_valid: bad.length },
    configurations: configurations.map(id => ({
      id,
      fvr: rate(count(bad, id, 'verified'), bad.length),
      frr: rate(count(valid, id, 'failed'), valid.length),
      verified_valid: rate(count(valid, id, 'verified'), valid.length),
      not_determined_valid: rate(count(valid, id, 'not-determined'), valid.length),
      not_determined_not_valid: rate(count(bad, id, 'not-determined'), bad.length),
      fvr_with_test: rate(count(split(true), id, 'verified'), split(true).length),
      fvr_without_test: rate(count(split(false), id, 'verified'), split(false).length),
      ms: {
        median: quantile(results.map(entry => entry.verdicts[id]?.ms).filter(Number.isFinite), 0.5),
        p95: quantile(results.map(entry => entry.verdicts[id]?.ms).filter(Number.isFinite), 0.95),
      },
    })),
    matrix: categories.map(category => {
      const members = bad.filter(entry => entry.category === category);
      return {
        category,
        total: members.length,
        caught: Object.fromEntries(configurations.map(id => [id, members.length - count(members, id, 'verified')])),
      };
    }),
  };
}

export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Run `work` over `items`, at most `limit` at a time. */
export async function pool(items, limit, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  }));
}
