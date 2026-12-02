#!/usr/bin/env node
/**
 * Standalone Movie Discovery Service Launcher
 * Context: Movie Discovery App (filters, watchlists, and recommendation ranking)
 *
 * Writes startup diagnostics, bind errors (EADDRINUSE / EACCES), and health events
 * to a dedicated log file so operators can troubleshoot port and permission issues.
 */

const fs = require("fs");
const http = require("http");
const path = require("path");
const createApp = require("../app");

const PORT = Number(process.env.MOVIE_SERVICE_PORT || 8085);
const LOG_DIR = process.env.MOVIE_LOG_DIR || path.join(__dirname, "../../logs");
const LOG_FILE = path.join(LOG_DIR, "movie-discovery.log");

function appendLog(level, message) {
  const line = `${new Date().toISOString()} [${level}] [pid=${process.pid}] ${message}\n`;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line, "utf-8");
  } catch (logErr) {
    console.error(`[LOG_WRITE_ERROR] Cannot write to ${LOG_FILE}: ${logErr.code || logErr.message}`);
  }
  if (level === "ERROR") {
    console.error(line.trim());
  } else {
    console.log(line.trim());
  }
}

function startMovieDiscoveryService() {
  const app = createApp({ silentLogger: true });
  const server = http.createServer(app);

  appendLog("INFO", `Starting Movie Discovery service on TCP port ${PORT}...`);

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      appendLog(
        "ERROR",
        `Bind failed (EADDRINUSE): TCP port ${PORT} is already in use. Inspect with 'lsof -nP -iTCP:${PORT} -sTCP:LISTEN' (Linux: 'ss -tulpn | grep :${PORT}').`
      );
    } else if (err.code === "EACCES") {
      appendLog(
        "ERROR",
        `Bind failed (EACCES): Insufficient permissions to bind TCP port ${PORT}. Use a non-privileged port >= 1024 or grant CAP_NET_BIND_SERVICE.`
      );
    } else {
      appendLog("ERROR", `Server startup error (${err.code || "UNKNOWN"}): ${err.message}`);
    }
    process.exit(1);
  });

  server.listen(PORT, "127.0.0.1", () => {
    appendLog("LISTEN", `Movie Discovery API listening on http://127.0.0.1:${PORT}`);
  });

  const shutdown = () => {
    appendLog("INFO", "Received shutdown signal; closing Movie Discovery HTTP server.");
    server.close(() => process.exit(0));
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  return server;
}

if (require.main === module) {
  startMovieDiscoveryService();
}

module.exports = { startMovieDiscoveryService };
