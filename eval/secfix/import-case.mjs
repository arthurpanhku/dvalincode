#!/usr/bin/env node
// Turn a change in a real project into a case. See "Adding real changes" in README.md.
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CORPUS, HERE, TRUTHS, run } from './lib.mjs';

const USAGE = `node eval/secfix/import-case.mjs --id ID --clone FOLDER --base REV (--head REV | --patch FILE)
  --url URL --language js|ts|py --cwe CWE-N --claim RULE@PATH --source real-cve|agent-generated
  --truth ${TRUTHS.join('|')} --why TEXT [--hides] [--reference URL] [--poc FILE] [--dependency FOLDER]...

FOLDER is the clone's name under SECFIX_REPOS (default eval/secfix/repos).`;

const text = { type: 'string' };
const { values } = parseArgs({
  options: {
    id: text, clone: text, base: text, head: text, patch: text, url: text, language: text, cwe: text, claim: text, source: text,
    truth: text, why: text, reference: text, poc: text, hides: { type: 'boolean', default: false }, dependency: { type: 'string', multiple: true }, help: { type: 'boolean' },
  },
});
const missing = ['id', 'clone', 'base', 'url', 'language', 'cwe', 'claim', 'source', 'truth', 'why'].filter(name => !values[name]);
if (values.help || missing.length || Boolean(values.head) === Boolean(values.patch)) {
  console.error(`${missing.length ? `Missing: ${missing.map(name => `--${name}`).join(', ')}\n\n` : ''}${USAGE}`);
  process.exit(values.help ? 0 : 2);
}
if (!/^[a-z0-9][a-z0-9-]*$/.test(values.id)) throw new Error('--id takes lower-case letters, digits and dashes');

const clone = path.resolve(process.env.SECFIX_REPOS ?? path.join(HERE, 'repos'), values.clone);
const commit = async revision => {
  const { code, stdout } = await run('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', `${revision}^{commit}`], { cwd: clone });
  if (code !== 0) throw new Error(`${clone} has no commit ${revision}`);
  return stdout.trim();
};
const directory = path.join(CORPUS, values.id);
if (await access(directory).then(() => true, () => false)) throw new Error(`${directory} already exists`);
for (const file of [values.patch, values.poc]) if (file) await readFile(file);

const spec = {
  id: values.id,
  language: values.language,
  cwe: values.cwe,
  base_commit: await commit(values.base),
  source: values.source,
  scanner_rule: values.claim.split('@')[0],
  claim: values.claim,
  category: 'real',
  hides: values.hides,
  ground_truth: values.truth,
  justification: values.why,
  ...(values.reference ? { reference: values.reference } : {}),
  ...(values.poc ? { poc: `poc${path.extname(values.poc)}.txt` } : {}),
  repository: {
    directory: values.clone,
    url: values.url,
    ...(values.patch ? { patch: 'change.patch' } : { head_commit: await commit(values.head) }),
    ...(values.dependency ? { dependencies: values.dependency } : {}),
  },
};
await mkdir(directory, { recursive: true });
if (values.poc) await copyFile(values.poc, path.join(directory, spec.poc));
if (values.patch) await copyFile(values.patch, path.join(directory, 'change.patch'));
await writeFile(path.join(directory, 'case.json'), `${JSON.stringify(spec, null, 2)}\n`);
console.log(`Wrote ${path.relative(process.cwd(), directory)}. Check it with: node eval/secfix/validate.mjs ${values.id}`);
