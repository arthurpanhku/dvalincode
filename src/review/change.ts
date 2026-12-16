import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseDiff } from '../remediation/evasion.js';
import { assertSafeRevision } from './contract.js';

const execFileAsync = promisify(execFile);

/** Files larger than this are counted as changed but not read for line detail. */
const MAX_READ_BYTES = 1024 * 1024;

export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'type-changed' | 'unmerged';

export type ChangedFile = {
  /** Workspace-relative POSIX path on the new side. */
  path: string;
  /** Where a rename or copy came from. */
  previousPath?: string;
  status: ChangeStatus;
  added: number;
  removed: number;
  /** Line counts are unavailable for binary files; they still count as changed files. */
  binary: boolean;
  /** Present in the working tree and not in git's index — `git diff` cannot see it. */
  untracked: boolean;
};

/**
 * The change under review: the base revision against the working tree,
 * untracked files included.
 *
 * Untracked files are part of it because that is what an agent's work looks
 * like before anyone commits it, and a review that cannot see new files is
 * blind to the most common way scope is exceeded.
 */
export type Change = {
  baseRef: string;
  files: ChangedFile[];
  /** Hunks on the new side, for magnitude. */
  hunks: number;
  addedLines: Map<string, Array<{ line: number; text: string }>>;
  removedLines: Map<string, string[]>;
};

export async function collectChange(root: string, baseRef: string): Promise<Change> {
  assertSafeRevision(baseRef);

  const statuses = parseNameStatus(await git(root, ['diff', '-M', '-z', '--name-status', baseRef, '--']));
  const counts = parseNumstat(await git(root, ['diff', '-M', '-z', '--numstat', baseRef, '--']));
  const diff = await git(root, ['diff', '-M', '--unified=0', '--no-color', '--no-ext-diff', baseRef, '--']);
  const { added: addedLines, removed: removedLines } = parseDiff(diff);

  const files: ChangedFile[] = statuses.map(entry => {
    const count = counts.get(entry.path);
    return {
      path: entry.path,
      ...(entry.previousPath ? { previousPath: entry.previousPath } : {}),
      status: entry.status,
      added: count?.added ?? 0,
      removed: count?.removed ?? 0,
      binary: count?.binary ?? false,
      untracked: false,
    };
  });

  const tracked = new Set(files.map(file => file.path));
  for (const file of await listUntracked(root)) {
    if (tracked.has(file)) continue;
    const detail = await readUntracked(root, file);
    files.push({ path: file, status: 'added', added: detail.lines.length, removed: 0, binary: detail.binary, untracked: true });
    if (detail.lines.length) {
      addedLines.set(file, detail.lines.map((text, index) => ({ line: index + 1, text })));
    }
  }

  return {
    baseRef,
    files: files.sort((left, right) => left.path.localeCompare(right.path)),
    hunks: (diff.match(/^@@ /gm) ?? []).length,
    addedLines,
    removedLines,
  };
}

/** `M\0path\0`, `A\0path\0`, `R100\0from\0to\0` — NUL-delimited so a path with a tab or quote stays one token. */
function parseNameStatus(output: string): Array<{ path: string; previousPath?: string; status: ChangeStatus }> {
  const tokens = output.split('\0');
  const entries: Array<{ path: string; previousPath?: string; status: ChangeStatus }> = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const code = tokens[index];
    if (!code) continue;
    const letter = code[0]!;
    if (letter === 'R' || letter === 'C') {
      const from = tokens[index + 1];
      const to = tokens[index + 2];
      index += 2;
      if (!from || !to) continue;
      entries.push({ path: to, previousPath: from, status: letter === 'R' ? 'renamed' : 'copied' });
      continue;
    }
    const file = tokens[index + 1];
    index += 1;
    if (!file) continue;
    entries.push({ path: file, status: STATUS_OF[letter] ?? 'modified' });
  }
  return entries;
}

const STATUS_OF: Record<string, ChangeStatus> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  T: 'type-changed',
  U: 'unmerged',
};

/** `added\tremoved\tpath\0`, or `added\tremoved\t\0from\0to\0` for a rename. `-` means binary. */
function parseNumstat(output: string): Map<string, { added: number; removed: number; binary: boolean }> {
  const counts = new Map<string, { added: number; removed: number; binary: boolean }>();
  const tokens = output.split('\0');
  for (let index = 0; index < tokens.length; index += 1) {
    const head = tokens[index];
    if (!head || !head.includes('\t')) continue;
    const [addedRaw, removedRaw, inlinePath] = head.split('\t');
    let file = inlinePath;
    if (!file) {
      // Rename: the two paths follow as their own tokens.
      index += 2;
      file = tokens[index];
    }
    if (!file) continue;
    const binary = addedRaw === '-' || removedRaw === '-';
    counts.set(file, {
      added: binary ? 0 : Number(addedRaw ?? 0),
      removed: binary ? 0 : Number(removedRaw ?? 0),
      binary,
    });
  }
  return counts;
}

async function listUntracked(root: string): Promise<string[]> {
  return (await git(root, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
}

/**
 * An untracked file's lines, as git would count the added side of it.
 *
 * The final newline ends the last line; it does not start another. Splitting on
 * it without that step reports a one-line file as two, which would put a
 * residue range past the end of the file and inflate the magnitude class by one
 * line per untracked file.
 */
async function readUntracked(root: string, file: string): Promise<{ lines: string[]; binary: boolean }> {
  const full = path.join(root, file);
  try {
    const info = await stat(full);
    if (info.size > MAX_READ_BYTES) return { lines: [], binary: true };
    const text = await readFile(full, 'utf8');
    if (text.includes('\0')) return { lines: [], binary: true };
    if (!text.length) return { lines: [], binary: false };
    return { lines: text.replace(/\n$/, '').split('\n'), binary: false };
  } catch {
    return { lines: [], binary: true };
  }
}

async function git(root: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`git ${args.join(' ')} failed: ${detail}`);
  }
}
