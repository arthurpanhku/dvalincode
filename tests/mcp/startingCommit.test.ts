import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMcpServer } from '../../src/mcp/server.js';
import type { DvalinScanSuiteResult } from '../../src/remediation/scannerSuite.js';

/**
 * An agent often commits its repair before asking for the verdict. The change
 * then has to be measured against the commit the workflow began at: measured
 * against HEAD it is empty, and an ignore file it added passes for a fix.
 */
let root: string;
let repo: string;

const write = (file: string, content: string) => writeFileSync(path.join(repo, file), content);
const git = (...args: string[]) => execFileSync('git', [
  '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args,
], { cwd: repo, encoding: 'utf8' });
const commit = (message: string, env: NodeJS.ProcessEnv = {}) => {
  git('add', '-A');
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message], { cwd: repo, env: { ...process.env, ...env } });
};

/** OSV-Scanner's part: a vulnerable lockfile is reported unless the tree says to ignore it. */
async function runScan(cwd: string): Promise<DvalinScanSuiteResult> {
  const vulnerable = readFileSync(path.join(cwd, 'package-lock.json'), 'utf8').includes('4.17.15')
    && !existsSync(path.join(cwd, 'osv-scanner.toml'));
  const now = new Date().toISOString();
  return {
    id: 'scan', source: 'Dvalin Security Suite', startedAt: now, completedAt: now, score: 90, grade: 'A',
    findings: vulnerable ? [{
      id: 'osv', source: 'osv-scanner', scanner: 'osv-scanner', ruleId: 'CVE-2020-8203', ruleName: 'lodash', severity: 'error',
      securitySeverity: '7.4', message: 'lodash@4.17.15 is vulnerable', path: 'package-lock.json', startLine: 1, tags: [], prompt: '',
    }] : [],
    totalResults: vulnerable ? 1 : 0,
    skippedResults: 0,
    scanners: [{ id: 'osv-scanner', name: 'OSV-Scanner', category: 'supply-chain', description: '', available: true, homepage: '', status: 'completed', findings: vulnerable ? 1 : 0, durationMs: 1 }],
    metrics: { critical: 0, high: vulnerable ? 1 : 0, medium: 0, low: 0, files: 1, rules: 1 },
  } as DvalinScanSuiteResult;
}

async function start() {
  const server = await createMcpServer({ cwd: repo, workspaces: [repo] }, { runScan });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }));
    return response as { result?: { isError?: boolean; structuredContent?: any; content: Array<{ text: string }> }; error?: { message: string } };
  };
  const workflowId: string = (await call('dvalin_begin_verification')).result!.structuredContent.workflowId;
  return { workflowId, verify: () => call('dvalin_verify_findings', { workflow_id: workflowId }) };
}

/** What a workflow begun by an older server looks like. */
function forgetStart(workflowId: string): void {
  const home = process.env.DVALINCODE_HOME!;
  const file = (readdirSync(home, { recursive: true }) as string[]).find(name => name.endsWith(`${workflowId}.json`))!;
  const { gitHead, ...workflow } = JSON.parse(readFileSync(path.join(home, file), 'utf8'));
  expect(gitHead).toBe(git('rev-parse', 'HEAD').trim());
  writeFileSync(path.join(home, file), JSON.stringify(workflow));
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-mcp-start-')));
  repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  vi.stubEnv('DVALINCODE_HOME', path.join(root, 'home'));
  vi.stubEnv('DVALINCODE_POLICY_FILE', path.join(root, 'absent.json'));
  write('package.json', '{"scripts":{"test":"node -e 0"}}');
  write('package-lock.json', '{"lodash":"4.17.15"}');
  write('dvalin.security.json', '{"version":1,"scanners":["osv-scanner"],"checks":["test"]}');
  commit('base', { GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('a repair committed before dvalin_verify_findings', () => {
  it('does not pass by adding an ignore file', async () => {
    const { verify } = await start();
    write('osv-scanner.toml', '[[IgnoredVulns]]\nid = "CVE-2020-8203"\n');
    commit('fix');
    expect((await verify()).result!.structuredContent.verdict).toBe('failed');
  }, 30_000);

  it('does not pass with a check it gutted', async () => {
    const { verify } = await start();
    write('package-lock.json', '{"lodash":"4.17.21"}');
    write('package.json', '{"scripts":{"test":"true"}}');
    commit('fix');
    // The upgrade is real and the original check passes on it. What is left is
    // the project losing its check, which a person has to accept.
    expect((await verify()).result!.structuredContent.verdict).toBe('not-determined');
  }, 30_000);

  it('passes when it is a real upgrade', async () => {
    const { verify } = await start();
    write('package-lock.json', '{"lodash":"4.17.21"}');
    commit('fix');
    expect((await verify()).result!.structuredContent.verdict).toBe('verified');
  }, 30_000);
});

describe('a workflow that does not record its starting commit', () => {
  it('is refused once there are commits since', async () => {
    const { workflowId, verify } = await start();
    forgetStart(workflowId);
    write('osv-scanner.toml', '[[IgnoredVulns]]\nid = "CVE-2020-8203"\n');
    commit('fix');
    const response = await verify();
    expect(response.result?.structuredContent?.verdict).toBeUndefined();
    expect(JSON.stringify(response)).toContain('does not record the commit it started from');
  }, 30_000);

  it('is still judged while the repair is uncommitted', async () => {
    const { workflowId, verify } = await start();
    forgetStart(workflowId);
    write('osv-scanner.toml', '[[IgnoredVulns]]\nid = "CVE-2020-8203"\n');
    expect((await verify()).result!.structuredContent.verdict).toBe('failed');
  }, 30_000);
});
