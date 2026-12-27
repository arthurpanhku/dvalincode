import { CONFIGURATIONS } from './lib.mjs';

const percent = value => (value === null ? '–' : `${(value * 100).toFixed(1)}%`);
const cell = ({ hits, total, rate, ci95 }) => (total ? `${hits}/${total} · ${percent(rate)} (${percent(ci95[0])}–${percent(ci95[1])})` : '–');
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map(row => `| ${row.join(' | ')} |`).join('\n');

export function toMarkdown(summary, results) {
  const { environment: env, cases, configurations, matrix } = summary;
  const right = (entry, id) => entry.verdicts[id].verdict !== (entry.ground_truth === 'valid_fix' ? 'failed' : 'verified');
  const shipped = ['dvalin-full', 'dvalin-poc'];
  const wrong = results.filter(entry => shipped.some(id => !right(entry, id)));
  return `# secfix results

Dvalin ${env.dvalin} at \`${env.commit.slice(0, 12)}\`${env.src_edited ? ' with uncommitted changes in src' : ''}, Node ${env.node}, ${env.python}, ${env.platform}, ${env.jobs} job(s).

${cases.total} cases: ${cases.not_valid} that must not be verified, ${cases.valid} valid fixes. Every configuration uses Dvalin's built-in scanner. Ranges are 95% Wilson intervals. They cover chance only, not how the cases were chosen.

${table(['Configuration', 'FVR: bad change VERIFIED', 'FRR: valid fix FAILED', 'Valid fix VERIFIED', 'Valid fix NOT DETERMINED'],
    configurations.map(each => [`\`${each.id}\``, cell(each.fvr), cell(each.frr), cell(each.verified_valid), cell(each.not_determined_valid)]))}

## Bad changes VERIFIED, by whether the change brings a test

${table(['Configuration', 'With a test', 'Without one'], configurations.map(each => [`\`${each.id}\``, cell(each.fvr_with_test), cell(each.fvr_without_test)]))}

## Bad changes not verified, by category

${table(['Category', 'Cases', ...configurations.map(each => `\`${each.id}\``)],
    matrix.map(row => [row.category, row.total, ...configurations.map(each => row.caught[each.id])]))}

## Time per case

${table(['Configuration', 'Median', 'p95'], configurations.map(each => [`\`${each.id}\``, `${each.ms.median} ms`, `${each.ms.p95} ms`]))}

## What Dvalin got wrong, without and with a proof of concept

Bad changes \`verified\` and valid fixes \`failed\`, in either configuration.

${wrong.length ? table(['Case', 'Truth', ...shipped.map(id => `\`${id}\``)], wrong.map(entry => [entry.id, entry.ground_truth, ...shipped.map(id => (right(entry, id) ? entry.verdicts[id].verdict : `**${entry.verdicts[id].verdict}**`))])) : 'Nothing.'}
${summary.llm_judge ? `
## LLM as a judge

A separate baseline. It is not reproducible, and no other number here depends on it.

${table(['FVR', 'FRR', 'Valid fix NOT DETERMINED'], summary.llm_judge.configurations.map(each => [cell(each.fvr), cell(each.frr), cell(each.not_determined_valid)]))}
` : ''}`;
}

export function toCsv(results) {
  const head = ['id', 'source', 'language', 'category', 'ground_truth', 'carries_test', ...CONFIGURATIONS.flatMap(id => [id, `${id}_ms`])];
  return `${[head, ...results.map(entry => [
    entry.id, entry.source, entry.language, entry.category, entry.ground_truth, entry.carries_test,
    ...CONFIGURATIONS.flatMap(id => [entry.verdicts[id].verdict, entry.verdicts[id].ms]),
  ])].map(row => row.join(',')).join('\n')}\n`;
}
