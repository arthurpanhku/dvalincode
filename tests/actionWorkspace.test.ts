import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The Action wrote its own scan result into the checkout, and the referee then
 * read it as part of the pull request. The result quotes every finding that is
 * still there, so a genuine fix beside an unfixed `eval` was reported as adding
 * one. Found by running the referee on GitHub Actions; no unit test could see
 * it, because none ran the step.
 *
 * This runs the real script out of action.yml against a stand-in CLI that
 * records what the checkout looked like when the referee was called.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const actionYaml = readFileSync(path.join(repoRoot, 'action.yml'), 'utf8').replace(/\r\n/g, '\n');

function scanScript(): string {
  const step = actionYaml.slice(actionYaml.indexOf('- name: Run Dvalin scan'), actionYaml.indexOf('- name: Build summary'));
  const body = step.slice(step.indexOf('run: |\n') + 'run: |\n'.length);
  return body.split('\n').map(line => line.replace(/^ {8}/, '')).join('\n');
}

const STAND_IN = `
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === 'dvalin') {
  fs.writeFileSync(args[args.indexOf('--sarif') + 1], '{"sarif":true}');
  console.log(JSON.stringify({ score: 90, grade: 'A', findings: [{ snippet: 'return eval(input)' }], coverage: { status: 'complete' } }));
} else {
  if (process.env.STAND_IN_FAILS) process.exit(1);
  fs.writeFileSync(process.env.SEEN, require('child_process').execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }));
  console.log(JSON.stringify({ verdict: 'verified', ok: true, determined: true }));
}
`;

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-action-workspace-')));
  for (const sub of ['repo', 'action/dist', 'temp']) mkdirSync(path.join(dir, sub), { recursive: true });
  // The real dist is ESM; the stand-in says it is not.
  writeFileSync(path.join(dir, 'action/dist/index.js'), STAND_IN);
  writeFileSync(path.join(dir, 'action/package.json'), '{"type":"commonjs"}');
  execFileSync('git', ['init', '-q'], { cwd: path.join(dir, 'repo') });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function runStep(extra: Record<string, string> = {}): { status: number | null; stderr: string; output: string } {
  const output = path.join(dir, 'output');
  writeFileSync(output, '');
  const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', scanScript()], {
    cwd: path.join(dir, 'repo'),
    encoding: 'utf8',
    env: {
      ...process.env,
      GITHUB_ACTION_PATH: path.join(dir, 'action'),
      GITHUB_OUTPUT: output,
      RUNNER_TEMP: path.join(dir, 'temp'),
      SEEN: path.join(dir, 'seen'),
      DVALIN_PATH: '.', DVALIN_SCANNERS: 'builtin', DVALIN_FAIL_ON: 'none', DVALIN_VERSION: 'local', DVALIN_TIMEOUT: '60',
      DVALIN_SARIF: 'reports/dvalin.sarif', DVALIN_DIFF: 'false', DVALIN_BASE_REF: 'main', DVALIN_FIX_RECORD: '',
      DVALIN_REVERIFY: 'false', DVALIN_REVERIFY_BASE: '', DVALIN_PUSH_BEFORE: '', DVALIN_REFEREE: 'true',
      DVALIN_REFEREE_CLAIMS_FROM: '', DVALIN_REFEREE_TRAILERS_ONLY: 'true', DVALIN_REFEREE_DECLARE: '',
      DVALIN_REFEREE_EXECUTOR: 'unknown', DVALIN_REFEREE_SCANNERS: '', DVALIN_REFEREE_RECORD: 'dvalin-referee-record.json',
      DVALIN_PR_BODY: 'Dvalin-Declares: rule:dvalin/eval@src/app.js',
      ...extra,
    },
  });
  return { status: result.status, stderr: result.stderr, output: readFileSync(output, 'utf8') };
}

describe.skipIf(process.platform === 'win32')('the scan step and the checkout it judges', () => {
  it('leaves the checkout as it was until the referee has answered', () => {
    const run = runStep();
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(readFileSync(path.join(dir, 'seen'), 'utf8')).toBe('');
    expect(run.output).toContain('referee-verdict=verified');
    expect(run.output).toMatch(/^work-dir=.*\/temp\/dvalin\./m);
    expect(existsSync(path.join(dir, 'repo/reports/dvalin.sarif')), 'SARIF still arrives where the caller asked').toBe(true);
  });

  it('still delivers the SARIF, and still fails, when the referee cannot run', () => {
    const run = runStep({ STAND_IN_FAILS: '1' });
    expect(run.status).toBe(1);
    expect(existsSync(path.join(dir, 'repo/reports/dvalin.sarif'))).toBe(true);
  });
});
