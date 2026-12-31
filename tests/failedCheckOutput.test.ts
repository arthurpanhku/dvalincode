import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactCredentials, redactToolText, REDACTION_PLACEHOLDER } from '../src/core/redactSecrets.js';
import { failedOutputs, runProjectVerification } from '../src/remediation/verify.js';
import { renderFailedCheck, type FailedCheckOutput } from '../src/security/checkOutput.js';
import { reverifyFixRecord } from '../src/security/reverify.js';

/** Split so this file does not itself look like it holds a credential. */
const token = 'ghp_' + 'a1B2c3D4e5'.repeat(4);
const pem = (kind: 'BEGIN' | 'END') => `-----${kind} PRIVATE` + ' KEY-----';

let repo: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
function write(file: string, content: string): void {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), content);
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dvalin-failed-check-')));
});
afterEach(() => {
  delete process.env.DVALIN_TEST_TOKEN;
  rmSync(repo, { recursive: true, force: true });
});

describe('showing what a failed check printed', () => {
  it('cannot be used to give GitHub Actions a command', () => {
    const shown = renderFailedCheck({
      command: 'npm run test',
      exitCode: 1,
      output: '::error::forged\r::stop-commands::x\n##[error]forged\nplain ##[add-mask]x\n\u001b[31mred\u001b[0m',
    });
    for (const line of shown.split(/\r|\n/)) {
      expect(line.trimStart().startsWith('::'), line).toBe(false);
      expect(line).not.toContain('##[');
    }
    expect(shown).toContain('  | red');
    expect(shown).toContain('npm run test (exit 1)');
  });

  it('says so when there was no output, and cuts a line that never ends', () => {
    expect(renderFailedCheck({ command: 'x', exitCode: null, output: ' \n' })).toContain('(it printed nothing)');
    expect(renderFailedCheck({ command: 'x', exitCode: 1, output: 'a'.repeat(9000) }).length).toBeLessThan(700);
  });

  it('replaces credentials by format, by environment value, and when the key header is cut off', () => {
    const env = { MY_DB_PASSWORD: 'hunter2hunter2', SHORT_TOKEN: 'abc', PATH: '/usr/bin/something' };
    const shown = redactCredentials(`${token} hunter2hunter2 abc /usr/bin/something`, env);
    expect(shown).not.toContain(token);
    expect(shown).not.toContain('hunter2');
    // Too short to be a secret, and not one: replacing these would garble the output.
    expect(shown).toContain('abc /usr/bin/something');

    const bearer = 'Bearer ' + 'eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.' + 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const stripeKey = 'sk_live_' + '9a8B7c6D5e4F3g2H1i0J9k8L';
    const npmTok = 'npm_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4';
    const pypiTok = 'pypi-' + 'AgEIcHlwaS5vcmcCJDU0MzIxMDk4LTc2NTQtMzIxMC1hYmNkLWVmMDEyMzQ1Njc4OQ';
    const toolRedacted = redactToolText(
      `Authorization: ${bearer}\nstripe=${stripeKey} npm=${npmTok} pypi=${pypiTok} author=dev@example.com`,
    );
    expect(toolRedacted.text).not.toContain('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c');
    expect(toolRedacted.text).not.toContain(stripeKey);
    expect(toolRedacted.text).not.toContain(npmTok);
    expect(toolRedacted.text).not.toContain(pypiTok);
    expect(toolRedacted.text).toContain('author=dev@example.com');
    expect(toolRedacted.count).toBe(4);
    expect(toolRedacted.text).toContain(REDACTION_PLACEHOLDER);

    const body = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo='.repeat(2);
    const headless = redactCredentials(`${body}\n${body}\n${pem('END')}\ndone`, {});
    expect(headless).not.toContain(body);
    expect(headless).toContain('done');
  });

  it('keeps the end of a long output, with a key that straddles the cut removed whole', async () => {
    const script = [
      "console.log('start-marker');",
      "for (let i = 0; i < 3000; i++) console.log('noise line ' + i);",
      `console.log(${JSON.stringify(pem('BEGIN'))});`,
      "for (let i = 0; i < 50; i++) console.log('c2VjcmV0LWtleS1ib2R5LWxpbmU' + i);",
      `console.log(${JSON.stringify(pem('END'))});`,
      "console.log(process.env.DVALIN_TEST_TOKEN);",
      "console.log('the-reason-it-failed');",
      'process.exitCode = 3;',
    ].join('\n');
    write('check.cjs', script);
    process.env.DVALIN_TEST_TOKEN = 'value-from-the-environment';
    const run = await runProjectVerification({ cwd: repo, commands: ['node check.cjs'] });
    const [failed] = failedOutputs(run);
    expect(failed).toMatchObject({ command: 'node check.cjs', exitCode: 3 });
    expect(failed!.output).toContain('the-reason-it-failed');
    expect(failed!.output).not.toContain('start-marker');
    expect(failed!.output).not.toContain('c2VjcmV0');
    expect(failed!.output).not.toContain('value-from-the-environment');
  });

  it('reaches the person running it and never the report', async () => {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    write('package.json', JSON.stringify({ name: 'x', type: 'module', scripts: { test: 'node check.mjs' } }));
    write('dvalin.security.json', JSON.stringify({ version: 1, scanners: ['builtin'], gate: { severity: 'high', mode: 'new' }, checks: ['test'], reproduce: 'node --test {files}' }));
    write('check.mjs', "console.log('the-reason-it-failed');\nprocess.exitCode = 1;\n");
    write('src/app.js', 'export const run = input => eval(input);\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('branch', 'base');
    write('src/app.js', 'export const run = input => JSON.parse(input);\n');
    write('tests/app.test.js', "import test from 'node:test';\ntest('x', () => { throw new Error('still-exploitable'); });\n");
    git('add', '-A');
    git('commit', '-q', '-m', 'fix');

    const seen: FailedCheckOutput[] = [];
    const report = await reverifyFixRecord({
      declared: { declaredIds: ['dvalin/eval'], executor: 'unknown', origin: 'test', sourceText: '' },
      root: repo,
      base: 'base',
      onFailedCheck: failed => seen.push(failed),
    });
    expect(report.verdict).toBe('failed');
    expect(seen[0]?.output).toContain('the-reason-it-failed');
    expect(JSON.stringify(report)).not.toContain('the-reason-it-failed');
    // The change's own test, which still failed with the fix applied.
    expect(seen.map(failed => failed.output).join('\n')).toContain('still-exploitable');
    expect(JSON.stringify(report)).not.toContain('still-exploitable');
  });
});
