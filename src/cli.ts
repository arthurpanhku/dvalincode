import { Command, CommanderError } from 'commander';
import { registerSecurityCommand, registerSecuritySubcommands } from './commands/security.js';
import { registerVerifyPrCommand } from './commands/verifyPr.js';
import { registerDvalinCommand } from './commands/dvalin.js';
import { registerMcpServeCommand } from './commands/mcpServe.js';
import { registerMcpInstallCommand } from './commands/mcpInstall.js';
import { registerAgentsCommand } from './commands/agents.js';
import { EXIT, UsageError } from './core/exitCodes.js';
import { VERSION } from './version.js';

/**
 * `dvalincode`, kept as an alias for `dvalin`.
 *
 * Dvalin used to ship a coding agent, a terminal UI and a web GUI alongside the
 * referee. They are gone: judging a repair is the whole product, and an agent
 * of our own was the one part of it that had to be trusted rather than checked.
 * Fixes now come from whatever agent you already use.
 *
 * This binary stays because the name is in README files, Homebrew, the
 * pre-commit hook and `npx dvalincode@…` lines that are already out there.
 * Every command the referee needs is here, under the same names as `dvalin`,
 * and `dvalincode security <sub>` still works. A command that was removed
 * answers with where its job went instead of "unknown command".
 */

/** What each removed command's job is now done by, if anything. */
const REMOVED: Record<string, string> = {
  ask: 'The built-in coding agent was removed. Use the agent you already have — Claude Code, Codex, Cursor — and connect it with `dvalincode agents connect`.',
  chat: 'The built-in coding agent was removed. Use the agent you already have — Claude Code, Codex, Cursor — and connect it with `dvalincode agents connect`.',
  tui: 'The terminal UI was removed along with the built-in agent. The referee is a command, not a session: start with `dvalincode verify-pr`.',
  run: 'Running a governed coding task was removed with the built-in agent. Let your own agent make the change, then judge it with `dvalincode verify-pr`.',
  serve: 'The web GUI was removed. The referee reports to the terminal, the Actions log and the pull request; nothing needs a server.',
  tools: 'The built-in agent\'s tool registry was removed with the agent.',
  'run-tool': 'The built-in agent\'s tool registry was removed with the agent.',
  memory: 'Agent memory was removed with the agent.',
  provider: 'Model providers were removed: no verdict consults a model, so Dvalin no longer needs one configured.',
  data: 'Local-data export and import were removed with the web GUI they served.',
  checkpoint: 'Checkpoints and rollback belonged to the built-in agent. Your own agent and git cover this.',
  trust: 'Tool trust belonged to the built-in agent. For fix records, see `dvalincode verify-fix --trusted-key`.',
  policy: 'The policy commands were removed with the agent. Dvalin still reads `dvalin.policy.json`, now bounding only the commands it runs and whether they reach the network — see docs/POLICY-REFERENCE.md.',
  evidence: 'Agent run evidence was removed. The evidence that matters is the fix record: `dvalincode verify-fix <record>`.',
  report: 'Agent run reports were removed with the agent.',
  review: 'Code review was removed. Your coding agent reviews better than we did; Dvalin judges whether a security fix is real.',
  update: 'Self-update was removed. Upgrade the way you installed it: `npm i -g dvalincode@latest`, `brew upgrade dvalincode`, or bump the Action tag.',
};

export function buildProgram(): Command {
  const program = new Command();

  program
    .name('dvalincode')
    .description('Scanners find, agents fix, Dvalin decides whether the fix is real')
    .version(VERSION);

  registerVerifyPrCommand(program);
  registerDvalinCommand(program, 'remediate', 'dvalin');
  // Flat, the same shape as the `dvalin` binary.
  registerSecuritySubcommands(program);
  // Nested, so `dvalincode security <sub>` keeps working.
  registerSecurityCommand(program);
  registerMcpServeCommand(program);
  registerMcpInstallCommand(program);
  registerAgentsCommand(program);

  for (const [name, note] of Object.entries(REMOVED)) {
    if (program.commands.some(c => c.name() === name)) continue;
    program
      .command(name, { hidden: true })
      .allowUnknownOption()
      .allowExcessArguments()
      .description(`removed — ${note}`)
      .action(() => {
        throw new UsageError(note);
      });
  }

  return program;
}

export async function runCli(argv: string[]): Promise<void> {
  const program = buildProgram();
  applyExitOverride(program);
  try {
    await program.parseAsync(argv);
  } catch (err) {
    if (err instanceof CommanderError) {
      // Commander uses exit 1 for parse errors by default. Harness consumers
      // need every bad flag/missing option argument to map to usage exit 2.
      process.exitCode = err.exitCode === 0 ? EXIT.ok : EXIT.usageError;
      return;
    }
    throw err;
  }
}

function applyExitOverride(command: Command): void {
  command.exitOverride();
  for (const child of command.commands) applyExitOverride(child);
}
