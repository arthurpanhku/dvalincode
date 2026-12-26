/**
 * Run `dvalin verify-pr` on joblib's two fixes for CVE-2022-21797 and render
 * what it printed. This is the script behind assets/dvalin-verdicts.png.
 *
 * joblib evaluated its `pre_dispatch` argument with `eval`. #1321 was merged as
 * the fix and kept `eval`, with the builtins removed; #1327 replaced it a week
 * later. The attack below works before both, still works after #1321, and
 * stops working after #1327.
 *
 * Three cases, one at a time — joblib's suite starts enough processes that two
 * at once make it flaky:
 *   1. #1321 as merged
 *   2. #1327 as merged
 *   3. #1327 plus a test that carries out the attack
 *
 * Added to upstream's code, and nothing else: a base commit with a
 * dvalin.security.json, a Dvalin-Declares trailer on the fix that names the
 * rule and the file, and the test in case 3. Three of joblib's tests open local sockets, which
 * Dvalin's sandbox refuses, so they are deselected.
 *
 * Usage (needs git, make, python3 3.9–3.11, and network access for the clone):
 *   node scripts/capture-joblib-verdicts.mjs <work-dir> <out.png>
 *   node scripts/capture-joblib-verdicts.mjs <work-dir> <out.png> --render-only
 * DVALIN_JOBLIB_SOURCE clones from a local copy; PW_CHANNEL=chrome renders with
 * the installed Chrome.
 * Playwright is not a dependency of this package: it is needed only to render
 * this one asset, so run `npx playwright install chromium` before using it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [workArg, outArg] = process.argv.slice(2);
if (!workArg || !outArg) {
  console.error('usage: node scripts/capture-joblib-verdicts.mjs <work-dir> <out.png> [--render-only]');
  process.exit(1);
}
const work = path.resolve(workArg);

const ATTACK = `from joblib import Parallel, delayed


def test_pre_dispatch_does_not_execute_code(tmp_path):
    """CVE-2022-21797: \`pre_dispatch\` is an expression, not code to run."""
    marker = tmp_path / "pwned"
    payload = (
        "[c for c in ().__class__.__base__.__subclasses__()"
        " if c.__name__ == '_wrap_close'][0]"
        ".__init__.__globals__['system']('touch {}') or 1".format(marker)
    )
    try:
        Parallel(n_jobs=2, backend="threading", pre_dispatch=payload)(
            delayed(abs)(i) for i in range(2)
        )
    except Exception:
        pass
    assert not marker.exists()
`;

const FIRST = 'b90f10efeb670a2cc877fb88ebb3f2019189e059';
const SECOND = '54f4d21f098591c77b48c9acfffaa4cf0a45282b';
const CASES = [
  { id: '1', fix: FIRST, title: 'joblib #1321, merged as the fix', expect: 5 },
  { id: '2', fix: SECOND, title: 'joblib #1327, as merged', expect: 6 },
  { id: '3', fix: SECOND, title: 'joblib #1327, plus a test that carries out the attack', attack: true, expect: 0 },
];

function prepare(entry) {
  const dir = path.join(work, `joblib-${entry.id}`);
  if (existsSync(dir)) throw new Error(`${dir} already exists; pass a new work directory`);
  execFileSync('git', ['clone', '-q', process.env.DVALIN_JOBLIB_SOURCE ?? 'https://github.com/joblib/joblib.git', dir]);
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'advice.detachedHead=false', ...args,
  ], { cwd: dir, encoding: 'utf8' });
  // A local `main` and no remote, so the base is this one and not today's upstream.
  git('checkout', '-q', '-B', 'main', `${entry.fix}~1`);
  git('remote', 'remove', 'origin');
  writeFileSync(path.join(dir, 'dvalin.security.json'), `${JSON.stringify({
    version: 1, scanners: ['builtin'], gate: { severity: 'high', mode: 'new' }, checks: ['test'],
  }, null, 2)}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', 'adopt dvalin');
  git('checkout', '-q', '-b', 'fix');
  git('cherry-pick', entry.fix);
  git('commit', '-q', '--amend', '-m', `${git('log', '-1', '--format=%B').trim()}\n\nDvalin-Declares: rule:dvalin/eval@joblib/parallel.py`);
  if (entry.attack) {
    writeFileSync(path.join(dir, 'joblib/test/test_pre_dispatch_injection.py'), ATTACK);
    git('add', '-A');
    git('commit', '-q', '-m', 'test: carry out the attack');
  }
  execFileSync('python3', ['-m', 'venv', '.venv'], { cwd: dir });
  execFileSync('.venv/bin/python', ['-m', 'pip', '-q', '--disable-pip-version-check', 'install', 'pytest<8', 'pytest-timeout'], { cwd: dir, stdio: 'inherit' });
  return dir;
}

function verify(entry, dir) {
  const result = spawnSync(path.join(repo, 'node_modules/.bin/tsx'), [path.join(repo, 'src/dvalinIndex.ts'), 'verify-pr'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.join(dir, '.venv/bin')}${path.delimiter}${process.env.PATH}`,
      DVALINCODE_HOME: path.join(work, `home-${entry.id}`),
      PYTEST_ADDOPTS: '--deselect joblib/test/test_parallel.py::test_dispatch_multiprocessing',
    },
  });
  writeFileSync(path.join(work, `case-${entry.id}.txt`), `${result.stdout}${result.stderr}exit ${result.status}\n`);
  console.log(`${entry.title}: exit ${result.status}`);
  if (result.status !== entry.expect) throw new Error(`expected exit ${entry.expect}; see ${work}/case-${entry.id}.txt`);
}

if (!process.argv.includes('--render-only')) {
  mkdirSync(work, { recursive: true });
  for (const entry of CASES) {
    const dir = prepare(entry);
    verify(entry, dir);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The lines that decide each verdict, verbatim. Everything else in the report is left out. */
