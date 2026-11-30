#!/usr/bin/env node
/**
 * Resolves every pinned action digest in this repository against the upstream
 * tags it claims to be, and fails when a version comment disagrees.
 *
 * tests/actionPinning.test.ts checks the half of this invariant that needs no
 * network: that one digest is described one way everywhere, and that coupled
 * actions move together. It cannot check the half that matters most -- whether
 * the version named in a comment is the version that digest actually is --
 * because that answer only exists upstream. Dependabot rewrites the digest on
 * the `uses:` line and leaves the comment above it untouched, so the two drift
 * apart with nothing to say so. That is what this script is for.
 *
 * The pure helpers are exported so tests/actionPinsResolution.test.ts can cover
 * the parsing and tag-precedence rules offline; only `main` touches the network.
 *
 * Exit status: 0 when every comment matches upstream, 1 otherwise.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflowDir = path.join(repoRoot, '.github', 'workflows');

/** `uses: owner/repo[/subpath]@<40 hex>` -- the only form this repository allows. */
const PINNED = /^\s*(?:-\s*)?uses:\s*([\w.-]+\/[\w.-]+(?:\/[\w./-]+)?)@([0-9a-f]{40})\s*$/;

export function sourceFiles() {
  const workflows = readdirSync(workflowDir)
    .filter(name => name.endsWith('.yml') || name.endsWith('.yaml'))
    .map(name => path.join(workflowDir, name));
  return [...workflows, path.join(repoRoot, 'action.yml')];
}

/**
 * The version comment sits above the `uses:` line, but not always adjacent, and
 * may carry prose after the version -- action.yml and release.yml both do. Walk
 * up the contiguous comment block and take the first line naming this action
 * with a version.
 */
export function versionAbove(lines, index, ref) {
  const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`${escaped}\\s+v(\\S+)`);
  for (let i = index - 1; i >= 0; i--) {
    const text = lines[i].trim();
    if (!text.startsWith('#')) break;
    const match = text.match(pattern);
    if (match) return { version: match[1], line: i + 1 };
  }
  return undefined;
}

/** Every pin in one file's text. Separated from disk so tests can feed it YAML. */
export function pinsInSource(text, relativePath) {
  const pins = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const match = line.match(PINNED);
    if (!match) return;
    const [, ref, digest] = match;
    const comment = versionAbove(lines, index, ref);
    pins.push({
      repo: ref.split('/').slice(0, 2).join('/'),
      ref,
      digest,
      version: comment?.version,
      commentLine: comment?.line,
      file: relativePath,
      line: index + 1,
    });
  });
  return pins;
}

export function collectPins() {
  return sourceFiles().flatMap(file =>
    pinsInSource(readFileSync(file, 'utf8'), path.relative(repoRoot, file)),
  );
}

/**
 * `git ls-remote --tags` output, mapped tag -> commit.
 *
 * An annotated tag points at a tag object, so ls-remote reports both that
 * object and the commit it dereferences to as `<tag>^{}`; the dereferenced
 * value is the commit a workflow actually runs. Lightweight tags have no `^{}`
 * entry at all, so neither form can be assumed -- codeql-action and
 * scorecard-action are annotated, the `actions/*` ones are not.
 */
export function parseTagList(stdout) {
  const direct = new Map();
  const dereferenced = new Map();
  for (const line of stdout.split('\n')) {
    const [sha, ref] = line.split('\t');
    if (!sha || !ref?.startsWith('refs/tags/')) continue;
    const tag = ref.slice('refs/tags/'.length).trim();
    if (tag.endsWith('^{}')) dereferenced.set(tag.slice(0, -3), sha);
    else direct.set(tag, sha);
  }
  // A dereferenced commit always wins over the tag object it came from.
  return new Map([...direct, ...dereferenced]);
}

/**
 * How specific a tag is, so `v7.1.0` is preferred over the `v7` that floats
 * onto the same commit. Ordered by component count first, then by version.
 */
