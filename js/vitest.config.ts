import { defineConfig } from "vitest/config";

// The browser tests launch and close Chromium in their hooks, some in the test itself: on a busy
// machine a launch or a close passes vitest's defaults (5 s a test, 10 s a hook). These bound the
// harness only: the budgets a test checks (readWithin, timeoutMs) are its own.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
