#!/usr/bin/env node
/**
 * The command line of `@delta-qa/vision`, the same for every language of the Vision SDK:
 * `npx @delta-qa/vision wait --commit <sha> [--timeout <seconds>]` ({@link runCli}).
 */
import { EXIT, runCli } from "./cli/wait.js";

runCli(process.argv.slice(2), {
  env: process.env,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // A failure the command did not foresee: shown whole, never a passing exit.
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = EXIT.error;
  },
);