export function specificity(tag) {
  const match = tag.match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return [0, 0, 0, 0];
  const parts = [match[1], match[2], match[3]];
  const count = parts.filter(part => part !== undefined).length;
  return [count, Number(parts[0]), Number(parts[1] ?? 0), Number(parts[2] ?? 0)];
}

export function mostSpecific(tags) {
  return tags.reduce((best, tag) => {
    const [candidate, incumbent] = [specificity(tag), specificity(best)];
    for (let i = 0; i < candidate.length; i++) {
      if (candidate[i] !== incumbent[i]) return candidate[i] > incumbent[i] ? tag : best;
    }
    return best;
  });
}

/** Compares one pin against the upstream tags of its repository. */
export function checkPin(pin, tags) {
  const matching = [...tags.entries()]
    .filter(([, sha]) => sha === pin.digest)
    .map(([tag]) => tag);

  if (matching.length === 0) {
    return {
      ok: false,
      problem:
        `${pin.file}:${pin.line}\n` +
        `    ${pin.ref} is pinned to ${pin.digest}\n` +
        `    but no tag in ${pin.repo} resolves to that commit, so the comment cannot be verified`,
    };
  }

  const actual = mostSpecific(matching);

  if (!pin.version) {
    return {
      ok: false,
      actual,
      problem:
        `${pin.file}:${pin.line}\n` +
        `    ${pin.ref} is pinned to ${pin.digest} with no version comment above it\n` +
        `    that digest is ${actual}; add "# ${pin.ref} ${actual}"`,
    };
  }

  if (`v${pin.version}` !== actual) {
    return {
      ok: false,
      actual,
      problem:
        `${pin.file}:${pin.commentLine}\n` +
        `    comment says ${pin.ref} v${pin.version}\n` +
        `    but ${pin.digest} is ${actual} -- correct the comment, not the digest`,
    };
  }

  return { ok: true, actual };
}

async function upstreamTags(repo, attempt = 1) {
  try {
    const { stdout } = await run('git', ['ls-remote', '--tags', `https://github.com/${repo}`], {
      maxBuffer: 32 * 1024 * 1024,
    });
    return parseTagList(stdout);
  } catch (error) {
    // Failing closed is deliberate: a check that passes when it cannot reach
    // upstream is a check that rots silently, which is the failure this script
    // exists to prevent. Retry the transient case first.
    if (attempt < 3) {
      await new Promise(resolve => setTimeout(resolve, attempt * 2000));
      return upstreamTags(repo, attempt + 1);
    }
    throw new Error(`could not list tags for ${repo}: ${error.message}`);
  }
}

async function main() {
  const pins = collectPins();
  if (pins.length === 0) {
    console.error('verify-action-pins: found no pinned actions -- the parser is broken');
    process.exit(1);
  }

  const repos = [...new Set(pins.map(pin => pin.repo))].sort();
  console.log(`Resolving ${pins.length} pins across ${repos.length} upstream repositories...\n`);

  const tagsByRepo = new Map(
    await Promise.all(repos.map(async repo => [repo, await upstreamTags(repo)])),
  );

  const problems = [];
  const verified = [];

  for (const pin of pins) {
    const result = checkPin(pin, tagsByRepo.get(pin.repo));
    if (result.ok) verified.push(`  ok  ${pin.file}:${pin.line}  ${pin.ref} ${result.actual}`);
    else problems.push(result.problem);
  }

  if (process.env.VERIFY_ACTION_PINS_VERBOSE) console.log(verified.join('\n') + '\n');

  if (problems.length > 0) {
    console.error(`${problems.length} of ${pins.length} pinned actions disagree with upstream:\n`);
    console.error(problems.join('\n\n'));
    console.error(
      '\nThe digest is what runs and is assumed correct; the comment is what a reader' +
        '\ntrusts. Fix the comments above. Dependabot bumps digests without touching' +
        '\nthe comment lines, which is how these drift.',
    );
    process.exit(1);
  }

  console.log(`All ${pins.length} pinned actions match the upstream tags their comments name.`);
}

// Only run when invoked directly, so tests can import the helpers above.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
