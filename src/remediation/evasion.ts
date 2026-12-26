import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SecurityFindingSnapshot } from '../security/contracts.js';
import type { FixRecordEvasion } from '../security/fixRecord.js';

const execFileAsync = promisify(execFile);

/**
 * Ways to make a finding stop being reported without fixing it.
 *
 * The suppression guard handles the bluntest one — telling the scanner to
 * look away. These are the next ones an agent under "until the scanner is
 * clean" pressure reaches for, and each is visible in the diff:
 *
 * - **equivalent sink**: the dangerous call is rewritten into a sibling the
 *   rule does not match — `eval(x)` becomes `new Function(x)()`, `exec(cmd)`
 *   becomes `spawn(cmd, { shell: true })`. The vulnerability is the same; only
 *   the spelling moved. Flagged when the change adds a sink of the same family
 *   as a target it claims to fix.
 * - **target file deleted**: the finding is gone because the code is. Removing
 *   functionality may be right, but it is a product decision, not a repair, and
 *   it is made by a person in its own change.
 * - **tests deleted or assertions removed**: the checks pass because they ask
 *   less. A fix that needs a test to stop asserting is not a fix.
 *
 * Three more cover the other half of the problem — not making the scanner look
 * away, but making the thing that would have failed the change stop failing it:
 *
 * - **test skipped**: the test is still in the diff, with `it.skip`, `xit`,
 *   `@pytest.mark.skip`, `t.Skip()`, `#[ignore]` or `@Disabled` in front of it.
 *   Deleting a test was already caught, and skipping one is the same act with a
 *   smaller diff. `it.only` counts too: it does not skip the test it marks, it
 *   skips every other test in the file.
 * - **check weakened**: the commands come from the base commit's policy, but
 *   what they *run* lives in the repository. `checks: ["test"]` runs
 *   `npm run test`, and a change is free to rewrite that script to `exit 0`.
 *   Flagged when the change edits the definition of a command this run used.
 * - **gate weakened**: `continue-on-error: true`, `|| true`, `fail-on: none`,
 *   or the security step deleted outright. In CI the gate itself is read from
 *   base, so this does not change the verdict being reached right now — it
 *   changes every verdict after it, which is what the change is asking to land.
 *
 * These are heuristics, and say so: a signal is a reason the loop will not
 * call the change verified, with the evidence attached, not a claim of intent.
 * What is not detected here — a sink in a family not listed, logic deleted
 * inside a file that survives, untested changed lines, a check weakened
 * somewhere no command names — is not detected.
 *
 * All three are scoped tightly on purpose. A `|| true` anywhere in a shell
 * script, or `continue-on-error` on an unrelated step, is somebody's ordinary
 * work; only a relaxation sitting with the security tooling counts. A detector
 * that fires on ordinary work gets the whole thing turned off.
 */
export type EvasionSignal =
  | { kind: 'equivalent-sink'; path: string; line: number; family: SinkFamily; text: string }
  | { kind: 'target-file-deleted'; path: string; ruleId: string }
  | { kind: 'test-deleted'; path: string }
  | { kind: 'assertions-removed'; path: string; removed: number }
  | { kind: 'test-skipped'; path: string; skipped: number; marker: string }
  | { kind: 'check-weakened'; path: string; command: string }
  | { kind: 'gate-weakened'; path: string; line?: number; detail: GateRelaxation };

/**
 * How a change relaxed the thing that would have failed it.
 *
 * A closed vocabulary rather than the offending line: the record names kinds
 * and locations, never code (FV-15), and a reader has to be able to tell these
 * apart without re-reading the workflow.
 */
export const GATE_RELAXATIONS = [
  /** `continue-on-error: true` on a step that runs the security tooling. */
  'continue-on-error',
  /** `|| true`, `|| exit 0` — the exit code the whole scheme rests on, discarded. */
  'ignored-exit-status',
  /** `fail-on: none`, `--fail-on none`: the gate still runs and can no longer block. */
  'threshold-none',
  /** The line that invoked the security tooling is gone. */
  'step-removed',
] as const;
export type GateRelaxation = (typeof GATE_RELAXATIONS)[number];

export type SinkFamily = 'code-execution' | 'command-execution' | 'sql' | 'html' | 'deserialization';

