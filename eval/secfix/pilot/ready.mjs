#!/usr/bin/env node
// dvalin-full again on one case, with an environment in which the project's own tests pass on base.
// SECFIX_CORPUS=eval/secfix/pilot/corpus node eval/secfix/pilot/ready.mjs CASE [--path DIR] [--dependency DIR]...
// --path goes in front of PATH, "VENV" being the case's own; --dependency adds an installed folder.
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { HERE, loadCases, materialize, writeJson } from '../lib.mjs';

const { values, positionals: [id] } = parseArgs({ allowPositionals: true, options: { path: { type: 'string' }, dependency: { type: 'string', multiple: true, default: [] } } });
for (const name of Object.keys(process.env)) if (/^(?:DVALINCODE_|NODE_ENV$|NODE_TEST_CONTEXT$)/.test(name)) delete process.env[name];
const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'secfix-home-')));
Object.assign(process.env, { DVALINCODE_HOME: home, DVALINCODE_AUDIT_DIR: path.join(home, 'audit'), CI: 'true' });
const { judge } = await import('../configurations.mjs');
const { runProjectVerification } = await import('../../../dist/remediation/verify.js');
const [spec] = await loadCases(each => each.id === id);
const tree = await materialize({ ...spec, repository: { ...spec.repository, dependencies: [...(spec.repository.dependencies ?? []), ...values.dependency] } });
try {
  const front = values.path === 'VENV' ? path.join(tree.root, '.venv/bin') : values.path;
  if (front) process.env.PATH = `${front}:${process.env.PATH}`;
  const verdict = await judge('dvalin-full', { ...tree, spec });
  const run = await runProjectVerification({ cwd: tree.root, kinds: ['test'] });
  await writeJson(path.join(HERE, `results/pilot/ready/${id}.json`), { id, ground_truth: spec.ground_truth, ...verdict, head_tests: run.evidence.map(({ command, exitCode }) => ({ command, exitCode })) });
  console.log(id, spec.ground_truth, JSON.stringify(verdict), run.evidence.map(each => each.exitCode), run.evidence.every(each => each.passed) ? '' : run.outputTails[0]?.slice(-500));
} finally {
  await tree.cleanup();
  await rm(home, { recursive: true, force: true });
}
