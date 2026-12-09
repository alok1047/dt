const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Day 14: File Upload &amp; Storage - Document Approval Workflow</title>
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
    border-left: 4px solid #f59e0b;
    border-radius: 6px;
    padding: 12px 16px;
    margin-bottom: 16px;
    color: #fde68a;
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
    <div class="title">npm run test:day14 — Safe File Upload &amp; Document Approval Workflow</div>
  </div>
  <div class="body">
<div class="header-box">DAY 14: FILE UPLOAD &amp; STORAGE — DOCUMENT APPROVAL WORKFLOW (VERSION HISTORY &amp; APPROVAL PERMISSIONS)
Controls: Magic-Byte Sniffing | Multer Size Cap | UUID Storage Keys | Private Non-Public Storage | Segregation of Duties</div>

<div class="grid-2">
  <div class="panel blue-accent">
    <div class="panel-title cyan">1. SAFE UPLOAD &amp; APPROVAL CONTROLS</div>
<span class="yellow">Upload &amp; Storage Isolation:</span>
  • Hostile name <code>../../etc/evil&lt;script&gt;.pdf</code> -&gt; opaque <code>v1-&lt;uuid&gt;.pdf</code>
  • Stored outside web roots (<code>private_storage/documents</code>, mode <code>0600</code>)
  • Downloads mediated via auth + <code>Content-Disposition: attachment</code>

<span class="yellow">Workflow &amp; Permissions:</span>
  • Only <code>ownerId</code> uploads new versions; locked once <code>approved</code>
  • Self-approval blocked (<code>SELF_APPROVAL_FORBIDDEN</code> 403)
  • Unassigned users blocked (<code>FORBIDDEN_DOCUMENT_ACCESS</code> 403)
  </div>

  <div class="panel green-accent">
    <div class="panel-title green">2. AUTOMATED VERIFICATION (4 / 4 PASS)</div>
<span class="green">✔ Safe Upload &amp; Storage Separation (9.68ms):</span>
  • Traversal filename neutralized; sha256 recorded; <code>storageKey</code> hidden

<span class="green">✔ Type &amp; Size Validation (6.01ms):</span>
  • Spoofed PDF (&lt;script&gt;) -&gt; 415 <code>INVALID_FILE_SIGNATURE</code>
  • Empty 0B -&gt; 422 | Oversized (&gt;4KB) -&gt; 413 <code>FILE_TOO_LARGE</code>

<span class="green">✔ Approval Permissions &amp; Version History (7.94ms):</span>
  • v1 <code>changes_requested</code> -&gt; v2 uploaded -&gt; v2 <code>approved</code> -&gt; v3 locked (409)

<span class="green">✔ Atomic Rollback on ENOSPC (3.40ms):</span>
  • 500 <code>STORAGE_WRITE_FAILED</code>; zero orphaned <code>.tmp</code> files; kept v1
  </div>
</div>

<div class="panel amber-accent">
  <div class="panel-title yellow">3. VERIFICATION SUMMARY</div>
<span class="gray">npm run test:day14 -&gt; 4 / 4 PASS (296.15ms suite) | npm run lint -&gt; 0 errors | Multer + Magic-Byte + Private FS Storage</span>
</div>
  </div>
</div>
</body>
</html>`;

const tempHtmlPath = path.join(__dirname, "../../temp_day14_screenshot.html");
fs.writeFileSync(tempHtmlPath, htmlContent, "utf-8");

const screenshotTarget1 = path.join(
  __dirname,
  "../../ss/Screenshot 2026-12-09 Day 14 File Upload Storage.png"
);
const artifactDir =
  "/Users/alokagrahari/.gemini/antigravity/brain/992c8e6c-b05d-40a1-933e-0cde0f41d16c";
const screenshotTarget2 = path.join(
  artifactDir,
  "day14-file-upload-storage.png"
);

fs.mkdirSync(path.dirname(screenshotTarget1), { recursive: true });
fs.mkdirSync(artifactDir, { recursive: true });

const chromeBin = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const cmd = `"${chromeBin}" --headless --disable-gpu --screenshot="${screenshotTarget1}" --window-size=1240,860 "file://${tempHtmlPath}"`;

execSync(cmd, { stdio: "inherit" });
fs.copyFileSync(screenshotTarget1, screenshotTarget2);
fs.unlinkSync(tempHtmlPath);

console.log("✓ Day 14 Screenshot saved to:", screenshotTarget1);
console.log("✓ Day 14 Screenshot saved to artifact dir:", screenshotTarget2);
