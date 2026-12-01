/**
 * Day 7 - Failing-Test Scenario Demonstration
 * Context: Fitness Coaching App (Workout Plans and Progress Analytics)
 *
 * Simulates a developer introducing a breaking regression in a Pull Request:
 *   Bad Change: `calculateSessionAnalytics` accidentally omits `setsCompleted`
 *   when computing `totalVolumeLoadKg` (`repsCompleted * weightKg` instead of
 *   `setsCompleted * repsCompleted * weightKg`).
 *
 * Demonstrates how the CI test gate catches the arithmetic regression, fails
 * with a non-zero exit code (1), and prevents GitHub from merging the PR.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const divider = "═".repeat(82);
const subDivider = "─".repeat(82);

// Broken implementation simulating a bad PR commit in src/utils/fitnessAnalytics.js
function buggyCalculateSessionAnalytics(logData) {
  // BUG: Omitted `ex.setsCompleted *` in progressive overload volume calculation
  const totalVolumeLoadKg = logData.completedExercises.reduce(
    (total, ex) => total + ex.repsCompleted * ex.weightKg,
    0
  );

  const trainingStrainIndex = Number(
    (logData.durationMinutes * (logData.perceivedRpe / 10)).toFixed(1)
  );

  return {
    totalVolumeLoadKg,
    trainingStrainIndex,
    estimatedEnergyExpenditureKcal:
      logData.caloriesBurned !== undefined
        ? logData.caloriesBurned
        : Math.round(logData.durationMinutes * 7.5),
  };
}

function runFailingDemo() {
  const logs = [];
  const log = (msg = "") => {
    console.log(msg);
    logs.push(msg);
  };

  log(divider);
  log("   DAY 7: CI FAILING-TEST SCENARIO (BAD CHANGE BLOCKING DEMONSTRATION)   ");
  log("   Context: Fitness Coaching App (Workout Plans & Progress Analytics)       ");
  log(divider);
  log();
  log("[PR DIFF SIMULATION] Incoming commit modifies src/utils/fitnessAnalytics.js:");
  log("  - total + ex.setsCompleted * ex.repsCompleted * ex.weightKg");
  log("  + total + ex.repsCompleted * ex.weightKg   <-- REGRESSION: dropped setsCompleted!");
  log();
  log("[CI STEP] Running Fitness Coaching CI Test Suite...");
  log(subDivider);

  let exitCode = 0;

  try {
    const sampleSession = {
      durationMinutes: 60,
      perceivedRpe: 8.5,
      caloriesBurned: 480,
      completedExercises: [
        { name: "Back Squat", setsCompleted: 4, repsCompleted: 8, weightKg: 100 }, // 3200 kg
        { name: "Bench Press", setsCompleted: 3, repsCompleted: 10, weightKg: 80 }, // 2400 kg
      ],
    };

    const computed = buggyCalculateSessionAnalytics(sampleSession);

    // CI assertion checks total progressive overload volume load (3200 + 2400 = 5600 kg)
    assert.equal(
      computed.totalVolumeLoadKg,
      5600,
      `Volume Load regression: expected 5600 kg (4x8x100 + 3x10x80), received ${computed.totalVolumeLoadKg} kg`
    );
  } catch (err) {
    exitCode = 1;
    log("  ✖ [FAIL] Test: computes progressive overload volume load and training strain index");
    log(`           ${err.name} [${err.code}]: ${err.message}`);
    log(`           Expected: ${err.expected} kg`);
    log(`           Actual:   ${err.actual} kg (under-counted by ${err.expected - err.actual} kg!)`);
  }

  log(subDivider);
  log();
  log(`[CI GATE RESULT] Process exiting with code ${exitCode} (FAILURE).`);
  log("  • GitHub Actions step 'Run Fitness Coaching CI unit & edge-case tests' marked FAILED.");
  log("  • Dependent jobs are skipped/aborted and Branch Protection blocks 'Merge pull request'.");
  log("  • Bad progressive-overload analytics cannot reach 'main' or corrupt athlete dashboards.");
  log(divider);

  const outPath = path.join(__dirname, "../../test-output-day7-fail-demo.txt");
  fs.writeFileSync(outPath, logs.join("\n"), "utf-8");

  process.exit(exitCode);
}

runFailingDemo();
