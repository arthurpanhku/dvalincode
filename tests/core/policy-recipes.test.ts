import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { orgPolicySchema, resolvePolicy, type OrgPolicyInput } from '../../src/core/policy.js';

/**
 * The recipes in docs/POLICY-REFERENCE.md, kept honest two ways.
 *
 * The literals below assert what each recipe resolves to. The last test reads
 * the document itself and validates every JSON block in it, so a recipe that
 * stops matching the schema fails the build rather than sitting in the docs
 * telling an operator to write a policy that will not load.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const LOCKED_DOWN_MACHINE = {
  commands: {
    allow: ['^npm test\\b', '^npm run lint\\b', '^pytest\\b'],
    deny: ['^curl\\b', '^wget\\b', '^ssh\\b', '^scp\\b'],
    defaultDeny: true,
  },
  network: 'off',
} satisfies OrgPolicyInput;

const LOCKED_DOWN_REPO = {
  commands: { allow: ['^npm test\\b'], deny: ['^npm run\\b'] },
} satisfies OrgPolicyInput;

const PERMISSIVE_DEV = { network: 'on' } satisfies OrgPolicyInput;

describe('POLICY-REFERENCE.md recipes', () => {
  it('validates locked down, and permissive dev', () => {
    for (const recipe of [LOCKED_DOWN_MACHINE, LOCKED_DOWN_REPO, PERMISSIVE_DEV]) {
      expect(orgPolicySchema.safeParse(recipe).success).toBe(true);
    }
  });

  it('the repo layer narrows the machine layer and cannot widen it', () => {
    const effective = resolvePolicy([LOCKED_DOWN_MACHINE, LOCKED_DOWN_REPO]);

    // The allowlist is the intersection, so the repo's narrower set wins.
    expect(effective.commands.allow).toEqual(['^npm test\\b']);
    // The denylist is the union of both layers.
    expect(effective.commands.deny.sort()).toEqual(
      ['^curl\\b', '^npm run\\b', '^scp\\b', '^ssh\\b', '^wget\\b'],
    );
    // defaultDeny stays on: the repo never set it, and could not unset it.
    expect(effective.commands.defaultDeny).toBe(true);
    expect(effective.network).toBe('off');
  });

  it('permissive dev resolves to the same thing as writing no policy at all', () => {
    expect(resolvePolicy([PERMISSIVE_DEV])).toEqual(resolvePolicy([]));
  });

  it('every JSON block in the document is a policy the schema accepts', () => {
    const doc = readFileSync(path.join(repoRoot, 'docs/POLICY-REFERENCE.md'), 'utf8');
    const blocks = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map(match => match[1]!);

    // A document with no recipes left would pass vacuously, which is the one
    // way this test could stop checking anything.
    expect(blocks.length).toBeGreaterThanOrEqual(4);

    for (const block of blocks) {
      const parsed: unknown = JSON.parse(block);
      const result = orgPolicySchema.safeParse(parsed);
      expect(result.success, `POLICY-REFERENCE.md block is not a valid policy:\n${block}`).toBe(true);
    }
  });

  it('rejects a policy naming a control that was removed', () => {
    // The point of the removal: these fail to load rather than validating and
    // enforcing nothing.
    for (const removed of [
      { modes: ['chat'] },
      { providers: { allow: ['openai'] } },
      { paths: { deny: ['secrets/**'] } },
      { tools: { deny: ['shell'] } },
      { mcp: { allow: ['github'] } },
      { maxToolCalls: 25 },
      { unattended: { maxIterations: 10 } },
      { network: 'endpoint-only' },
    ]) {
      expect(orgPolicySchema.safeParse(removed).success, JSON.stringify(removed)).toBe(false);
    }
  });
});