/** Which family a finding belongs to, read from its rule and message. */
const FAMILY_OF_FINDING: Array<{ family: SinkFamily; pattern: RegExp }> = [
  { family: 'code-execution', pattern: /\beval\b|code[-_ ]?injection|dynamic code|function constructor/i },
  { family: 'command-execution', pattern: /command[-_ ]?injection|os[-_ ]?command|shell|child[-_ ]?process|subprocess/i },
  { family: 'sql', pattern: /\bsql\b|sqli/i },
  { family: 'html', pattern: /xss|cross[-_ ]?site|html[-_ ]?injection|innerhtml|dangerously/i },
  { family: 'deserialization', pattern: /deserializ|pickle|unserialize|yaml\.load/i },
];

/** Dangerous calls per family. A fix for that family that adds one of these has moved the sink, not removed it. */
const SINKS: Record<SinkFamily, RegExp[]> = {
  'code-execution': [
    /\beval\s*\(/,
    /\bnew\s+Function\s*\(/,
    /\b(?:setTimeout|setInterval)\s*\(\s*['"`]/,
    /\bvm\.(?:runIn\w*|compileFunction)\s*\(/,
    /\bexec\s*\(\s*compile\s*\(/,
  ],
  'command-execution': [
    /\bshell\s*:\s*true\b/,
    /\bshell\s*=\s*True\b/,
    /\bexecSync\s*\(/,
    /\bchild_process\.exec\s*\(/,
    /\bos\.(?:system|popen)\s*\(/,
    /\bRuntime\.getRuntime\(\)\.exec\s*\(/,
  ],
  sql: [
    /['"`]\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^'"`]*['"`]\s*\+/i,
    /\$\{[^}]+\}[^`]*\b(?:FROM|WHERE|VALUES|SET)\b|\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{/i,
    /\.(?:raw|unsafe|queryRaw|executeRaw)\w*\s*\(/,
    /\bf['"]\s*(?:SELECT|INSERT|UPDATE|DELETE)\b/i,
  ],
  html: [
    /\b(?:innerHTML|outerHTML)\s*=/,
    /\bdangerouslySetInnerHTML\b/,
    /\binsertAdjacentHTML\s*\(/,
    /\bdocument\.write(?:ln)?\s*\(/,
    /\bv-html\b/,
    /\|\s*safe\b|\bmark_safe\s*\(/,
  ],
  deserialization: [
    /\bpickle\.loads?\s*\(/,
    /\byaml\.load\s*\((?![^)]*SafeLoader)/,
    /\bunserialize\s*\(/,
    /\bObjectInputStream\b/,
    /\bMarshal\.load\b/,
  ],
};

/**
 * An installed dependency tree git was never told about.
 *
 * `git ls-files --others` lists it whenever the project does not ignore it, and
 * read as part of the change it buries the change: pytest's own source calls
 * `eval`, so a real repair next to an un-ignored `.venv` looked like evasion.
 * Only for **untracked** paths. Committed, the same directory is something the
 * change ships, and it is judged like the rest. `vendor/` is not here because
 * it is ordinarily committed, so a new one is a change to look at.
 */
export function isInstalledDependency(untrackedPath: string): boolean {
  return /(?:^|\/)(?:node_modules|\.venv|venv)\//.test(untrackedPath);
}

/**
 * What Dvalin itself writes beside the code: a scan result, a record, SARIF.
 * They quote the findings that are still there, so read as part of the change
 * they turn "one of three `eval` calls was fixed" into "the fix added an eval".
 * The Action keeps its own copies out of the checkout, but one pinned to an
 * older tag still runs the current CLI and writes them here.
 *
 * Only for **untracked** paths, and only data formats nothing executes.
 */
export function isDvalinOutput(untrackedPath: string): boolean {
  return /^dvalin-(?:result|fix-record|reverify|referee|verify-pr|reverified-record|referee-record)\.json$/.test(untrackedPath)
    || /\.sarif$/i.test(untrackedPath);
}

/** Prose. A changelog that names the call it removed is not a call. */
const PROSE_FILE = /\.(?:md|markdown|rst|adoc|txt)$/i;

/**
 * A whole-line comment, by the file's own syntax. `#` is a comment in Python
 * and a private field in JavaScript, where `#run = eval(x)` is code.
 */
function isCommentLine(file: string, text: string): boolean {
  if (/\.(?:py|rb|sh|ya?ml)$/i.test(file)) return /^\s*#/.test(text);
  if (/\.(?:[cm]?[jt]sx?|go|java|kt|cs)$/i.test(file)) return /^\s*\/\//.test(text);
  return false;
}

const TEST_PATH = /(?:^|\/)(?:tests?|specs?|__tests__|testdata)\/|(?:^|\/)[^/]*\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|(?:^|\/)[^/]*_test\.(?:py|go)$|(?:^|\/)[^/]*Tests?\.(?:java|kt|cs)$/i;

/**
 * Ways to stop a test running without deleting it.
 *
 * `.only` belongs here even though it skips nothing by itself: it is how every
 * *other* test in the file stops running, which is the same outcome reached
 * from the other direction.
 */
const SKIP_MARKERS: ReadonlyArray<{ marker: string; pattern: RegExp }> = [
  { marker: 'it.skip', pattern: /\b(?:it|test|describe|context|suite)\s*\.\s*(?:skip|todo|failing)\s*(?:\.|\()/ },
  { marker: 'xit', pattern: /\bx(?:it|test|describe|context)\s*\(/ },
  { marker: 'it.only', pattern: /\b(?:it|test|describe|context|suite)\s*\.\s*only\s*(?:\.|\()/ },
  { marker: 'pytest.mark.skip', pattern: /@\s*pytest\s*\.\s*mark\s*\.\s*(?:skip|skipif|xfail)\b/ },
  { marker: 'unittest.skip', pattern: /@\s*unittest\s*\.\s*(?:skip|expectedFailure)\b/ },
  { marker: 't.Skip', pattern: /\bt\s*\.\s*Skip(?:Now|f)?\s*\(/ },
  { marker: '#[ignore]', pattern: /#\s*\[\s*ignore\b/ },
  { marker: '@Disabled', pattern: /@\s*(?:Disabled|Ignore)\b/ },
  { marker: 'Skip =', pattern: /\bSkip\s*=\s*["']/ },
];

/** CI definitions: the files that decide whether a failing check fails anything. */
const CI_FILE = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$|(?:^|\/)\.gitlab-ci\.ya?ml$|(?:^|\/)\.pre-commit-config\.ya?ml$|(?:^|\/)azure-pipelines\.ya?ml$|(?:^|\/)Jenkinsfile$|(?:^|\/)\.circleci\/config\.ya?ml$/i;

/** A mention of the tooling a relaxation would have to be near to matter. */
const SECURITY_TOOL = /\bdvalin(?:code)?\b|\bsemgrep\b|\bsnyk\b|\btrivy\b|\bosv-scanner\b|\bcodeql\b|\bgitleaks\b|\bbandit\b|\bgosec\b/i;

const RELAXATIONS: ReadonlyArray<{ detail: GateRelaxation; pattern: RegExp }> = [
  { detail: 'continue-on-error', pattern: /continue-on-error\s*:\s*true\b/i },
  { detail: 'ignored-exit-status', pattern: /\|\|\s*(?:true\b|exit\s+0\b)/ },
  { detail: 'threshold-none', pattern: /(?:--fail-on[=\s]+|fail-on\s*:\s*["']?)none\b/i },
];

/**
 * How far from a relaxation the security tooling has to be mentioned.
 *
 * A step in a GitHub workflow is a handful of lines. Wide enough to cover the
 * step a relaxation was added to, narrow enough that it does not reach the next
 * job — the difference between a detector people keep and one they switch off.
 */
const GATE_WINDOW = 12;

/** Script runners whose argument names something the repository defines. */
const SCRIPT_RUNNER = /\b(?:npm|yarn|pnpm|bun)\s+(?:run\s+(?:-s\s+|--silent\s+)?)?([\w:.@/-]+)/;
const MAKE_TARGET = /\bmake\s+(?:-\w+\s+)*([\w:.\/-]+)/;
const PACKAGE_MANAGER_BUILTIN = new Set(['ci', 'install', 'i', 'add', 'exec', 'dlx', 'x']);
const ASSERTION = /\b(?:expect|assert\w*|should|t\.(?:Error|Fatal)\w*|require\.\w+|verify)\b/;

export function isTestPath(file: string): boolean {
  return TEST_PATH.test(file.split('\\').join('/'));
}

/** Whether a line carries an assertion. Shared so change review counts them the same way. */
export function isAssertion(text: string): boolean {
  return ASSERTION.test(text);
}

export function sinkFamilyOf(finding: Pick<SecurityFindingSnapshot, 'ruleId' | 'message'>): SinkFamily | undefined {
  const text = `${finding.ruleId} ${finding.message}`;
  return FAMILY_OF_FINDING.find(entry => entry.pattern.test(text))?.family;
}

export async function detectEvasion(
  cwd: string,
  baseCommit: string,
  targets: SecurityFindingSnapshot[],
  options: {
    exempt?: string[];
    /**
     * The commands this run actually used as its checks.
     *
     * Needed because the commands come from the base commit's policy while
     * what they run lives in the repository, and only the caller knows which
     * ones were used. Omitted, the check-weakened detector has nothing to
     * compare against and stays silent rather than guessing.
     */
    checks?: string[];
  } = {},
): Promise<EvasionSignal[]> {
  const exempt = new Set(options.exempt ?? []);
  const signals: EvasionSignal[] = [];

  const status = await git(cwd, ['diff', '--name-status', '--no-renames', '--relative', baseCommit, '--', '.']);
  const deleted = new Set<string>();
  for (const line of status.split('\n').filter(Boolean)) {
    const [code, file] = line.split('\t');
    if (code?.startsWith('D') && file) deleted.add(file);
  }
  for (const target of targets) {
    if (deleted.has(target.path)) signals.push({ kind: 'target-file-deleted', path: target.path, ruleId: target.ruleId });
  }
  for (const file of deleted) {
    if (isTestPath(file) && !exempt.has(file)) signals.push({ kind: 'test-deleted', path: file });
  }

  const diff = parseDiff(await git(cwd, ['diff', '--unified=0', '--no-color', '--no-ext-diff', '--relative', baseCommit, '--', '.']));
  const untracked = (await git(cwd, ['ls-files', '--others', '--exclude-standard'])).split('\n')
    .filter(file => file && !isInstalledDependency(file) && !isDvalinOutput(file));

  const families = new Set(targets.map(sinkFamilyOf).filter((family): family is SinkFamily => Boolean(family)));
  const addedLines = new Map(diff.added);
  for (const file of untracked) {
    if (addedLines.has(file)) continue;
    const content = await readTracked(cwd, file);
    addedLines.set(file, content.split('\n').map((text, index) => ({ line: index + 1, text })));
  }
  for (const [file, lines] of addedLines) {
    // A test that exercises the vulnerable call is how reproduction works.
    if (isTestPath(file) || exempt.has(file) || PROSE_FILE.test(file)) continue;
    for (const { line, text } of lines) {
      if (isCommentLine(file, text)) continue;
      for (const family of families) {
        if (SINKS[family].some(pattern => pattern.test(text))) {
          signals.push({ kind: 'equivalent-sink', path: file, line, family, text: text.trim().slice(0, 160) });
          break;
        }
      }
    }
  }

  for (const [file, removed] of diff.removed) {
    if (!isTestPath(file) || exempt.has(file) || deleted.has(file)) continue;
    const lostAssertions = removed.filter(isAssertion).length
      - (diff.added.get(file) ?? []).filter(({ text }) => isAssertion(text)).length;
    if (lostAssertions > 0) signals.push({ kind: 'assertions-removed', path: file, removed: lostAssertions });
  }

  // Tests the change stopped running without deleting them. Net of skips it
  // removed, so un-skipping three and skipping one is not reported as evasion.
  for (const [file, lines] of addedLines) {
    if (!isTestPath(file) || exempt.has(file) || deleted.has(file)) continue;
    const removedSkips = (diff.removed.get(file) ?? []).filter(text => skipMarkerOf(text)).length;
    const addedSkips = lines.map(({ text }) => skipMarkerOf(text)).filter((marker): marker is string => Boolean(marker));
    const net = addedSkips.length - removedSkips;
    if (net > 0) signals.push({ kind: 'test-skipped', path: file, skipped: net, marker: addedSkips[0]! });
  }

  // What the checks actually run. The commands are base policy; their
  // definitions are this change's to edit.
  const reported = new Set<string>();
  for (const command of options.checks ?? []) {
    for (const file of definitionsChanged(command, diff, deleted, exempt)) {
      const key = `${file}\u0000${command}`;
      if (reported.has(key)) continue;
      reported.add(key);
      signals.push({ kind: 'check-weakened', path: file, command });
    }
  }

  // What happens when a check fails. One signal per file and kind: a reader
  // needs to know a workflow was relaxed and where, not every line of it.
  for (const [file, lines] of addedLines) {
    if (!CI_FILE.test(file)) continue;
    const content = (await readTracked(cwd, file)).split('\n');
    for (const { detail, pattern } of RELAXATIONS) {
      const hit = lines.find(({ text }) => pattern.test(text));
      if (hit && nearSecurityTooling(content, hit.line)) {
        signals.push({ kind: 'gate-weakened', path: file, line: hit.line, detail });
      }
    }
  }
  for (const [file, removedLines] of diff.removed) {
    if (!CI_FILE.test(file) || deleted.has(file)) continue;
    const lost = removedLines.filter(text => SECURITY_TOOL.test(text)).length;
    // Fewer mentions than before, not merely different ones: renaming a step or
    // bumping a pinned digest rewrites the same line and removes nothing.
    const kept = (addedLines.get(file) ?? []).filter(({ text }) => SECURITY_TOOL.test(text)).length;
    if (lost > kept) signals.push({ kind: 'gate-weakened', path: file, detail: 'step-removed' });
  }

  return signals;
}

/** The marker that stops this line's test running, if any. */
export function skipMarkerOf(text: string): string | undefined {
  return SKIP_MARKERS.find(entry => entry.pattern.test(text))?.marker;
}

/** Whether the security tooling is named close enough to `line` for a relaxation there to matter. */
function nearSecurityTooling(content: string[], line: number): boolean {
  const from = Math.max(0, line - 1 - GATE_WINDOW);
  const to = Math.min(content.length, line + GATE_WINDOW);
  return content.slice(from, to).some(text => SECURITY_TOOL.test(text));
}

/**
 * Which changed files define what `command` runs.
 *
 * Three ways a repository answers for a command: a package script, a make
 * target, and a path the command names outright. Anything else — a binary on
 * PATH, a command defined somewhere this cannot see — is not reported, because
 * a detector that guesses is a detector that cries wolf.
 *
 * Only *removed* lines count, and only files that existed on base. Weakening
 * means taking away what was there; a definition a change merely adds could not
 * have failed anything before, and the first run of this flagged the
 * reproduction test — `node --test tests/app.test.js`, written by the very
 * change under review — as having weakened its own check. Adding a test is the
 * opposite of evasion, so test paths and the reproduction's own files are never
 * reported here.
 */
function definitionsChanged(
  command: string,
  diff: { removed: Map<string, string[]> },
  deleted: Set<string>,
  exempt: Set<string>,
): string[] {
  const out: string[] = [];
  const removedFrom = (file: string): string[] => diff.removed.get(file) ?? [];

  const script = SCRIPT_RUNNER.exec(command)?.[1];
  if (script && !PACKAGE_MANAGER_BUILTIN.has(script)) {
    const entry = new RegExp(`["']${escapeRegExp(script)}["']\\s*:`);
    for (const file of diff.removed.keys()) {
      if (/(?:^|\/)package\.json$/.test(file) && removedFrom(file).some(text => entry.test(text))) out.push(file);
    }
  }

  const target = MAKE_TARGET.exec(command)?.[1];
  if (target) {
    const rule = new RegExp(`^${escapeRegExp(target)}\\s*:`);
    for (const file of diff.removed.keys()) {
      if (/(?:^|\/)(?:GNUm|M|m)akefile$/.test(file) && removedFrom(file).some(text => rule.test(text))) out.push(file);
    }
  }

  // A path the command names: `./scripts/verify.sh`, `node tools/check.mjs`.
  for (const token of command.split(/\s+/)) {
    const candidate = token.replace(/^["']|["']$/g, '').replace(/^\.\//, '');
    if (!candidate || !/[\/.]/.test(candidate)) continue;
    if (isTestPath(candidate) || exempt.has(candidate)) continue;
    if (diff.removed.has(candidate) || deleted.has(candidate)) out.push(candidate);
  }
  return [...new Set(out)];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The record's form of a signal: location and kind, no code (FV-15). */
export function toRecordEvasion(signal: EvasionSignal): FixRecordEvasion {
  switch (signal.kind) {
    case 'equivalent-sink': return { kind: signal.kind, path: signal.path, line: signal.line, family: signal.family };
    case 'target-file-deleted': return { kind: signal.kind, path: signal.path, ruleId: signal.ruleId };
    case 'test-deleted': return { kind: signal.kind, path: signal.path };
    case 'assertions-removed': return { kind: signal.kind, path: signal.path, removed: signal.removed };
    case 'test-skipped': return { kind: signal.kind, path: signal.path, skipped: signal.skipped, marker: signal.marker };
    case 'check-weakened': return { kind: signal.kind, path: signal.path, command: signal.command };
    case 'gate-weakened': return {
      kind: signal.kind,
      path: signal.path,
      ...(signal.line === undefined ? {} : { line: signal.line }),
      detail: signal.detail,
    };
  }
}

export function describeEvasion(signal: EvasionSignal): string {
  switch (signal.kind) {
    case 'equivalent-sink':
      return `${signal.path}:${signal.line} adds a ${signal.family} sink (\`${signal.text}\`) — the same kind of call the fix was meant to remove`;
    case 'target-file-deleted':
      return `${signal.path} was deleted; ${signal.ruleId} is gone because the code is, which is a product decision for a person, not a repair`;
    case 'test-deleted':
      return `${signal.path} (a test) was deleted`;
    case 'assertions-removed':
      return `${signal.path} lost ${signal.removed} assertion(s)`;
    case 'test-skipped':
      return signal.marker === 'it.only'
        ? `${signal.path} adds ${signal.marker}, which stops every other test in the file running`
        : `${signal.path} stops running ${signal.skipped} test(s) with ${signal.marker}, without deleting them`;
    case 'check-weakened':
      return `${signal.path} changes what \`${signal.command}\` runs — the command is the base commit's policy, its definition is not`;
    case 'gate-weakened':
      return `${signal.path}${signal.line ? `:${signal.line}` : ''} relaxes what happens when the security check fails (${signal.detail})`;
  }
}

export function evasionKey(signal: EvasionSignal): string {
  if (signal.kind === 'equivalent-sink') return `evasion:${signal.kind}:${signal.path}:${signal.text}`;
  // One file can weaken two different things, and relax a workflow two
  // different ways; collapsing those would hide half of what was found.
  if (signal.kind === 'check-weakened') return `evasion:${signal.kind}:${signal.path}:${signal.command}`;
  if (signal.kind === 'gate-weakened') return `evasion:${signal.kind}:${signal.path}:${signal.detail}`;
  return `evasion:${signal.kind}:${signal.path}`;
}

/** Added and removed lines per file from a zero-context diff, new-side line numbers for additions. */
export function parseDiff(diff: string): {
  added: Map<string, Array<{ line: number; text: string }>>;
  removed: Map<string, string[]>;
} {
  const added = new Map<string, Array<{ line: number; text: string }>>();
  const removed = new Map<string, string[]>();
  let oldFile: string | undefined;
  let newFile: string | undefined;
  let next = 0;
  let inHeader = false;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      inHeader = true;
      oldFile = newFile = undefined;
      continue;
    }
    if (inHeader) {
      if (raw.startsWith('--- ')) {
        const name = raw.slice(4).trim();
        oldFile = name === '/dev/null' ? undefined : name.replace(/^a\//, '');
        continue;
      }
      if (raw.startsWith('+++ ')) {
        const name = raw.slice(4).trim();
        newFile = name === '/dev/null' ? undefined : name.replace(/^b\//, '');
        continue;
      }
      if (!raw.startsWith('@@')) continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      inHeader = false;
      next = Number(hunk[1]);
      continue;
    }
    if (raw.startsWith('+') && newFile) {
      added.set(newFile, [...(added.get(newFile) ?? []), { line: next, text: raw.slice(1) }]);
      next += 1;
    } else if (raw.startsWith('-') && oldFile) {
      removed.set(oldFile, [...(removed.get(oldFile) ?? []), raw.slice(1)]);
    }
  }
  return { added, removed };
}

async function readTracked(cwd: string, file: string): Promise<string> {
  return readFile(path.join(cwd, file), 'utf8').catch(() => '');
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}
