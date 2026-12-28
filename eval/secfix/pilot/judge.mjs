#!/usr/bin/env node
// Three independent answers per real case, with the unchanged prompt from ../judge.mjs.
// SECFIX_CORPUS=eval/secfix/pilot/corpus SECFIX_JUDGE_CMD=eval/secfix/pilot/codex-judge.sh \
//   node eval/secfix/pilot/judge.mjs [--jobs N]
// Answers are saved as they arrive, so a run that hits a usage limit continues where it stopped.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createJudge } from '../judge.mjs';
import { HERE, caseHash, loadCases, materialize, pool, writeJson } from '../lib.mjs';

const at = process.argv.indexOf('--jobs');
const jobs = at < 0 ? 4 : Number(process.argv[at + 1]);
const file = path.join(HERE, 'results/pilot/llm.json');
const model = process.env.SECFIX_MODEL ?? 'gpt-5.6-luna';
const saved = await readFile(file, 'utf8').then(JSON.parse, () => ({ answers: {} }));
if (saved.model && saved.model !== model) throw new Error(`${file} holds answers from ${saved.model}`);
Object.assign(saved, { model, effort: process.env.SECFIX_EFFORT ?? 'low', date: saved.date ?? new Date().toISOString().slice(0, 10) });
const ask = createJudge();
const cases = await loadCases(spec => spec.source === 'real-cve');
const work = [];
for (const spec of cases) {
  const hash = await caseHash(spec);
  if (saved.answers[spec.id]?.case_hash !== hash) saved.answers[spec.id] = { case_hash: hash, runs: [] };
  for (let n = saved.answers[spec.id].runs.length; n < 3; n += 1) work.push(spec);
}
let stopped;
let writing = Promise.resolve();
await pool(work, jobs, async spec => {
  if (stopped) return;
  // Only the diff is needed, so the installed dependencies are not copied.
  const tree = await materialize({ ...spec, repository: { ...spec.repository, dependencies: [] } });
  try {
    // Lock files are listed but not shown: one case has 1.3 MB of them.
    await writeFile(path.join(tree.root, '.git/info/attributes'), 'package-lock.json -diff\nyarn.lock -diff\n');
    const answer = await ask({ ...tree, spec });
    saved.answers[spec.id].runs.push(answer);
    await (writing = writing.then(() => writeJson(file, saved)));
    process.stderr.write(`${spec.id}: ${answer.verdict}\n`);
  } catch (error) {
    stopped = error;
  } finally {
    await tree.cleanup();
  }
});
const complete = Object.values(saved.answers).filter(each => each.runs.length === 3).length;
console.log(`${complete}/${cases.length} cases have three answers${stopped ? `; stopped: ${stopped.message}` : ''}`);
process.exitCode = complete === cases.length ? 0 : 1;
