#!/usr/bin/env node
import { runDvalinCli } from './dvalinCli.js';
import { EXIT, UsageError } from './core/exitCodes.js';
import { PolicyLoadError } from './core/policy.js';

runDvalinCli(process.argv).catch(error => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`dvalin: ${message}`);
  process.exitCode = error instanceof UsageError || error instanceof PolicyLoadError ? error.exitCode : EXIT.runtimeError;
});
