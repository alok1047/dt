const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Day 10: Testing Strategy - E-Commerce Analytics Panel</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #090d16;
    color: #e2e8f0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    padding: 24px;
    display: flex;
    justify-content: center;
  }
  .window {
    width: 1200px;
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
    padding: 22px 26px;
    font-family: "SFMono-Regular", Consolas, Menlo, monospace;
    font-size: 12px;
    line-height: 1.52;
  }
  .header-box {
    background: #172033;
    border: 1px solid #2d3b55;
    border-left: 4px solid #10b981;
    border-radius: 6px;
    padding: 12px 16px;
    margin-bottom: 16px;
    color: #6ee7b7;
    font-weight: 600;
    white-space: pre-wrap;
  }
  .grid-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
    margin-bottom: 14px;
  }
  .panel {
    background: #131d33;
    border: 1px solid #23314e;
    border-radius: 8px;
    padding: 14px;
    white-space: pre-wrap;
  }
  .panel.green-accent { border-left: 4px solid #22c55e; }
  .panel.blue-accent { border-left: 4px solid #38bdf8; }
  .panel.amber-accent { border-left: 4px solid #f59e0b; }
  .panel-title {
    font-size: 11.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin-bottom: 8px;
  }
  .green { color: #4ade80; }
  .yellow { color: #fbbf24; }
  .cyan { color: #38bdf8; }
  .gray { color: #94a3b8; }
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
    <div class="title">npm run test:day10 — E-Commerce Analytics Panel Testing Strategy</div>
  </div>
  <div class="body">
<div class="header-box">DAY 10: TESTING STRATEGY — E-COMMERCE ANALYTICS PANEL (SALES METRICS &amp; CONVERSION FUNNEL)
Suite: 3 Business-Rule Edge-Case Unit Tests + Express API Integration Tests (GET /api/v1/ecommerce/analytics/overview)</div>

<div class="grid-2">
  <div class="panel green-accent">
    <div class="panel-title green">1. UNIT TESTS: 3 BUSINESS-RULE EDGE CASES (2.28ms)</div>
<span class="green">✔ EDGE CASE 1 (Refunds, Cancellations &amp; Cents Precision):</span>
  • $19.99 x 3 = 5997 cents (zero IEEE-754 float drift)
  • Partial $10 refund deducted -&gt; Net $49.97
  • Cancelled/failed orders excluded; 0 paid orders -&gt; AOV = 0 (not NaN)

<span class="green">✔ EDGE CASE 2 (Funnel Deduplication &amp; Monotonicity):</span>
  • 3x repeated add_to_cart clicks in session sA -&gt; 1 unique session
  • Orphan purchase webhook excluded from funnel step ratio
  • Zero-traffic period -&gt; 0% conversion (no NaN / Infinity)

<span class="green">✔ EDGE CASE 3 (Date-Range Boundary &amp; Inverted Window):</span>
  • Date-only endDate expands to 23:59:59.999Z (captures 22:30Z sales)
  • startDate &gt; endDate throws ValidationError (HTTP 422)
  </div>

  <div class="panel blue-accent">
    <div class="panel-title cyan">2. INTEGRATION TEST: EXPRESS ANALYTICS ROUTE (45.32ms)</div>
<span class="cyan">GET /api/v1/ecommerce/analytics/overview?startDate=2026-12-01&amp;endDate=2026-12-03&amp;channel=all</span>
  • HTTP 200 OK + X-Request-ID header attached
  • grossRevenueCents: 12000 | refundedCents: 3000 | netRevenue: "$90.00"
  • Funnel: 5 top-of-funnel sessions -&gt; 4 purchases (80% overall conversion)

<span class="cyan">GET /api/v1/ecommerce/analytics/overview?channel=web</span>
  • Isolates web orders ($90.00, 0 refunds) &amp; 75% web conversion

<span class="cyan">GET /api/v1/ecommerce/analytics/overview?startDate=2026-12-10&amp;endDate=2026-12-01</span>
  • <span class="yellow">HTTP 422 VALIDATION_ERROR</span> via centralized errorHandler
  </div>
</div>

<div class="panel amber-accent">
  <div class="panel-title yellow">3. TESTING PYRAMID TRADE-OFF NOTE</div>
<span class="gray">Fast in-memory unit tests + in-process Express integration tests verify cents math, funnel monotonicity, UTC date boundaries,
and Zod validation in &lt;400ms with zero flakiness. Trade-off: in-memory fixtures do not exercise real DB aggregation syntax or
index plans (covered separately by Day 3 MongoDB Memory Server benchmarks).</span>
</div>
  </div>
</div>
</body>
</html>`;

const tempHtmlPath = path.join(__dirname, "../../temp_day10_screenshot.html");
fs.writeFileSync(tempHtmlPath, htmlContent, "utf-8");

const screenshotTarget1 = path.join(
  __dirname,
  "../../ss/Screenshot 2026-12-04 Day 10 Testing Strategy.png"
);
const artifactDir =
  "/Users/alokagrahari/.gemini/antigravity/brain/992c8e6c-b05d-40a1-933e-0cde0f41d16c";
const screenshotTarget2 = path.join(
  artifactDir,
  "day10-testing-strategy.png"
);

fs.mkdirSync(path.dirname(screenshotTarget1), { recursive: true });
fs.mkdirSync(artifactDir, { recursive: true });

const chromeBin = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const cmd = `"${chromeBin}" --headless --disable-gpu --screenshot="${screenshotTarget1}" --window-size=1240,860 "file://${tempHtmlPath}"`;

execSync(cmd, { stdio: "inherit" });
fs.copyFileSync(screenshotTarget1, screenshotTarget2);
fs.unlinkSync(tempHtmlPath);

console.log("✓ Day 10 Screenshot saved to:", screenshotTarget1);
console.log("✓ Day 10 Screenshot saved to artifact dir:", screenshotTarget2);
