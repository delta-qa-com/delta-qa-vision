import { parseArgs } from "node:util";
import { DEFAULT_COMMIT_WAIT, PASSING_STATUSES, waitForCommit, type CommitWait } from "../core/commit.js";
import type { CommitDetail, Environment } from "../core/contract.js";
import { DeltaQaApiError } from "../core/errors.js";
import { VisionGate } from "../core/gate.js";
import type { Env } from "../core/settings.js";

/** Where the command reads the commit when `--commit` is not given. */
export const COMMIT_VARIABLE = "DELTAQA_COMMIT";

/** The command line, as `--help` and every refusal of a usage show it. */
export const USAGE = "Usage: npx @delta-qa/vision wait --commit <sha> [--timeout <seconds>]";

/** What the command exits with: the commit passed, it did not, or the command could not say. */
export const EXIT = { passed: 0, failed: 1, error: 2 } as const;

/** What the command reads and writes: its environment, and its two streams. */
export interface CliIo {
  readonly env: Env;
  /** A line of the standard output. */
  out(line: string): void;
  /** A line of the standard error. */
  err(line: string): void;
}

/**
 * The command line of the Vision SDK — `wait`, the last step of a CI: reads the commit
 * (`GET /commits/{commit}`) every 5 seconds until no check of it is compared any more, then prints one
 * line per check, the checks not rendered, and the status of the commit.
 *
 * The commit is `--commit`, else {@link COMMIT_VARIABLE}; the key `DELTAQA_API_KEY`, the server
 * `DELTAQA_SERVER_URL`, as the SDK reads them. The wait is 30 minutes, `--timeout` its seconds.
 *
 * @param args the arguments after the program: `wait --commit <sha> [--timeout <seconds>]`
 * @param wait the pause between two readings — the tests shorten it; the bound is `--timeout`'s
 * @returns 0 when the commit is PASSED or NEW; 1 when it is UNRESOLVED, REJECTED, FAILED or a status the
 *   SDK does not know, or when Delta-QA received no check for it; 2 when the command is misused, the
 *   environment is wrong, the wait runs out, or Delta-QA cannot be read — each said on the standard error
 */
export async function runCli(args: readonly string[], io: CliIo, wait: Pick<CommitWait, "pollIntervalMs"> = DEFAULT_COMMIT_WAIT): Promise<number> {
  let parsed: ReturnType<typeof parseCommand>;
  try {
    parsed = parseCommand(args);
  } catch (error) {
    io.err(`${(error as Error).message}\n${USAGE}`);
    return EXIT.error;
  }
  if (parsed === "help") {
    io.out(USAGE);
    return EXIT.passed;
  }
  const commit = parsed.commit ?? io.env[COMMIT_VARIABLE];
  if (commit === undefined || commit === "") {
    io.err(`No commit to wait for: give --commit <sha>, or set ${COMMIT_VARIABLE}\n${USAGE}`);
    return EXIT.error;
  }
  let detail: CommitDetail;
  try {
    const gate = VisionGate.fromEnvironment(io.env);
    detail = await waitForCommit(gate, commit, { timeoutMs: parsed.timeoutMs, pollIntervalMs: wait.pollIntervalMs });
  } catch (error) {
    if (error instanceof DeltaQaApiError && error.code === "COMMIT_NOT_FOUND") {
      io.err(`Delta-QA: no check was received for commit ${commit} — ${error.message}`);
      return EXIT.failed;
    }
    io.err(error instanceof Error ? error.message : String(error));
    return EXIT.error;
  }
  for (const check of detail.checks) {
    io.out(`${check.result.padEnd(10)} ${checkOf(check.testName, check.name, check.environment)}  ${check.comparisonUrl}`);
  }
  if (detail.notRendered.length > 0) {
    io.out("Not rendered — held by the reference, not sent by this commit:");
    for (const missing of detail.notRendered) {
      io.out(`${"-".padEnd(10)} ${checkOf(missing.testName, missing.name, missing.environment)}`);
    }
  }
  io.out(`Commit ${detail.commit}: ${detail.status}`);
  return PASSING_STATUSES.includes(detail.status) ? EXIT.passed : EXIT.failed;
}

/** A check as a line names it: its test, its name, its size. */
function checkOf(testName: string, name: string | undefined, environment: Environment): string {
  return `${testName} › ${name ?? "(no name)"}  ${environment.width}×${environment.height}`;
}

/**
 * The command and its options, or `"help"`.
 *
 * @throws TypeError naming what is wrong: no command, an unknown one, an unknown option, a timeout that
 *   is not a number of seconds above 0
 */
function parseCommand(args: readonly string[]): "help" | { commit?: string; timeoutMs: number } {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    strict: true,
    options: { commit: { type: "string" }, timeout: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help === true) {
    return "help";
  }
  const [command, ...extra] = positionals;
  if (command !== "wait") {
    throw new TypeError(command === undefined ? "No command given" : `Unknown command: ${command}`);
  }
  if (extra.length > 0) {
    throw new TypeError(`Unexpected argument: ${extra.join(" ")}`);
  }
  let timeoutMs = DEFAULT_COMMIT_WAIT.timeoutMs;
  if (values.timeout !== undefined) {
    const seconds = Number(values.timeout);
    if (values.timeout.trim() === "" || !Number.isFinite(seconds) || seconds <= 0) {
      throw new TypeError(`--timeout is a number of seconds above 0, got "${values.timeout}"`);
    }
    timeoutMs = seconds * 1000;
  }
  return values.commit === undefined ? { timeoutMs } : { commit: values.commit, timeoutMs };
}
