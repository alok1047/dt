# Day 7 – GitHub Actions CI Pipeline

## Context: Fitness Coaching App (Workout Plans & Progress Analytics)
Automated Continuous Integration (CI) gate protecting the Fitness Coaching API ([fitnessRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/routes/fitnessRoutes.js), [fitnessSchemas.js](file:///Users/alokagrahari/Downloads/DT/src/schemas/fitnessSchemas.js), and [fitnessAnalytics.js](file:///Users/alokagrahari/Downloads/DT/src/utils/fitnessAnalytics.js)) against regressions in workout validation, progressive overload math, and analytics edge cases.

---

## 1. GitHub Actions Workflow ([ci.yml](file:///Users/alokagrahari/Downloads/DT/.github/workflows/ci.yml))

```mermaid
flowchart LR
    Trigger["Trigger:\npush (main, day-*)\npull_request (main)"] --> Lint["Job 1: lint (Node 22)\nnpm install\nnpm run lint (ESLint)"]
    Lint -->|pass| Test20["Job 2a: test (Node 20)\nnpm install\nnpm run test:ci + test:all"]
    Lint -->|pass| Test22["Job 2b: test (Node 22)\nnpm install\nnpm run test:ci + test:all"]
    Lint -->|exit != 0| Block["Merge Blocked\nPR Status Check Red"]
    Test20 -->|exit != 0| Block
    Test22 -->|exit != 0| Block
    Test20 -->|pass| Allow["PR Eligible to Merge"]
    Test22 -->|pass| Allow
```

### Workflow Highlights:
- **Triggers**: Runs automatically on `push` (`main`, `day-*`) and `pull_request` (`main`), plus `workflow_dispatch` with an optional `simulate_failing_test` toggle.
- **Stage 1 (`lint` job)**: Installs dependencies cleanly (`npm install --no-audit --no-fund`) and executes `npm run lint` (`eslint src` using [eslint.config.js](file:///Users/alokagrahari/Downloads/DT/eslint.config.js)). Note: `npm install` is used intentionally because `package-lock.json` is listed in `.gitignore`.
- **Stage 2 (`test` job, `needs: lint`)**: Runs across a **Node.js `[20, 22]` matrix** (`fail-fast: false`), running both the Fitness Coaching CI suite (`npm run test:ci` via `node --test`) and the full regression suite (`npm run test:all`).

---

## 2. How the Pipeline Blocks Bad Changes

1. **Non-Zero Exit Code Enforcement**:
   - ESLint exits with code `1` on syntax bugs, undefined symbols, or strict equality (`===`) violations.
   - `node --test` (used in `test-day7-ci-fitness.js`) and all test runners (`test-day4-fitness.js`, `test-day5-react.js`, `test-day6-auth.js`) set a non-zero exit code whenever `passedTests !== totalTests`.
2. **Job Dependency Gate (`needs: lint`)**:
   - If linting fails, GitHub Actions skips downstream test jobs immediately, conserving runner minutes and surfacing the static-analysis failure on the PR.
3. **Branch Protection Rule on `main`**:
   - Requiring `Code Quality & ESLint` and `Fitness Coaching Tests (Node 20 / 22)` status checks before merging prevents any PR with broken progressive overload calculations or bypassed safety validations from landing on `main`.

---

## 3. Failing-Test Scenario (Simulated Bad PR)

Implemented in [demo-ci-failure.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/demo-ci-failure.js) (`npm run test:ci:fail-demo`):

- **Simulated Bad Change**: A contributor modifies `calculateSessionAnalytics` in [fitnessAnalytics.js](file:///Users/alokagrahari/Downloads/DT/src/utils/fitnessAnalytics.js) and accidentally drops `ex.setsCompleted *` from the progressive overload volume formula:
  ```diff
  - (total, ex) => total + ex.setsCompleted * ex.repsCompleted * ex.weightKg,
  + (total, ex) => total + ex.repsCompleted * ex.weightKg,
  ```
- **Observed CI Failure Output** (from [test-output-day7-fail-demo.txt](file:///Users/alokagrahari/Downloads/DT/test-output-day7-fail-demo.txt)):
  ```text
  ✖ [FAIL] Test: computes progressive overload volume load and training strain index
           AssertionError [ERR_ASSERTION]: Volume Load regression: expected 5600 kg (4x8x100 + 3x10x80), received 1600 kg
           Expected: 5600 kg
           Actual:   1600 kg (under-counted by 4000 kg!)

  [CI GATE RESULT] Process exiting with code 1 (FAILURE).
  ```
- Because the process exits with code `1`, GitHub Actions marks the `test` step failed and blocks the PR merge before athlete workload dashboards can be corrupted.

---

## 4. Demonstrated Edge Case: Bodyweight (`0 kg`) & Explicit `0 kcal` Falsy-Overwrite Bug

While extracting pure analytics helpers for the CI test suite ([test-day7-ci-fitness.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/test-day7-ci-fitness.js)), testing boundary inputs surfaced a subtle JavaScript falsy-value bug:
- **Edge Case**: A client logs a **bodyweight-only mobility/calisthenics session** (`weightKg: 0`) with explicit `caloriesBurned: 0`.
- **Previous Risk**: Using `logData.caloriesBurned || Math.round(logData.durationMinutes * 7.5)` treated `0` as falsy and silently overwrote `0` with `188 kcal`.
- **Fix & CI Guard**: Replaced with `logData.caloriesBurned !== undefined` in [fitnessAnalytics.js](file:///Users/alokagrahari/Downloads/DT/src/utils/fitnessAnalytics.js) and added regression coverage in `EDGE CASE 1`, alongside:
  - `EDGE CASE 2`: New client with `0` sessions returns `averagePerceivedRpe: 0` (guards against `0 / 0 = NaN`).
  - `EDGE CASE 3`: 5-minute clock-skew boundary on `sessionDate` (`+4m` accepted `201`, `+6m` rejected `422`).
  - `EDGE CASE 4`: Physiological safety check rejecting `targetRpe >= 9.5` with `restSeconds: 0`.

---

## 5. Verification Evidence

- **Passing CI checks** (`npm run lint && npm run test:ci && npm run test:all`):
  - `eslint src` -> **0 errors, 0 warnings**
  - `test-day7-ci-fitness.js` -> **6 / 6 passed**
  - `test-day4-fitness.js` -> **11 / 11 passed**
  - `test-day5-react.js` -> **11 / 11 passed**
  - `test-day6-auth.js` -> **14 / 14 passed**
- **Failing-test gate verification** (`npm run test:ci:fail-demo`):
  - Exited with **`EXIT_CODE=1`** and flagged the `4000 kg` progressive overload under-count.
- **Visual Proof**: [Screenshot 2026-12-01 Day 7 CI Pipeline Verification.png](file:///Users/alokagrahari/Downloads/DT/ss/Screenshot%202026-12-01%20Day%207%20CI%20Pipeline%20Verification.png)
- **Failure Log**: [test-output-day7-fail-demo.txt](file:///Users/alokagrahari/Downloads/DT/test-output-day7-fail-demo.txt)
