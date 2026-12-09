import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { VERIFY_STEPS, runVerify } from "./verify.mjs";

describe("runVerify", () => {
  it("runs every step in order and reports success when all pass", () => {
    const calls = [];
    const run = (step) => {
      calls.push(step.name);
      return { status: 0 };
    };
    const result = runVerify(
      [{ name: "a", cmd: ["x"] }, { name: "b", cmd: ["y"] }],
      run,
      () => {},
    );
    assert.deepEqual(calls, ["a", "b"]);
    assert.deepEqual(result, { ok: true });
  });

  it("stops at the first failing step and does not run the later ones", () => {
    const calls = [];
    const run = (step) => {
      calls.push(step.name);
      return { status: step.name === "drift" ? 1 : 0 };
    };
    const lines = [];
    const result = runVerify(
      [{ name: "drift", cmd: ["x"] }, { name: "suites", cmd: ["y"] }],
      run,
      (line) => lines.push(line),
    );
    assert.deepEqual(calls, ["drift"]);
    assert.deepEqual(result, { ok: false, failed: "drift", status: 1 });
    assert.ok(lines.some((line) => line.includes("verify failed at: drift (exit 1)")));
    assert.ok(!lines.some((line) => line.includes("verify passed")));
  });
});

describe("VERIFY_STEPS", () => {
  it("lints the web package before the test suites run", () => {
    const names = VERIFY_STEPS.map((step) => step.name);
    const lint = names.indexOf("web lint");
    assert.notEqual(lint, -1);
    assert.ok(lint < names.indexOf("test suites"), "lint must come before the test suites");
    assert.deepEqual(VERIFY_STEPS[lint].cmd, ["npm", "--prefix", "web", "run", "lint"]);
  });

  it("checks AI rule drift before any test suite runs", () => {
    const names = VERIFY_STEPS.map((step) => step.name);
    const drift = names.indexOf("ai rules drift");
    const suites = names.indexOf("test suites");
    assert.notEqual(drift, -1);
    assert.notEqual(suites, -1);
    assert.ok(drift < suites, "drift check must come before the test suites");
  });
});
