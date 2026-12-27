import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Compile the CLI into a directory of the caller's own.
 *
 * Not into `dist/`: test files run at the same time, so one rebuilding it would
 * have another load a half-written module, and fail now and then for no reason
 * of its own. It sits under `node_modules` so that the CLI finds its packages.
 */
export function buildCli(): { dir: string; remove: () => void } {
  const cache = path.join(REPO, 'node_modules', '.cache');
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(path.join(cache, 'dvalin-test-cli-'));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  try {
    writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
    execFileSync(process.execPath, [
      path.join(REPO, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(REPO, 'tsconfig.json'), '--outDir', dir,
    ], { cwd: REPO, stdio: 'pipe' });
  } catch (error) {
    remove();
    throw error;
  }
  return { dir, remove };
}
