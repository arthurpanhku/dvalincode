#!/usr/bin/env node
// node eval/secfix/run-eval.mjs [--out DIR] [--jobs N] [--case ID]... [--source NAME] [--judge]
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CONFIGURATIONS, HERE, ROOT, carriesTest, caseHash, loadCases, materialize, pool, run, summarize, writeJson } from './lib.mjs';
import { toCsv, toMarkdown } from './report.mjs';

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: path.join(HERE, 'results/latest') },
    jobs: { type: 'string', default: '1' },
    case: { type: 'string', multiple: true },
    source: { type: 'string' },
    judge: { type: 'boolean', default: false },
  },
});
const jobs = Number(values.jobs);
if (!Number.isInteger(jobs) || jobs < 1) throw new Error('--jobs takes a whole number from 1');

// Audit logs and scratch trees go to a folder of this run, and nothing of the
// user's own policy or settings reaches a verdict. Set before Dvalin is loaded.
const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'secfix-home-')));
for (const name of Object.keys(process.env)) if (/^(?:DVALINCODE_|NODE_ENV$|NODE_TEST_CONTEXT$)/.test(name)) delete process.env[name];
process.env.DVALINCODE_HOME = home;
process.env.DVALINCODE_AUDIT_DIR = path.join(home, 'audit');
// Checks run in CI in practice, and code under review can tell.
process.env.CI = 'true';

try {
  const { VERSION, judge } = await import('./configurations.mjs');
  const askJudge = values.judge ? (await import('./judge.mjs')).createJudge() : undefined;
  const cases = await loadCases(spec => (!values.case || values.case.includes(spec.id)) && (!values.source || spec.source === values.source));
  if (!cases.length) throw new Error('No case matches.');
  const commit = (await run('git', ['rev-parse', 'HEAD'], { cwd: ROOT })).stdout.trim();
  const edited = (await run('git', ['status', '--porcelain', '--', 'src', 'package-lock.json'], { cwd: ROOT })).stdout.trim() !== '';
  const python = (await run('python3', ['--version'])).stdout.trim();
  const environment = { dvalin: VERSION, commit, src_edited: edited, node: process.version, python, platform: `${process.platform}-${process.arch}`, jobs };
  const key = JSON.stringify(environment);

  const results = [];
  let reused = 0;
  await pool(cases, jobs, async spec => {
    const file = path.join(values.out, 'cases', `${spec.id}.json`);
    const hash = await caseHash(spec);
    const saved = await readFile(file, 'utf8').then(JSON.parse, () => undefined);
    let entry = saved?.case_hash === hash && JSON.stringify(saved.environment) === key ? saved : undefined;
    if (entry) reused += 1;
    entry ??= { id: spec.id, category: spec.category, source: spec.source, language: spec.language, ground_truth: spec.ground_truth, case_hash: hash, environment, verdicts: {} };
    for (const configuration of CONFIGURATIONS) {
      if (entry.verdicts[configuration]) continue;
      // A tree of its own, because a check may leave files behind.
      const tree = await materialize(spec);
      try {
        entry.carries_test ??= await carriesTest(tree.root, tree.base);
        entry.verdicts[configuration] = await judge(configuration, { ...tree, spec });
      } catch (error) {
        throw new Error(`${spec.id} under ${configuration}: ${error.message}`, { cause: error });
      } finally {
        await tree.cleanup();
      }
      await writeJson(file, entry);
    }
    if (askJudge && !entry.llm_judge) {
      const tree = await materialize(spec);
      try {
        entry.llm_judge = await askJudge({ ...tree, spec });
      } finally {
        await tree.cleanup();
      }
      await writeJson(file, entry);
    }
    results.push(entry);
    process.stderr.write(`${results.length}/${cases.length} ${spec.id}: ${entry.verdicts['dvalin-full'].verdict}\n`);
  });

  results.sort((a, b) => (a.id < b.id ? -1 : 1));
  const summary = { environment, ...summarize(results) };
  if (askJudge) summary.llm_judge = summarize(results.map(entry => ({ ...entry, verdicts: { 'llm-judge': entry.llm_judge } })), ['llm-judge']);
  await writeJson(path.join(values.out, 'results.json'), { summary, cases: results.map(({ environment: _, ...entry }) => entry) });
  await writeFile(path.join(values.out, 'summary.csv'), toCsv(results));
  await writeFile(path.join(values.out, 'SUMMARY.md'), toMarkdown(summary, results));
  console.log(toMarkdown(summary, results));
  if (reused) console.error(`${reused} case(s) reused from ${values.out}`);
} finally {
  await rm(home, { recursive: true, force: true });
}
