/**
 * Day 8 - Linux / POSIX Troubleshooting & Movie Discovery Service Verification
 * Context: Movie Discovery App (Filters, Watchlists, and Recommendation Ranking)
 *
 * Automated verification of:
 * 1. Port conflict simulation (EADDRINUSE -> exit code 1 + error log)
 * 2. Shell inspection primitives (processes, disk, ports, permissions, logs)
 * 3. Log file permission error handling (chmod 0444 -> EACCES -> chmod 0644 recovery)
 * 4. Conflicting PID termination & Movie Discovery API recovery
 */

const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, execSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const SERVER_SCRIPT = path.join(__dirname, "../day8-movies/movieDiscoveryServer.js");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function waitForListening(proc, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Timed out waiting for service to listen")),
      timeoutMs
    );
    let output = "";
    const onData = (chunk) => {
      output += chunk.toString();
      if (output.includes("[LISTEN]")) {
        clearTimeout(timer);
        resolve(output);
      }
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", (c) => {
      output += c.toString();
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Service exited early with code ${code}: ${output}`));
    });
  });
}

describe("Day 8 - Linux/POSIX Troubleshooting & Movie Discovery Service", () => {
  const tempLogDir = fs.mkdtempSync(path.join(os.tmpdir(), "movie-logs-"));
  const logFile = path.join(tempLogDir, "movie-discovery.log");
  let rogueProc = null;
  let movieProc = null;

  after(() => {
    if (rogueProc && !rogueProc.killed) rogueProc.kill("SIGKILL");
    if (movieProc && !movieProc.killed) movieProc.kill("SIGKILL");
    fs.rmSync(tempLogDir, { recursive: true, force: true });
  });

  it("reproduces EADDRINUSE port conflict, inspects system state, resolves conflict, and verifies Movie Discovery API", async () => {
    const port = await getFreePort();

    // 1. Spawn a conflicting process holding the target port
    rogueProc = spawn(
      process.execPath,
      [
        "-e",
        `require('http').createServer((req,res)=>res.end('rogue')).listen(${port},'127.0.0.1',()=>console.log('ROGUE_READY')); setInterval(()=>{},60000);`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Rogue server did not start")), 3000);
      rogueProc.stdout.on("data", (d) => {
        if (d.toString().includes("ROGUE_READY")) {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    // 2. Attempt to start Movie Discovery Service on the occupied port -> must fail with exit code 1
    const failResult = await new Promise((resolve) => {
      const child = spawn(process.execPath, [SERVER_SCRIPT], {
        env: { ...process.env, MOVIE_SERVICE_PORT: String(port), MOVIE_LOG_DIR: tempLogDir },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c) => {
        stdout += c.toString();
      });
      child.stderr.on("data", (c) => {
        stderr += c.toString();
      });
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });

    assert.equal(failResult.code, 1);
    assert.ok(failResult.stderr.includes("EADDRINUSE"));
    assert.ok(!failResult.stdout.includes("[LISTEN]"));

    // 3. Verify 5 troubleshooting inspection commands work on the host OS
    const psOut = execSync("ps aux", { encoding: "utf-8" });
    assert.ok(psOut.includes(String(rogueProc.pid)));

    const dfOut = execSync("df -h .", { encoding: "utf-8" });
    assert.ok(dfOut.includes("Size") || dfOut.includes("Filesystem"));

    const lsOut = execSync(`ls -la "${tempLogDir}"`, { encoding: "utf-8" });
    assert.ok(lsOut.includes("movie-discovery.log"));

    const logContent = fs.readFileSync(logFile, "utf-8");
    assert.ok(logContent.includes("Bind failed (EADDRINUSE)"));

    // Port check (lsof on macOS / Linux, ss fallback on Linux)
    try {
      const portOut = execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN`, { encoding: "utf-8" });
      assert.ok(portOut.includes(String(rogueProc.pid)));
    } catch {
      const ssOut = execSync(`ss -tulpn | grep :${port}`, { encoding: "utf-8" });
      assert.ok(ssOut.includes(String(port)));
    }

    // 4. Terminate conflicting process and restart Movie Discovery Service cleanly
    rogueProc.kill("SIGTERM");
    await new Promise((resolve) => rogueProc.on("close", resolve));
    rogueProc = null;

    movieProc = spawn(process.execPath, [SERVER_SCRIPT], {
      env: { ...process.env, MOVIE_SERVICE_PORT: String(port), MOVIE_LOG_DIR: tempLogDir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForListening(movieProc);

    // 5. Verify Movie Discovery recommendation filtering & watchlist APIs work end-to-end
    const recRes = await fetch(
      `http://127.0.0.1:${port}/api/v1/movies/recommendations?genre=Sci-Fi&minRating=8.0&sortBy=matchScore`
    );
    assert.equal(recRes.status, 200);
    const recJson = await recRes.json();
    assert.equal(recJson.data.totalMatches, 2);
    assert.equal(recJson.data.appliedFilters.minRating, 8);
    assert.equal(recJson.data.recommendations[0].title, "Interstellar Horizon");

    const addRes = await fetch(`http://127.0.0.1:${port}/api/v1/movies/watchlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ movieId: "mov_02" }),
    });
    assert.equal(addRes.status, 201);
    const addJson = await addRes.json();
    assert.equal(addJson.data.added, "mov_02");
    assert.equal(addJson.data.count, 2);

    movieProc.kill("SIGTERM");
    await new Promise((resolve) => movieProc.on("close", resolve));
    movieProc = null;
  });

  it("handles permission error (chmod 0444 read-only log file) and recovers after chmod 0644", async () => {
    // Only test chmod behavior if not running as root (uid 0 bypasses file mode bits)
    if (typeof process.getuid === "function" && process.getuid() === 0) {
      return;
    }

    const permDir = fs.mkdtempSync(path.join(os.tmpdir(), "movie-perm-"));
    const permLog = path.join(permDir, "movie-discovery.log");
    fs.writeFileSync(permLog, "", "utf-8");
    fs.chmodSync(permLog, 0o444); // Read-only

    const port = await getFreePort();
    const child = spawn(process.execPath, [SERVER_SCRIPT], {
      env: { ...process.env, MOVIE_SERVICE_PORT: String(port), MOVIE_LOG_DIR: permDir },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    child.stderr.on("data", (c) => {
      stderr += c.toString();
    });

    await waitForListening(child);
    assert.ok(stderr.includes("LOG_WRITE_ERROR"));
    child.kill("SIGTERM");
    await new Promise((resolve) => child.on("close", resolve));

    // Fix permissions with chmod 0644 and confirm log writes succeed
    fs.chmodSync(permLog, 0o644);
    const port2 = await getFreePort();
    const child2 = spawn(process.execPath, [SERVER_SCRIPT], {
      env: { ...process.env, MOVIE_SERVICE_PORT: String(port2), MOVIE_LOG_DIR: permDir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForListening(child2);
    child2.kill("SIGTERM");
    await new Promise((resolve) => child2.on("close", resolve));

    const updatedLog = fs.readFileSync(permLog, "utf-8");
    assert.ok(updatedLog.includes("[LISTEN]"));

    fs.rmSync(permDir, { recursive: true, force: true });
  });
});
