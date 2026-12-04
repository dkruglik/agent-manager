// The repository's verify command: the checks CI and the definition of done rely
// on, in order, stopping at the first failure.
//
//   npm run verify            (from the repository root)
//
// Step 1 fails when the Claude and Vibe mirrors drift from .cursor/, before any
// suite runs. Step 2 runs the script tests that npm test does not discover.
// Step 3 lints web/ (errors fail; the React Compiler-model rules only warn, see
// web/eslint.config.mjs). Step 4 is the full suite (server, web, web typecheck).
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const VERIFY_STEPS = [
  {
    name: "ai rules drift",
    cmd: [process.execPath, "scripts/sync-ai-rules.mjs", "--check"],
  },
  {
    name: "script tests",
    cmd: [process.execPath, "--test", "scripts/sync-ai-rules.test.mjs", "scripts/verify.test.mjs"],
  },
  {
    name: "web lint",
    cmd: ["npm", "--prefix", "web", "run", "lint"],
  },
  {
    name: "test suites",
    cmd: ["npm", "test"],
  },
];

function defaultRun(step) {
  const [command, ...args] = step.cmd;
  const result = spawnSync(command, args, { cwd: REPO, stdio: "inherit" });
  return { status: result.status ?? 1 };
}

export function runVerify(steps, run = defaultRun, log = console.log) {
  for (const step of steps) {
    log(`\n=== verify: ${step.name} ===`);
    const { status } = run(step);
    if (status !== 0) {
      log(`\n=== verify summary ===\nverify failed at: ${step.name} (exit ${status})`);
      return { ok: false, failed: step.name, status };
    }
  }
  log("\n=== verify summary ===\nverify passed");
  return { ok: true };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const result = runVerify(VERIFY_STEPS);
  process.exitCode = result.ok ? 0 : 1;
}
