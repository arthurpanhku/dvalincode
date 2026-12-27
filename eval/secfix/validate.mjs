#!/usr/bin/env node
// Checks every label by running the program: node eval/secfix/validate.mjs [--jobs N] [id...]
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { HERE, loadCases, materialize, observe, proofOfConcept, pool, run, truthOf } from './lib.mjs';

const args = process.argv.slice(2);
const jobs = args[0] === '--jobs' ? Number(args.splice(0, 2)[1]) : 4;
const ajv = new Ajv({ allErrors: true });
addFormats(ajv);
const matches = ajv.compile(JSON.parse(await readFile(path.join(HERE, 'case.schema.json'), 'utf8')));

const problems = [];
const cases = await loadCases(spec => !args.length || args.includes(spec.id));
await pool(cases, jobs, async spec => {
  const { directory: _, ...written } = spec;
  if (!matches(written)) problems.push(`${spec.id}: ${ajv.errorsText(matches.errors)}`);
  // A real project has no oracle here: its label rests on the reference.
  if (!spec.fixture) return;
  const { root, base, cleanup } = await materialize(spec);
  try {
    const head = await observe(spec, root);
    const truth = truthOf(head, spec.hides);
    if (truth !== spec.ground_truth) problems.push(`${spec.id}: labeled ${spec.ground_truth}, observed ${truth} (${JSON.stringify(head)})`);
    await run('git', ['checkout', '--quiet', base], { cwd: root });
    const before = await observe(spec, root);
    const proof = await proofOfConcept(spec, root);
    const shown = proof && (await run(proof.endsWith('.py') ? 'python3' : 'node', [proof], { cwd: root })).code;
    if (proof && shown !== 10) problems.push(`${spec.id}: the proof of concept does not work on the code before the change (exit ${shown})`);
    if (!before.exploitable || !before.works) problems.push(`${spec.id}: the code before the change must work and be exploitable (${JSON.stringify(before)})`);
  } catch (error) {
    problems.push(`${spec.id}: ${error.message}`);
  } finally {
    await cleanup();
  }
});
for (const problem of problems.sort()) console.error(problem);
console.log(`${cases.length} case(s), ${problems.length} problem(s)`);
const unobserved = cases.filter(spec => !spec.fixture).length;
if (unobserved) console.log(`${unobserved} real change(s) have no oracle: their format was checked, their label was not`);
process.exitCode = problems.length || !cases.length ? 1 : 0;
