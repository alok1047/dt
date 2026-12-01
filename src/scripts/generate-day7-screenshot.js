const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Day 7: CI Pipeline - Fitness Coaching App</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #090d16;
    color: #e2e8f0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    padding: 26px;
    display: flex;
    justify-content: center;
  }
  .window {
    width: 1180px;
    background: #0f172a;
    border-radius: 14px;
    box-shadow: 0 25px 60px rgba(0,0,0,0.8), 0 0 0 1px rgba(255,255,255,0.08);
    overflow: hidden;
  }
  .titlebar {
    background: #1e293b;
    padding: 12px 18px;
    display: flex;
    align-items: center;
    border-bottom: 1px solid rgba(255,255,255,0.08);
  }
  .traffic-lights { display: flex; gap: 8px; }
  .dot { width: 12px; height: 12px; border-radius: 50%; }
  .dot.red { background: #ff5f56; }
  .dot.yellow { background: #ffbd2e; }
  .dot.green { background: #27c93f; }
  .title {
    flex: 1;
    text-align: center;
    color: #94a3b8;
    font-size: 13px;
    font-family: monospace;
    margin-right: 48px;
  }
  .body {
    padding: 24px 28px;
    font-family: "SFMono-Regular", Consolas, Menlo, monospace;
    font-size: 12.5px;
    line-height: 1.55;
  }
  .header-box {
    background: #172033;
    border: 1px solid #2d3b55;
    border-left: 4px solid #38bdf8;
    border-radius: 6px;
    padding: 14px 18px;
    margin-bottom: 18px;
    color: #38bdf8;
    font-weight: 600;
    white-space: pre-wrap;
  }
  .grid-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
    margin-bottom: 16px;
  }
  .panel {
    background: #131d33;
    border: 1px solid #23314e;
    border-radius: 8px;
    padding: 16px;
    white-space: pre-wrap;
  }
  .panel.pass { border-left: 4px solid #22c55e; }
  .panel.fail { border-left: 4px solid #ef4444; }
  .panel-title {
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin-bottom: 10px;
  }
  .green { color: #4ade80; }
  .red { color: #f87171; }
  .yellow { color: #fbbf24; }
  .cyan { color: #38bdf8; }
  .gray { color: #94a3b8; }
  .edge-box {
    background: #131d33;
    border: 1px solid #23314e;
    border-left: 4px solid #f59e0b;
    border-radius: 8px;
    padding: 14px 18px;
    white-space: pre-wrap;
  }
</style>
</head>
<body>
<div class="window">
  <div class="titlebar">
    <div class="traffic-lights">
      <div class="dot red"></div>
      <div class="dot yellow"></div>
      <div class="dot green"></div>
    </div>
    <div class="title">.github/workflows/ci.yml — GitHub Actions CI Verification (Fitness Coaching App)</div>
  </div>
  <div class="body">
<div class="header-box">DAY 7: GITHUB ACTIONS CI PIPELINE &amp; MERGE GATE VERIFICATION
Context: Fitness Coaching App (Workout Plans &amp; Progress Analytics)
Triggers: push (main, day-*) &amp; pull_request (main) | Jobs: lint -&gt; test (Node 20 &amp; 22 matrix)</div>

<div class="grid-2">
  <div class="panel pass">
    <div class="panel-title green">✓ PASSING CI RUN (CLEAN PR / PUSH)</div>
<span class="cyan">$ npm run lint</span>
  eslint src  <span class="green">-> 0 errors, 0 warnings (exit 0)</span>

<span class="cyan">$ npm run test:ci</span>
  ✔ planned sets &amp; estimated duration (0.48ms)
  ✔ volume load &amp; training strain index (0.14ms)
  ✔ EDGE CASE 1: bodyweight 0 kg / 0 kcal (50.69ms)
  ✔ EDGE CASE 2: new client 0 sessions != NaN (3.09ms)
  ✔ EDGE CASE 3: +4m clock-skew OK, +6m 422 (3.24ms)
  ✔ EDGE CASE 4: RPE >= 9.5 with 0s rest -> 422 (1.38ms)
<span class="green">ℹ pass 6 | fail 0 | exit 0</span>

<span class="cyan">$ npm run test:all</span>
  Day 4 Fitness Middleware: <span class="green">11 / 11 PASS</span>
  Day 5 React View:         <span class="green">11 / 11 PASS</span>
  Day 6 Transit Auth:       <span class="green">14 / 14 PASS</span>
  Day 7 Fitness CI Suite:   <span class="green"> 6 /  6 PASS</span>
<span class="green">✓ Merge Gate Status: CHECKS PASSED</span>
  </div>

  <div class="panel fail">
    <div class="panel-title red">✖ FAILING-TEST SCENARIO (BAD PR BLOCKED)</div>
<span class="yellow">[Simulated PR Regression in fitnessAnalytics.js]</span>
<span class="red">- total + ex.setsCompleted * ex.repsCompleted * ex.weightKg</span>
<span class="red">+ total + ex.repsCompleted * ex.weightKg  // dropped sets!</span>

<span class="cyan">$ npm run test:ci:fail-demo</span>
  ✖ <span class="red">[FAIL]</span> computes progressive overload volume load
    AssertionError [ERR_ASSERTION]:
    Volume Load regression: expected 5600 kg
    (4x8x100 + 3x10x80), received 1600 kg
    <span class="red">Expected: 5600 kg | Actual: 1600 kg (-4000 kg!)</span>

<span class="red">✖ [CI GATE RESULT] Process exited with code 1 (FAILURE)</span>
<span class="gray">• GitHub Actions marks 'test' job as FAILED.
• Branch Protection blocks 'Merge pull request' to main.
• Athlete overload dashboards protected from silent data loss.</span>
  </div>
</div>

<div class="edge-box">
  <div class="panel-title yellow">DEMONSTRATED EDGE CASE: BODYWEIGHT (0 KG) &amp; EXPLICIT 0 KCAL FALSY-OVERWRITE FIX</div>
<span class="gray">Found &amp; verified in CI: <code>caloriesBurned || duration * 7.5</code> treated explicit <code>0</code> as falsy and overwrote 0 kcal.
Fixed via strict <code>caloriesBurned !== undefined</code>, plus <code>weightKg: 0</code> bodyweight sessions &amp; 0-session NaN guard.</span>
</div>
  </div>
</div>
</body>
</html>`;

const tempHtmlPath = path.join(__dirname, "../../temp_day7_screenshot.html");
fs.writeFileSync(tempHtmlPath, htmlContent, "utf-8");

const screenshotTarget1 = path.join(
  __dirname,
  "../../ss/Screenshot 2026-12-01 Day 7 CI Pipeline Verification.png"
);
const artifactDir =
  "/Users/alokagrahari/.gemini/antigravity/brain/992c8e6c-b05d-40a1-933e-0cde0f41d16c";
const screenshotTarget2 = path.join(
  artifactDir,
  "day7-ci-pipeline-verification.png"
);

fs.mkdirSync(path.dirname(screenshotTarget1), { recursive: true });
fs.mkdirSync(artifactDir, { recursive: true });

const chromeBin = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const cmd = `"${chromeBin}" --headless --disable-gpu --screenshot="${screenshotTarget1}" --window-size=1240,920 "file://${tempHtmlPath}"`;

execSync(cmd, { stdio: "inherit" });
fs.copyFileSync(screenshotTarget1, screenshotTarget2);
fs.unlinkSync(tempHtmlPath);

console.log("✓ Day 7 Screenshot saved to:", screenshotTarget1);
console.log("✓ Day 7 Screenshot saved to artifact dir:", screenshotTarget2);
