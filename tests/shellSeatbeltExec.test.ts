import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildProcessLaunch,
  buildShellScript,
  resolveHostShell,
  runGovernedExecutable,
  runGovernedProcess,
} from '../src/core/subprocessSandbox.js';
import { resolvePolicy } from '../src/core/policy.js';
import { reproduceFromChange } from '../src/security/changeReproduction.js';

describe('buildShellScript', () => {
  it('passes a full command line through unchanged when there are no args', () => {
    expect(buildShellScript('cd repo && python -m pytest', [], 'linux')).toBe('cd repo && python -m pytest');
    expect(buildShellScript('echo "hello"', [], 'darwin')).toBe('echo "hello"');
  });

  it('appends args as shell-quoted literals', () => {
    expect(buildShellScript('python', ['-c', "print('hi')"], 'linux')).toBe(`python -c 'print('\\''hi'\\'')'`);
    expect(buildShellScript('grep', ['-r', 'a b', '.'], 'darwin')).toBe("grep -r 'a b' .");
    expect(buildShellScript('echo', [''], 'linux')).toBe("echo ''");
  });

  it('uses Windows command-line quoting for cmd.exe', () => {
    expect(buildShellScript('node', ['script.js', 'a b', 'a&b', ''], 'win32'))
      .toBe('node script.js "a b" "a&b" ""');
    expect(buildShellScript('C:\\Program Files\\nodejs\\node.exe', ['--version'], 'win32'))
      .toBe('"C:\\Program Files\\nodejs\\node.exe" --version');
    expect(buildShellScript('echo hello & ver', [], 'win32')).toBe('echo hello & ver');
  });
});

describe('native host shell selection', () => {
  it.each(['linux', 'darwin'] as const)('uses /bin/sh on %s', platform => {
    expect(resolveHostShell(platform)).toEqual({
      executable: '/bin/sh',
      argsBeforeScript: ['-c'],
      kind: 'posix',
    });
  });

  it('uses ComSpec and disables AutoRun hooks on Windows', () => {
    const env = { ComSpec: 'C:\\Windows\\System32\\cmd.exe' };
    expect(resolveHostShell('win32', env)).toEqual({
      executable: env.ComSpec,
      argsBeforeScript: ['/d', '/s', '/c'],
      kind: 'cmd',
    });
  });

  it('falls back to cmd.exe when Windows ComSpec is unavailable', () => {
    expect(resolveHostShell('win32', {})).toMatchObject({ executable: 'cmd.exe', kind: 'cmd' });
  });

  it('builds a Windows launch without referencing /bin/sh', () => {
    expect(buildProcessLaunch(
      'echo hello & ver',
      [],
      'C:\\workspace',
      { allowed: true, sandbox: 'none' },
      'win32',
      { COMSPEC: 'C:\\Windows\\System32\\cmd.exe' },
    )).toEqual({
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', '"echo hello & ver"'],
      windowsVerbatimArguments: true,
    });
  });

  it.each(['linux', 'darwin'] as const)('builds a POSIX launch on %s', platform => {
    expect(buildProcessLaunch(
      'printf',
      ['%s', 'hello world'],
      '/workspace',
      { allowed: true, sandbox: 'none' },
      platform,
      {},
    )).toEqual({
      command: '/bin/sh',
      args: ['-c', "printf %s 'hello world'"],
    });
  });
});

