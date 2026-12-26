import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Finding the project's own checks.
 *
 * FV-3 requires the verifier to start every check process itself and read the
 * exit code from that process, so working out *which* command is the project's
 * test, typecheck, build or lint is part of the referee, not an agent tool.
 * It lived under `src/tools/` while that directory held the built-in agent's
 * tools; it is core, and this is where the referee can reach it without
 * reaching anything the agent needed.
 */

export type ScriptInfo = {
  source: string;
  name: string;
  command: string;
};

export type CheckKind = 'test' | 'typecheck' | 'build' | 'lint';

export type PickedCommand = { command: string; args: string[] };

/** Every runnable script this project declares, from package.json, a Makefile, or pyproject.toml. */
export async function detectScripts(cwd: string): Promise<ScriptInfo[]> {
  const scripts: ScriptInfo[] = [];
  const pkg = await readJson(path.join(cwd, 'package.json')) as { scripts?: Record<string, string> } | null;
  if (pkg?.scripts) {
    for (const [name, command] of Object.entries(pkg.scripts)) {
      scripts.push({ source: 'package.json', name, command });
    }
  }

  if (await exists(path.join(cwd, 'Makefile'))) {
    const text = await readFile(path.join(cwd, 'Makefile'), 'utf-8').catch(() => '');
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^([A-Za-z0-9_.-]+):(?:\s|$)/);
      if (match && !match[1]?.startsWith('.')) {
        scripts.push({ source: 'Makefile', name: match[1], command: `make ${match[1]}` });
      }
    }
  }

  if (await exists(path.join(cwd, 'pyproject.toml'))) {
    scripts.push({ source: 'pyproject.toml', name: 'python-tests', command: 'pytest' });
    scripts.push({ source: 'pyproject.toml', name: 'python-typecheck', command: 'mypy .' });
  }

  return scripts;
}

/** The command this project uses for a kind of check, or null when it declares none. */
export async function pickProjectCheck(cwd: string, kind: CheckKind, extraArgs: string[]): Promise<PickedCommand | null> {
  const scripts = await detectScripts(cwd);
  const scriptNames = preferredScriptNames(kind);
  const script = scripts.find(s => s.source === 'package.json' && scriptNames.includes(s.name));
  if (script) {
    const pm = await detectPackageManager(cwd);
    return pm === 'yarn'
      ? { command: 'yarn', args: [script.name, ...extraArgs] }
      : { command: pm, args: ['run', script.name, ...extraArgs] };
  }

  if (kind === 'test' && await exists(path.join(cwd, 'pyproject.toml'))) {
    return { command: 'pytest', args: extraArgs };
  }
  if (kind === 'build' && scripts.some(s => s.source === 'Makefile' && s.name === 'build')) {
    return { command: 'make', args: ['build', ...extraArgs] };
  }
  if (kind === 'test' && scripts.some(s => s.source === 'Makefile' && s.name === 'test')) {
    return { command: 'make', args: ['test', ...extraArgs] };
  }
  return null;
}

function preferredScriptNames(kind: CheckKind): string[] {
  switch (kind) {
    case 'test':
      return ['test', 'test:unit'];
    case 'typecheck':
      return ['typecheck', 'type-check', 'check:types', 'tsc'];
    case 'build':
      return ['build'];
    case 'lint':
      return ['lint'];
  }
}

async function detectPackageManager(cwd: string): Promise<'npm' | 'pnpm' | 'yarn'> {
  if (await exists(path.join(cwd, 'pnpm-lock.yaml'))) return 'pnpm';
  if (await exists(path.join(cwd, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

async function readJson(filePath: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}
