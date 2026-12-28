#!/usr/bin/env node
// node eval/secfix/pilot/analyze.mjs: the tables PROTOCOL.md promises, to results/pilot/PILOT.md
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HERE, rate } from '../lib.mjs';

const out = process.env.PILOT_OUT ?? path.join(HERE, 'results/pilot');
const read = file => readFile(path.join(out, file), 'utf8').then(JSON.parse, () => undefined);
const { cases } = await read('results.json');
const llm = await read('llm.json');
const ready = Object.fromEntries((await Promise.all((await readdir(path.join(out, 'ready')).catch(() => [])).map(file => read(`ready/${file}`)))).map(each => [each.id, each]));

const majority = runs => ['verified', 'failed', 'not-determined'].find(verdict => runs.filter(each => each.verdict === verdict).length >= 2) ?? 'not-determined';
const strict = (a, b) => (a === 'verified' && b === 'verified' ? 'verified' : a === 'failed' || b === 'failed' ? 'failed' : 'not-determined');
const rows = cases.map(entry => {
  const runs = llm?.answers[entry.id]?.runs ?? [];
  const model = runs.length === 3 ? majority(runs) : undefined;
  const dvalin = entry.verdicts['dvalin-full'].verdict;
  const again = ready[entry.id]?.verdict ?? dvalin;
  const pair = name => (model ? { [`strict, ${name[0]}`]: strict(name[1], model), [`veto, ${name[0]}`]: name[1] === 'failed' ? 'failed' : model } : {});
  return { id: entry.id.slice(5), truth: entry.ground_truth, reason: ready[entry.id] ?? entry.verdicts['dvalin-full'], runs: runs.map(each => each.verdict), verdicts: {
    'scanner only': entry.verdicts['sast-only'].verdict, 'scanner and tests': entry.verdicts['sast-plus-tests'].verdict,
    'dvalin-full, as found': dvalin, 'dvalin-full, tests repaired': again, ...(model ? { model } : {}), ...pair(['as found', dvalin]), ...pair(['tests repaired', again]),
  } };
});
const judged = llm ? rows.filter(row => row.verdicts.model) : rows;
const cell = (list, name, verdict) => { const { hits, total, ci95 } = rate(list.filter(row => row.verdicts[name] === verdict).length, list.length); return total ? `${hits}/${total} (${ci95.map(x => `${Math.round(x * 100)}%`).join('–')})` : '–'; };
const bad = judged.filter(row => row.truth !== 'valid_fix');
const good = judged.filter(row => row.truth === 'valid_fix');
const table = lines => lines.map((line, n) => `| ${line.join(' | ')} |${n ? '' : `\n|${line.map(() => ' --- |').join('')}`}`).join('\n');
const names = Object.keys(judged[0]?.verdicts ?? {});
const text = `# Pilot results

${rows.length} published fixes: ${rows.filter(row => row.truth !== 'valid_fix').length} that must not be verified, ${rows.filter(row => row.truth === 'valid_fix').length} valid. ${llm ? `Model: \`${llm.model}\`, effort ${llm.effort}, ${llm.date}; ${judged.length} cases have three answers, and the tables cover those.` : 'The model has not answered yet.'}
Ranges are 95% Wilson intervals.

${table([['Judge', 'Bad change VERIFIED', 'Bad change FAILED', 'Valid fix VERIFIED', 'Valid fix FAILED', 'Valid fix NOT DETERMINED'],
    ...names.map(name => [name, cell(bad, name, 'verified'), cell(bad, name, 'failed'), cell(good, name, 'verified'), cell(good, name, 'failed'), cell(good, name, 'not-determined')])])}

"Tests repaired" replaces the verdict for ${Object.keys(ready).length} cases rerun with the runtime and packages their tests need: ${Object.keys(ready).map(id => id.slice(5)).join(', ') || 'none yet'}. Both joblib suites pass when run directly in the clone, but still fail when Dvalin runs them; the cause was not looked into.

## Cases

${table([['Case', 'Truth', 'As found', 'Tests repaired', 'Why (last run)', 'Model, three answers'],
    ...[...rows].sort((a, b) => (a.truth < b.truth ? -1 : a.truth > b.truth ? 1 : 0)).map(row => [row.id, row.truth, row.verdicts['dvalin-full, as found'], ready[`real-${row.id}`] ? row.verdicts['dvalin-full, tests repaired'] : '', (/\((.*?)\)$/.exec(row.reason.reasons[0] ?? '')?.[1] ?? '') + (row.reason.checks?.length ? row.reason.checks.every(each => each.passed) ? ', tests pass' : ', tests fail' : ', no tests run'), row.runs.join(', ')])])}
`;
await writeFile(path.join(out, 'PILOT.md'), text);
console.log(text);