// Regression for the exit-71 bug: a shell command line placed in `command`
// used to be execvp()'d as a single path under sandbox-exec and fail with
// EX_OSERR. Routing through the native host shell must let it run.
describe('runGovernedProcess (real subprocess)', () => {
  let cwd: string;
  const policy = resolvePolicy([]);

  beforeAll(() => {
    cwd = mkdtempSync(path.join(tmpdir(), 'dvalin-shell-'));
  });
  afterAll(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  const run = (command: string, args: string[] = []) =>
    runGovernedProcess({
      command,
      args,
      cwd,
      timeoutMs: 10_000,
      policy,
      toolName: 'shell',
      preferSandboxWhenUnrestricted: true,
    });

  it('runs a command line with shell operators from the command field', async () => {
    const res = await run('echo hello && echo world');
    expect(res.exitCode).toBe(0);
    expect(res.output).toContain('hello');
    expect(res.output).toContain('world');
  });

  it.skipIf(process.platform === 'win32')('runs an absolute-path command with an inline argument', async () => {
    const res = await run('/bin/echo hello');
    expect(res.exitCode).toBe(0);
    expect(res.output.trim()).toBe('hello');
  });

  it('runs the split command + args form and quotes args literally', async () => {
    const res = await run(
      process.execPath,
      ['-e', 'process.stdout.write(process.argv[1])', 'a b'],
    );
    expect(res.exitCode).toBe(0);
    expect(res.output.trim()).toBe('a b');
  });
});

describe('runGovernedExecutable', () => {
  it('passes arguments literally without shell interpretation', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'dvalin-executable-'));
    try {
      const res = await runGovernedExecutable({
        command: process.execPath,
        args: ['-e', 'process.stdout.write(process.argv[1])', 'value; echo injected'],
        cwd,
        timeoutMs: 10_000,
        policy: resolvePolicy([]),
        toolName: 'run_security_suite',
      });
      expect(res.exitCode).toBe(0);
      expect(res.output).toBe('value; echo injected');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

// The temporary directories are writable, so what must stay untouched has to
// live somewhere else: a directory of its own in the home directory.
describe.runIf(process.platform === 'darwin')('file writes by a check on macOS', () => {
  let outside: string;
  let workspace: string;
  let victim: string;
  beforeEach(() => {
    outside = mkdtempSync(path.join(homedir(), '.dvalin-seatbelt-test-'));
    workspace = path.join(outside, 'workspace');
    victim = path.join(outside, 'victim');
    mkdirSync(workspace);
    writeFileSync(victim, 'original');
  });
  afterEach(() => rmSync(outside, { recursive: true, force: true }));

  const check = (command: string, cwd = workspace) => runGovernedProcess({
    command,
    args: [],
    cwd,
    timeoutMs: 10_000,
    policy: resolvePolicy([]),
    toolName: 'dvalin_verify',
    preferSandboxWhenUnrestricted: true,
  });

  it.each([
    ['overwrites', 'echo changed > ../victim'],
    ['deletes', 'rm -f ../victim'],
    ['moves', 'mv ../victim moved'],
    ['changes the mode of', 'chmod 777 ../victim'],
    ['writes through a new symlink to', 'ln -s ../victim link && echo changed > link'],
    ['hard-links and then writes to', 'ln ../victim hard && echo changed > hard'],
  ])('refuses a command that %s a file outside the workspace', async (_name, command) => {
    const result = await check(command);
    expect(result.sandbox).toBe('seatbelt');
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain('Operation not permitted');
    expect(readFileSync(victim, 'utf8')).toBe('original');
  });

  it('refuses to create a file outside the workspace', async () => {
    expect((await check('echo new > ../created')).exitCode).not.toBe(0);
    expect(existsSync(path.join(outside, 'created'))).toBe(false);
  });

  it('allows the workspace, the temporary directories and /dev/null', async () => {
    const result = await check('echo a > made && t=$(mktemp) && echo b > "$t" && rm "$t" && t=$(mktemp /tmp/dvalin.XXXXXX) && rm "$t" && echo c > /dev/null');
    expect(result).toMatchObject({ exitCode: 0, output: '' });
    expect(readFileSync(path.join(workspace, 'made'), 'utf8')).toBe('a\n');
  });

  it('allows a workspace that is reached through a symlink', async () => {
    const link = path.join(outside, 'link');
    symlinkSync(workspace, link);
    expect((await check('echo a > made', link)).exitCode).toBe(0);
  });

  it('gives Go and uv a cache that is writable and gone afterwards', async () => {
    const result = await check('mkdir -p "$GOCACHE" "$UV_CACHE_DIR" && echo a > "$GOCACHE/x" && echo "$GOCACHE"');
    expect(result.exitCode).toBe(0);
    const cache = path.dirname(result.output.trim());
    expect(realpathSync(path.dirname(cache))).toBe(realpathSync(tmpdir()));
    expect(existsSync(cache)).toBe(false);
  });

  // Reproduction runs in a scratch tree whose node_modules is a link back to the
  // repository, and Vite writes its compiled config there.
  describe('through linked dependencies', () => {
    const TEST = `import test from 'node:test';
import assert from 'node:assert';
import { writeFileSync } from 'node:fs';
import { value } from './app.js';
writeFileSync('node_modules/written', 'x');
test('is fixed', () => assert.strictEqual(value, 'fixed'));
`;
    const reproduce = async (dependencies: () => void) => {
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: workspace });
      writeFileSync(path.join(workspace, '.gitignore'), 'node_modules\n');
      writeFileSync(path.join(workspace, 'package.json'), '{"type":"module"}');
      writeFileSync(path.join(workspace, 'dvalin.security.json'), '{"version":1,"reproduce":"node --test {files}"}');
      writeFileSync(path.join(workspace, 'app.js'), "export const value = 'broken';\n");
      git('init', '-q');
      git('add', '-A');
      git('commit', '-q', '-m', 'base');
      dependencies();
      writeFileSync(path.join(workspace, 'app.js'), "export const value = 'fixed';\n");
      writeFileSync(path.join(workspace, 'app.test.js'), TEST);
      vi.stubEnv('DVALINCODE_HOME', path.join(outside, 'home'));
      try {
        return await reproduceFromChange({ root: workspace, baseCommit: 'HEAD', policy: resolvePolicy([]) });
      } finally {
        vi.unstubAllEnvs();
      }
    };

    it('allows writes when they are inside the repository', async () => {
      const result = await reproduce(() => mkdirSync(path.join(workspace, 'node_modules')));
      expect(result).toMatchObject({ status: 'confirmed' });
      expect(existsSync(path.join(workspace, 'node_modules/written'))).toBe(true);
    }, 30_000);

    it('refuses writes when node_modules is a link that leaves it', async () => {
      const elsewhere = path.join(outside, 'elsewhere');
      mkdirSync(elsewhere);
      const result = await reproduce(() => symlinkSync(elsewhere, path.join(workspace, 'node_modules')));
      expect(result.status).toBe('not-confirmed');
      expect(existsSync(path.join(elsewhere, 'written'))).toBe(false);
    }, 30_000);
  });
});

// `EPERM` is the sandbox refusing. Any other outcome, a timeout included, means
// the packet was allowed to leave.
describe.runIf(process.platform === 'darwin')('the network a check on macOS can use', () => {
  let cwd: string;
  beforeEach(() => { cwd = mkdtempSync(path.join(tmpdir(), 'dvalin-net-')); });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  const check = async (script: string, network: 'on' | 'off' = 'on') => {
    writeFileSync(path.join(cwd, 'probe.mjs'), script);
    const result = await runGovernedProcess({
      command: `"${process.execPath}" probe.mjs`,
      args: [],
      cwd,
      timeoutMs: 10_000,
      policy: resolvePolicy([{ network }]),
      toolName: 'dvalin_verify',
      preferSandboxWhenUnrestricted: true,
    });
    expect(result.sandbox).toBe('seatbelt');
    return result.output.trim();
  };
  const serve = (listen: string, connect: string) => `import net from 'node:net';
const say = text => { console.log(text); process.exit(); };
const server = net.createServer(socket => socket.end('hello')).on('error', error => say(error.code));
server.listen({ port: 0${listen} }, () => net.connect(server.address().port, '${connect}')
  .on('data', data => say(String(data))).on('error', error => say(error.code)));`;
  const TCP_OUT = `import net from 'node:net';
const say = text => { console.log(text); process.exit(); };
net.connect(9, '192.0.2.1').on('connect', () => say('left')).on('error', error => say(error.code));
setTimeout(() => say('left'), 1000);`;
  const UDP_OUT = `import dgram from 'node:dgram';
dgram.createSocket('udp4').send('x', 9, '192.0.2.1', error => { console.log(error?.code ?? 'left'); process.exit(); });`;

  it.each([
    ['127.0.0.1', ", host: '127.0.0.1'", '127.0.0.1'],
    ['::1', ", host: '::1'", '::1'],
    ['every address, as most test servers do', '', '127.0.0.1'],
  ])('lets a test reach its own server on %s', async (_name, listen, connect) => {
    expect(await check(serve(listen, connect))).toBe('hello');
  });

  it.each([['TCP', TCP_OUT], ['UDP', UDP_OUT]])('refuses %s to another machine', async (_name, script) => {
    expect(await check(script)).toBe('EPERM');
  });

  const ownSocket = (file: string) => `import net from 'node:net';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
const say = text => { console.log(text); process.exit(); };
mkdirSync(tmpdir() + '/deep');
const file = ${file};
net.createServer(socket => socket.end('hello')).on('error', error => say(error.code))
  .listen(file, () => net.connect(file).on('data', data => say(String(data))).on('error', error => say(error.code)));`;

  it('lets a test use its own unix socket in the temporary directory, which is gone afterwards', async () => {
    expect(await check(ownSocket("tmpdir() + '/s'"))).toBe('hello');
    const used = await check("import { tmpdir } from 'node:os'; console.log(tmpdir());");
    expect(used).toMatch(/^\/private\/tmp\/dvalin-\w+$/);
    expect(existsSync(used)).toBe(false);
  });

  it.each([
    ['in the workspace', "'s'", 'on'],
    ['deeper in the temporary directory', "tmpdir() + '/deep/s'", 'on'],
    ['under network: off', "tmpdir() + '/s'", 'off'],
  ] as const)('refuses a unix socket %s', async (_name, file, network) => {
    const script = network === 'off' ? ownSocket(file).replace("mkdirSync(tmpdir() + '/deep');\n", '') : ownSocket(file);
    expect(await check(script, network)).toBe('EPERM');
  });

  // Each tries to bring another program's socket to where the check may use one.
  it.each([
    ['directly', '', 'theirs/s'],
    ['through a link', 'ln -s "$PWD/theirs/s" "$TMPDIR/x"', '$TMPDIR/x'],
    ['through a hard link', 'ln theirs/s "$TMPDIR/x"', '$TMPDIR/x'],
    ['by moving it', 'mv theirs/s "$TMPDIR/x"', '$TMPDIR/x'],
    ['by moving its directory', 'mv theirs "$TMPDIR/d"', '$TMPDIR/d/s'],
    ['by moving its directory, then the socket up', 'mv theirs "$TMPDIR/d"; mv "$TMPDIR/d/s" "$TMPDIR/x"', '$TMPDIR/x'],
    ['by moving its directory, then linking the socket up', 'mv theirs "$TMPDIR/d"; ln "$TMPDIR/d/s" "$TMPDIR/x"', '$TMPDIR/x'],
    ['by replacing the temporary directory', 'mv "$TMPDIR" gone; rmdir "$TMPDIR"; mv theirs "$TMPDIR"', '$TMPDIR/s'],
  ])("does not let a check reach another program's unix socket %s", async (_name, prepare, socket) => {
    const theirs = path.join(realpathSync(cwd), 'theirs');
    mkdirSync(theirs);
    let reached = false;
    const server = net.createServer(connection => { reached = true; connection.end('secret'); });
    await new Promise<void>(resolve => server.listen(path.join(theirs, 's'), resolve));
    try {
      writeFileSync(path.join(cwd, 'connect.mjs'), "import net from 'node:net';\nnet.connect(process.argv[2]).on('data', data => console.log(String(data))).on('error', error => console.log(error.code));");
      const result = await runGovernedProcess({
        command: `${prepare || 'true'}\n"${process.execPath}" connect.mjs "${socket}"`,
        args: [],
        cwd,
        timeoutMs: 10_000,
        policy: resolvePolicy([]),
        toolName: 'dvalin_verify',
        preferSandboxWhenUnrestricted: true,
      });
      expect(result.sandbox).toBe('seatbelt');
      expect(result.output).not.toContain('secret');
      expect(result.output).toMatch(/EPERM|ENOENT/);
      expect(reached).toBe(false);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('refuses even local ports under network: off', async () => {
    expect(await check(serve(", host: '127.0.0.1'", '127.0.0.1'), 'off')).toBe('EPERM');
  });
});
