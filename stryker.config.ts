import type { PartialStrykerOptions } from "@stryker-mutator/api/core";

// WHY: Stryker does not look for a .ts config by itself, so every run has to name this file: `stryker run stryker.config.ts`.
export default {
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner"],
  mutate: [
    "src/lib/**/*.ts",
    "src/worker/lib/**/*.ts",
    "lib/**/*.ts",
    "tools/lib/**/*.ts",
  ],
  ignorePatterns: [
    // WHY: Claude Code keeps git worktrees of this repository in it.
    ".claude",
    // WHY: "public" plus a negation copies all of it.
    "public/*",
    "!public/game-version.json",
    "e2e",
    "tools/vanilla",
    "tools/fonts",
  ],
  // WHY: a missing file skips tsconfig preprocessing, which crashes on TypeScript 7 before Stryker 10.2.0.
  tsconfigFile: "no-such-tsconfig.json",
  // WHY: a diff may touch only files that no unit test imports.
  allowEmpty: true,
  reporters: ["clear-text", "html"],
  clearTextReporter: { logTests: false, reportTests: false },
} satisfies PartialStrykerOptions;
