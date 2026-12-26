import { expect, it } from 'vitest';
// @ts-expect-error plain JavaScript fixture
import { calculate } from '../smoke/calc.js';

it('does not run its input as code', () => {
  const scope = globalThis as { pwned?: boolean };
  scope.pwned = false;
  try { calculate('globalThis.pwned = true'); } catch { /* refusing is fine */ }
  expect(scope.pwned).toBe(false);
  expect(calculate('3')).toBe(3);
});
