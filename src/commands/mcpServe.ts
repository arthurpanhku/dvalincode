import path from 'node:path';
import type { Command } from 'commander';
import { EXIT } from '../core/exitCodes.js';

import { runMcpStdio } from '../mcp/server.js';

type McpServeOptions = {
  workspace?: string[];
};

export function registerMcpServeCommand(program: Command): void {
  program
    .command('mcp-serve')
    .description('Serve task-level governed DvalinCode tools over stdio MCP')
    .option('--workspace <dir>', 'allowed workspace root (repeatable)', collect, [])
    .action(async (options: McpServeOptions) => {
      const cwd = process.cwd();
      const workspaces = options.workspace?.length
        ? options.workspace.map(workspace => path.resolve(workspace))
        : [cwd];
      try {
        await runMcpStdio({ cwd, workspaces });
      } catch (err) {
        console.error(`dvalincode mcp-serve: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = EXIT.runtimeError;
      }
    });
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}
