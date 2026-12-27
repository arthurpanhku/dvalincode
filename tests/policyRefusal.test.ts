import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EXIT } from '../src/core/exitCodes.js';
import { createMcpServer } from '../src/mcp/server.js';

/**
 * An unusable org policy stops the run, seen from outside.
 *
 * The schema rejecting a file was already tested, and a run went ahead without
 * the file's limits all the same, because nothing looked at the error. So these
 * run real commands, and check that the project's own code never started.
 */
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(REPO, 'dist', 'index.js');
const FOCUSED_CLI = path.join(REPO, 'dist', 'dvalinIndex.js');
const OLD_POLICY = JSON.stringify({ network: 'off', paths: { deny: ['secrets/**'] } });
const VALID_POLICY = JSON.stringify({ network: 'on' });

const dirs: string[] = [];
let home: string;

beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: REPO, stdio: 'pipe', shell: process.platform === 'win32' });
  home = tempDir();
}, 120_000);
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dvalin-refusal-'));
  dirs.push(dir);
  return dir;
}

function run(args: string[], cwd: string, cli = CLI): { code: number | null; stdout: string; stderr: string } {
  const env = { ...process.env, DVALINCODE_HOME: home, DVALINCODE_POLICY_FILE: path.join(home, 'absent.json') };
  delete (env as NodeJS.ProcessEnv).DVALINCODE_RUNTIME_POLICY_FILE;
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** A repo whose head fixes an eval, whose test leaves a marker when it runs. */
function changeWith(policy: { base: string; head: string }): { dir: string; marker: string } {
  const dir = tempDir();
  const marker = path.join(tempDir(), 'check-ran');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, stdio: 'pipe' });
  const write = (name: string, body: string) => writeFileSync(path.join(dir, name), body);
  git('init', '-q', '-b', 'main');
  write('package.json', '{"name":"x","version":"1.0.0","scripts":{"test":"node check.cjs"}}\n');
  write('check.cjs', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`);
  write('dvalin.security.json', '{"version":1,"scanners":["builtin"],"gate":{"severity":"high","mode":"new"},"checks":["test"]}\n');
  write('app.js', 'export const calc = x => eval(x);\n');
  write('dvalin.policy.json', policy.base);
  git('add', '-A'); git('commit', '-qm', 'base'); git('branch', 'base');
  write('app.js', 'export const calc = x => Number(x);\n');
  write('dvalin.policy.json', policy.head);
  git('add', '-A'); git('commit', '-qm', 'fix');
  return { dir, marker };
}

describe('an org policy that cannot be applied stops the run', () => {
  it('refuses every command that scans or runs checks, and runs none of the project\'s code', () => {
    const { dir, marker } = changeWith({ base: VALID_POLICY, head: OLD_POLICY });
    const commands = [
      ['remediate', '.', '--scanners', 'builtin', '--json'],
      ['security', 'scan', '.', '--no-workflow', '--json'],
      ['verify-pr', '--base', 'base', '--json'],
      ['security', 'referee', '.', '--base', 'base', '--declare', 'rule:dvalin/eval', '--json'],
    ];
    for (const args of commands) {
      const result = run(args, dir);
      expect(result.code, `${args.join(' ')}\n${result.stderr}`).toBe(EXIT.policyViolation);
      expect(result.stderr).toContain('Refusing to run');
      expect(result.stderr).toContain('"paths"');
      // Nothing a pipeline could mistake for a clean result.
      expect(result.stdout, args.join(' ')).toBe('');
    }
    expect(run(['scan', '.', '--no-workflow'], dir, FOCUSED_CLI).code).toBe(EXIT.policyViolation);
    expect(existsSync(marker)).toBe(false);
  }, 60_000);

  it('runs the same commands once the policy is valid, so the refusal is what stopped them', () => {
    const { dir, marker } = changeWith({ base: VALID_POLICY, head: VALID_POLICY });
    expect(run(['remediate', '.', '--scanners', 'builtin', '--json'], dir).code).toBe(EXIT.ok);
    expect(run(['verify-pr', '--base', 'base', '--json'], dir).code).not.toBe(EXIT.policyViolation);
    const referee = run(['security', 'referee', '.', '--base', 'base', '--declare', 'rule:dvalin/eval', '--json'], dir);
    expect(referee.code, referee.stderr).not.toBe(EXIT.policyViolation);
    expect(existsSync(marker)).toBe(true);
  }, 60_000);

  it('names the base revision\'s file when that is the one it cannot apply', () => {
    const { dir, marker } = changeWith({ base: OLD_POLICY, head: VALID_POLICY });
    const result = run(['security', 'referee', '.', '--base', 'base', '--declare', 'rule:dvalin/eval', '--json'], dir);
    expect(result.code).toBe(EXIT.policyViolation);
    expect(result.stderr).toContain('base revision');
    expect(existsSync(marker)).toBe(false);
    // The scan reads only the head, so the change that repairs the policy can still pass its gate.
    expect(run(['remediate', '.', '--scanners', 'builtin', '--json'], dir).code).toBe(EXIT.ok);
  }, 60_000);

  it('reaches an MCP client as an error, not as a scan with no findings', async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, 'dvalin.policy.json'), OLD_POLICY);
    const before = process.env.DVALINCODE_POLICY_FILE;
    process.env.DVALINCODE_POLICY_FILE = path.join(home, 'absent.json');
    try {
      const server = await createMcpServer({ cwd: dir, workspaces: [dir] });
      await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }));
      const response = await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dvalin_scan', arguments: { scanners: ['builtin'] } } })) as any;
      expect(response.result.isError).toBe(true);
      expect(response.result.content[0].text).toContain('Refusing to run');
    } finally {
      if (before === undefined) delete process.env.DVALINCODE_POLICY_FILE;
      else process.env.DVALINCODE_POLICY_FILE = before;
    }
  });
});
