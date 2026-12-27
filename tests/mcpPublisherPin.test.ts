import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'scripts', 'install-mcp-publisher.sh');
const workflows = path.join(repoRoot, '.github', 'workflows');

describe('the tool that publishes to the MCP registry', () => {
  it('is installed by the pinning script wherever it is used', () => {
    const using = readdirSync(workflows)
      .map(name => readFileSync(path.join(workflows, name), 'utf8'))
      .filter(text => text.includes('./mcp-publisher'));
    expect(using).toHaveLength(2);
    for (const text of using) expect(text).toContain('run: bash scripts/install-mcp-publisher.sh');
  });

  it('no workflow downloads whatever upstream released last', () => {
    for (const name of readdirSync(workflows)) {
      expect(readFileSync(path.join(workflows, name), 'utf8'), name).not.toContain('releases/latest/download');
    }
  });
});

describe.skipIf(process.platform === 'win32')('install-mcp-publisher.sh', () => {
  let dir: string;
  let archive: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'dvalin-mcp-publisher-'));
    archive = path.join(dir, 'served.tar.gz');
    mkdirSync(path.join(dir, 'bin'));
    writeFileSync(path.join(dir, 'mcp-publisher'), 'stand-in');
    expect(spawnSync('tar', ['czf', archive, '-C', dir, 'mcp-publisher']).status).toBe(0);
    rmSync(path.join(dir, 'mcp-publisher'));
    // Stands in for the download: writes the archive above to curl's -o.
    stub('curl', 'while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done; cp "$SERVED" "$out"');
    stub('uname', '[ "$1" = -s ] && echo Linux || echo "${MACHINE:-x86_64}"');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const stub = (name: string, body: string) => {
    const file = path.join(dir, 'bin', name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  };
  const install = (env: Record<string, string> = {}) => spawnSync('bash', [script], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ...env, SERVED: archive, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}` },
  });

  it('unpacks nothing when the download is not the pinned file', () => {
    const result = install();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('does not match its pinned hash');
    expect(existsSync(path.join(dir, 'mcp-publisher'))).toBe(false);
  });

  it('unpacks a download that matches', () => {
    stub('sha256sum', 'cat > /dev/null');
    expect(install()).toMatchObject({ status: 0 });
    expect(readFileSync(path.join(dir, 'mcp-publisher'), 'utf8')).toBe('stand-in');
  });

  it('refuses a platform it has no hash for', () => {
    const result = install({ MACHINE: 'aarch64' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Linux/aarch64');
  });
});
