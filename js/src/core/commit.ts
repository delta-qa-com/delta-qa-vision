import { setTimeout as sleep } from "node:timers/promises";
import type { CommitDetail } from "./contract.js";
import { CommitWaitTimeoutError } from "./errors.js";
import type { VisionGate } from "./gate.js";

/** The wait for the result of a commit: bounded, read again at an interval. */
export interface CommitWait {
  /** The longest wait, in ms, readings and pauses included; above 0. */
  readonly timeoutMs: number;
  /** The pause between two readings, in ms. */
  readonly pollIntervalMs: number;
}

/** 30 minutes, a reading every 5 seconds. */
export const DEFAULT_COMMIT_WAIT: CommitWait = { timeoutMs: 30 * 60 * 1000, pollIntervalMs: 5_000 };

/** The statuses of a commit that let a CI pass: NEW and PASSED. Any other fails it, one the SDK does not know included. */
export const PASSING_STATUSES: readonly string[] = ["NEW", "PASSED"];

/**
 * Reads a commit (`GET /commits/{commit}`) until its status is no longer RUNNING, within
 * `wait.timeoutMs` — a reading that does not answer is cut at the bound too.
 *
 * @returns the commit as last read, its status anything but RUNNING
 * @throws CommitWaitTimeoutError when the wait runs out
 * @throws DeltaQaApiError when Delta-QA refuses a reading — COMMIT_NOT_FOUND when no check carries the commit
 * @throws DeltaQaUnreachableError when a reading gets no answer
 */
export async function waitForCommit(gate: VisionGate, commit: string, wait: CommitWait = DEFAULT_COMMIT_WAIT): Promise<CommitDetail> {
  if (!(wait.timeoutMs > 0) || !Number.isFinite(wait.timeoutMs) || !(wait.pollIntervalMs >= 0)) {
    throw new RangeError(
      `The wait for a commit needs a timeoutMs above 0 and a pollIntervalMs of 0 or more, got ${wait.timeoutMs} and ${wait.pollIntervalMs}`,
    );
  }
  const deadline = Date.now() + wait.timeoutMs;
  let last: CommitDetail | undefined;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new CommitWaitTimeoutError(commit, wait.timeoutMs, last?.status);
    }
    const signal = AbortSignal.timeout(remaining);
    try {
      last = await gate.readCommit(commit, signal);
    } catch (error) {
      if (signal.aborted) {
        throw new CommitWaitTimeoutError(commit, wait.timeoutMs, last?.status, { cause: error });
      }
      throw error;
    }
    if (last.status !== "RUNNING") {
      return last;
    }
    await sleep(Math.min(wait.pollIntervalMs, Math.max(deadline - Date.now(), 0)));
  }
}
