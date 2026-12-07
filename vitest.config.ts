import { defineConfig } from "vitest/config";

// The CLI's own suite. site/ and infra/pulumi are separate workspace packages with
// their own tests (`pnpm -r test`).
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Several files spawn the real router and wait on it; run one file at a time so
    // a busy machine does not turn those waits into timeouts.
    fileParallelism: false,
  },
});
