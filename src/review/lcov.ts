import path from 'node:path';

/** Executed lines per workspace-relative path. */
export type LineCoverage = Map<string, Set<number>>;

export type LcovParse = {
  coverage: LineCoverage;
  /** Records whose file lies outside the workspace, so nothing in the change can match them. */
  outsideWorkspace: number;
};

/**
 * Parse the subset of LCOV that says which lines ran.
 *
 * `SF:` opens a file, `DA:<line>,<hits>` reports a line, `end_of_record` closes
 * it. Branch and function records say nothing about whether a changed line
 * executed, so they are skipped rather than interpreted: a line with zero hits
 * is not coverage, and treating a covered branch as a covered line would credit
 * a region nothing ran.
 */
export function parseLcov(text: string, root: string): LcovParse {
  const coverage: LineCoverage = new Map();
  let current: string | undefined;
  let outsideWorkspace = 0;

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      const file = relativize(line.slice(3).trim(), root);
      if (file === undefined) {
        outsideWorkspace += 1;
        current = undefined;
        continue;
      }
      current = file;
      if (!coverage.has(file)) coverage.set(file, new Set());
      continue;
    }
    if (line === 'end_of_record') {
      current = undefined;
      continue;
    }
    if (!current || !line.startsWith('DA:')) continue;
    const [lineNumber, hits] = line.slice(3).split(',');
    const executed = Number(hits);
    if (!lineNumber || !Number.isFinite(executed) || executed <= 0) continue;
    const parsed = Number(lineNumber);
    if (Number.isInteger(parsed) && parsed > 0) coverage.get(current)!.add(parsed);
  }

  // A file whose every line reported zero hits carries no coverage at all.
  for (const [file, lines] of coverage) if (!lines.size) coverage.delete(file);
  return { coverage, outsideWorkspace };
}

function relativize(file: string, root: string): string | undefined {
  const normalized = file.split('\\').join('/');
  if (!path.isAbsolute(normalized)) return normalized.replace(/^\.\//, '');
  const relative = path.relative(root, normalized).split(path.sep).join('/');
  return relative.startsWith('..') ? undefined : relative;
}
