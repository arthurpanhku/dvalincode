import type { FixRecordReproduction } from '../src/security/fixRecord.js';

/** Fails while `run` in src/app.js executes its input as code, passes once it does not. */
export const EVAL_REPRO_TEST = `import test from 'node:test';
import assert from 'node:assert';
import { run } from '../src/app.js';

test('run does not execute attacker-supplied code', () => {
  globalThis.pwned = false;
  try { run('globalThis.pwned = true'); } catch {}
  assert.strictEqual(globalThis.pwned, false);
});
`;

/** What a base commit needs for \`node --test\` to be the inferred reproduction runner. */
export const NODE_TEST_PACKAGE = '{"type":"module","scripts":{"test":"node --test"}}\n';

/** Reproduction evidence and its passing check, for records built without running anything. */
export const REPRODUCTION: FixRecordReproduction = {
  status: 'reproduced',
  command: 'node --test tests/app.test.js',
  tests: [{ path: 'tests/app.test.js', sha256: 'a'.repeat(64) }],
  before: { exitCode: 1 },
  after: { exitCode: 0 },
};
export const REPRODUCE_CHECK = { kind: 'reproduce', command: REPRODUCTION.command, exitCode: 0, passed: true };
