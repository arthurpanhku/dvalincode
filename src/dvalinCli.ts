import { Command, CommanderError } from 'commander';
import { registerSecuritySubcommands } from './commands/security.js';
import { registerVerifyPrCommand } from './commands/verifyPr.js';
import { registerDvalinCommand } from './commands/dvalin.js';
import { registerMcpServeCommand } from './commands/mcpServe.js';
import { registerMcpInstallCommand } from './commands/mcpInstall.js';
import { registerAgentsCommand } from './commands/agents.js';
import { EXIT } from './core/exitCodes.js';
import { VERSION } from './version.js';

export function buildDvalinProgram(): Command {
  const program = new Command()
    .name('dvalin')
    .description('Discover, remediate, and independently verify security findings')
    .version(VERSION);
  // First, so it is the first thing `--help` lists: the question people
  // arrive with, before the vocabulary needed to ask it another way.
  registerVerifyPrCommand(program);
  registerDvalinCommand(program, 'remediate');
  registerSecuritySubcommands(program);
  registerMcpServeCommand(program);
  registerMcpInstallCommand(program);
  registerAgentsCommand(program);
  return program;
}

export async function runDvalinCli(argv: string[]): Promise<void> {
  const program = buildDvalinProgram();
  applyExitOverride(program);
  try {
    await program.parseAsync(argv);
  } catch (error) {
    if (error instanceof CommanderError) {
      process.exitCode = error.exitCode === 0 ? EXIT.ok : EXIT.usageError;
      return;
    }
    throw error;
  }
}

function applyExitOverride(command: Command): void {
  command.exitOverride();
  for (const child of command.commands) applyExitOverride(child);
}
