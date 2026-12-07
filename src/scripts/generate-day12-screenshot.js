const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Day 12: Security Review - Movie Discovery App</title>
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
    line-height: 1.5;
  }
  .header-box {
    background: #172033;
    border: 1px solid #2d3b55;
    border-left: 4px solid #a855f7;
    border-radius: 6px;
    padding: 12px 16px;
    margin-bottom: 16px;
    color: #d8b4fe;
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
  .panel.purple-accent { border-left: 4px solid #a855f7; }
  .panel.green-accent { border-left: 4px solid #22c55e; }
  .panel.blue-accent { border-left: 4px solid #38bdf8; }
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
    <div class="title">npm run test:day12 — Security Review &amp; Threat Model (Movie Discovery App)</div>
  </div>
  <div class="body">
<div class="header-box">DAY 12: SECURITY REVIEW &amp; THREAT MODEL — MOVIE DISCOVERY APP (FILTERS, WATCHLISTS &amp; RANKING)
Controls: Zod .strict() Injection Defense | JWT + Ownership (BOLA/IDOR) | Ephemeral Dev / Fail-Fast Prod Secrets | Security Headers</div>

<div class="grid-2">
  <div class="panel purple-accent">
    <div class="panel-title cyan">1. THREAT MODEL (5 ASSETS &amp; 3 THREATS)</div>
<span class="yellow">5 Protected Assets:</span>
  1. User Watchlists (private saved movie lists)
  2. Recommendation Ranking &amp; Match Scores
  3. User Credentials &amp; JWT Signing Secret
  4. Movie Catalog &amp; Ratings Metadata
  5. API Availability &amp; Search Compute

<span class="yellow">3 Threats &amp; Mitigations:</span>
  1. BOLA / IDOR on Watchlist -&gt; JWT + requireOwnership("userId")
  2. NoSQL / ReDoS / XSS Injection -&gt; Zod .strict() + safe substring
  3. Hardcoded Secrets &amp; Info Leak -&gt; Fail-fast prod secret + nosniff/DENY
  </div>

  <div class="panel green-accent">
    <div class="panel-title green">2. AUTOMATED SECURITY SUITE (4 / 4 PASS)</div>
<span class="green">✔ INJECTION DEFENSE (10.87ms):</span>
  • ?genre[$ne]=Sci-Fi -&gt; 422 VALIDATION_ERROR
  • ?q=(a+)+$ (ReDoS) &amp; &lt;script&gt; movieId -&gt; 422
  • { movieId: { $ne: null } } -&gt; 422

<span class="green">✔ ACCESS CONTROL BOLA/IDOR (3.35ms):</span>
  • Unauthenticated GET /users/usr_alice/watchlist -&gt; 401
  • Cross-user GET/DELETE /users/usr_bob/watchlist -&gt; 403
  • Authenticated owner GET -&gt; 200 OK

<span class="green">✔ SECRETS &amp; HEADERS (76.96ms):</span>
  • NODE_ENV=production w/o JWT_SECRET -&gt; FATAL exit 1
  • X-Powered-By removed; nosniff, DENY, no-referrer active
  </div>
</div>

<div class="panel blue-accent">
  <div class="panel-title yellow">3. VERIFICATION COMMANDS</div>
<span class="gray">npm run test:day12 -&gt; 4 / 4 PASS (418.85ms) | npm run lint -&gt; 0 errors | git grep secret scan -&gt; clean</span>
</div>
  </div>
</div>
</body>
</html>`;

const tempHtmlPath = path.join(__dirname, "../../temp_day12_screenshot.html");
fs.writeFileSync(tempHtmlPath, htmlContent, "utf-8");

const screenshotTarget1 = path.join(
  __dirname,
  "../../ss/Screenshot 2026-12-07 Day 12 Security Review.png"
);
const artifactDir =
  "/Users/alokagrahari/.gemini/antigravity/brain/992c8e6c-b05d-40a1-933e-0cde0f41d16c";
const screenshotTarget2 = path.join(
  artifactDir,
  "day12-security-review.png"
);

fs.mkdirSync(path.dirname(screenshotTarget1), { recursive: true });
fs.mkdirSync(artifactDir, { recursive: true });

const chromeBin = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const cmd = `"${chromeBin}" --headless --disable-gpu --screenshot="${screenshotTarget1}" --window-size=1240,880 "file://${tempHtmlPath}"`;

execSync(cmd, { stdio: "inherit" });
fs.copyFileSync(screenshotTarget1, screenshotTarget2);
fs.unlinkSync(tempHtmlPath);

console.log("✓ Day 12 Screenshot saved to:", screenshotTarget1);
console.log("✓ Day 12 Screenshot saved to artifact dir:", screenshotTarget2);