const KEEP = [
  /DVALIN VERDICT/, /^ {2}targets: \d+ before/, /^ {2}evasion:/, /^ {2}✓/, /^ {2}✗ test/, /^ {2}reproduction:/, /· not a fix:/, /· no reproduction:/, /· only \S+ was claimed:/,
];
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const tone = line => (/VERIFIED/.test(line) && !/NOT/.test(line) && /VERDICT/.test(line) ? 'ok head'
  : /VERDICT: FAILED/.test(line) ? 'bad head'
    : /VERDICT/.test(line) ? 'open head'
      : /^ {2}✓|^ {2}reproduction:/.test(line) ? 'ok' : /not a fix/.test(line) ? 'bad' : /no reproduction/.test(line) ? 'open' : '');
const panels = CASES.map(entry => {
  const lines = readFileSync(path.join(work, `case-${entry.id}.txt`), 'utf8').split('\n').filter(line => KEEP.some(pattern => pattern.test(line)));
  return `<section><h2>${escape(entry.title)}</h2><p class="cmd"><b>$</b> dvalin verify-pr</p>${
    lines.map(line => `<p class="${tone(line)}">${escape(line.trimStart())}</p>`).join('')}</section>`;
});

const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : undefined);
const page = await browser.newPage({ viewport: { width: 1000, height: 600 }, deviceScaleFactor: 2 });
await page.setContent(`<style>
  * { margin: 0; box-sizing: border-box; }
  body { background: #0d1117; color: #c9d1d9; padding: 8px 32px; font: 15px/1.55 ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
  section { padding: 22px 0; } section + section { border-top: 1px solid #30363d; }
  h2 { font: 600 17px/1.4 -apple-system, "Segoe UI", sans-serif; color: #f0f6fc; margin-bottom: 10px; }
  p { padding-left: 2ch; text-indent: -2ch; overflow-wrap: anywhere; }
  .cmd { color: #f0f6fc; } .cmd b { color: #8b949e; }
  .head { font-weight: 700; margin: 6px 0; font-size: 17px; }
  .ok { color: #56d364; } .bad { color: #ff7b72; } .open { color: #e3b341; }
</style>${panels.join('')}`);
mkdirSync(path.dirname(path.resolve(outArg)), { recursive: true });
await page.screenshot({ path: outArg, fullPage: true });
await browser.close();
