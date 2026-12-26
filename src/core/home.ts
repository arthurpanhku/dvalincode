import { homedir } from 'node:os';
import path from 'node:path';

/**
 * Where Dvalin keeps its own state on this machine.
 *
 * A path helper, not a store. It lived in `src/memory/store.ts` while the
 * built-in agent's memory was the main thing under this directory; the referee
 * needs the path and nothing else that was in there.
 */
export function dvalinHome(): string {
  return process.env.DVALINCODE_HOME ?? path.join(homedir(), '.dvalincode');
}
