# Day 8 – Linux / POSIX Troubleshooting

## Context: Movie Discovery App (Filters, Watchlists & Recommendation Ranking)
Operational troubleshooting runbook and live verification for the **Movie Discovery API** ([movieDiscoveryServer.js](file:///Users/alokagrahari/Downloads/DT/src/day8-movies/movieDiscoveryServer.js), [movieRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/day8-movies/movieRoutes.js)), serving recommendation queries, rating/genre filters, and user watchlists on TCP port `8085`.

> **Environment Note**: Commands below were executed directly on a POSIX `zsh` shell (`Darwin 25.6.0`). Equivalent Linux commands (`ss -tulpn`, `journalctl`) are listed alongside each check and automatically supported in [test-day8-troubleshooting.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/test-day8-troubleshooting.js) for Ubuntu CI runners.

---

## 1. Troubleshooting Triage Flow

```mermaid
flowchart TD
    Fail["Movie Discovery Service\nfails to start on :8085"] --> Logs["1. Inspect Logs\ntail -n 20 logs/movie-discovery.log | grep ERROR"]
    Logs -->|EADDRINUSE| Ports["2. Inspect Ports\nlsof -nP -iTCP:8085 -sTCP:LISTEN\n(Linux: ss -tulpn | grep :8085)"]
    Logs -->|LOG_WRITE_ERROR / EACCES| Perms["3. Inspect Permissions\nls -la src/day8-movies/ logs/"]
    Ports --> Procs["4. Inspect Processes\nps aux | grep -E 'node.*8085|movieDiscovery'"]
    Procs --> Kill["Terminate stale PID\nkill <PID>"]
    Perms --> Chmod["Fix mode bits\nchmod 0644 logs/movie-discovery.log"]
    Logs --> Disk["5. Verify Disk Space\ndf -h ."]
    Kill --> Restart["Restart Movie Discovery Service\nVerify /api/v1/movies/recommendations"]
    Chmod --> Restart
    Disk --> Restart
```

---

## 2. The 5 Diagnostic Commands Used

| # | Area | Command Executed | Linux Equivalent | Purpose in Movie Discovery Context |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **Processes** | `ps aux \| grep -E "node.*8085\|movieDiscovery"` | `ps aux \| grep -E "node.*8085\|movieDiscovery"` | Finds orphaned/rogue Node processes competing for the Movie Discovery worker port or consuming memory. |
| **2** | **Disk** | `df -h .` | `df -h .` | Ensures sufficient filesystem free space so `movie-discovery.log`, recommendation caches, and watchlist writes do not fail with `ENOSPC`. |
| **3** | **Ports** | `lsof -nP -iTCP:8085 -sTCP:LISTEN` | `ss -tulpn \| grep :8085` | Pinpoints the exact `PID` and user bound to TCP port `8085` causing `EADDRINUSE`. |
| **4** | **Permissions** | `ls -la src/day8-movies/ logs/` | `ls -la src/day8-movies/ logs/` | Verifies executable bits on `movieDiscoveryServer.js` (`-rwxr-xr-x`) and write permissions on `movie-discovery.log` (`-rw-r--r--`). |
| **5** | **Logs** | `tail -n 20 logs/movie-discovery.log \| grep -E "ERROR\|EADDRINUSE\|LISTEN"` | `tail -n 20 logs/movie-discovery.log \| grep ...` (or `journalctl -u movie-discovery`) | Confirms exact startup failure (`EADDRINUSE`) and later `[LISTEN]` recovery timestamps. |

---

## 3. Troubleshooting a Simulated Port-Bind Failure (`EADDRINUSE`)

### Step 1: Reproduce Failure
A stale Node worker bound `127.0.0.1:8085`. Launching `movieDiscoveryServer.js` on port `8085` failed immediately with `EXIT_CODE=1`:
```text
2026-12-02T04:27:29.481Z [INFO] [pid=1898] Starting Movie Discovery service on TCP port 8085...
2026-12-02T04:27:29.489Z [ERROR] [pid=1898] Bind failed (EADDRINUSE): TCP port 8085 is already in use. Inspect with 'lsof -nP -iTCP:8085 -sTCP:LISTEN' (Linux: 'ss -tulpn | grep :8085').
EXIT_CODE=1
```

### Step 2: Diagnose via the 5 Shell Commands
- **Ports (`lsof -nP -iTCP:8085 -sTCP:LISTEN`)**:
  ```text
  COMMAND  PID         USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
  node    1896 alokagrahari   13u  IPv4 0x2d69cf2ddd00c7ce      0t0  TCP 127.0.0.1:8085 (LISTEN)
  ```
- **Processes (`ps aux | grep -E "node.*8085|movieDiscovery"`)**:
  ```text
  alokagrahari      1896   1.6  0.3 436117872  47408 s000  SN+   9:57AM   0:00.06 node -e require('http').createServer((req,res)=>res.end('stale-worker')).listen(8085,'127.0.0.1'); setInterval(()=>{},60000);
  ```
- **Disk (`df -h .`)**:
  ```text
  Filesystem      Size    Used   Avail Capacity iused ifree %iused  Mounted on
  /dev/disk3s5   228Gi   191Gi   3.0Gi    99%    2.0M   31M    6%   /System/Volumes/Data
  ```
- **Permissions (`ls -la src/day8-movies/ logs/`)**:
  ```text
  -rw-r--r--@  1 alokagrahari  staff   282 Dec  2 09:57 movie-discovery.log
  -rwxr-xr-x@  1 alokagrahari  staff  2483 Dec  2 09:57 movieDiscoveryServer.js
  -rw-r--r--@  1 alokagrahari  staff  3597 Dec  2 09:56 movieRoutes.js
  ```
- **Logs (`tail -n 20 logs/movie-discovery.log | grep -E "ERROR|EADDRINUSE|LISTEN"`)**:
  ```text
  2026-12-02T04:27:29.489Z [ERROR] [pid=1898] Bind failed (EADDRINUSE): TCP port 8085 is already in use.
  ```

### Step 3: Resolve Conflict & Verify Movie Discovery API
Terminated conflicting PID `1896` (`kill 1896`), restarted `movieDiscoveryServer.js` (`[pid=2020]`), and queried the Movie Discovery recommendations endpoint:
```bash
curl -s --noproxy 127.0.0.1 "http://127.0.0.1:8085/api/v1/movies/recommendations?genre=Sci-Fi&minRating=8.0&sortBy=matchScore"
```
```json
{
  "success": true,
  "data": {
    "totalMatches": 2,
    "appliedFilters": { "genre": "Sci-Fi", "minRating": 8, "sortBy": "matchScore" },
    "recommendations": [
      {
        "id": "mov_01",
        "title": "Interstellar Horizon",
        "year": 2024,
        "genre": "Sci-Fi",
        "rating": 8.8,
        "matchScore": 98,
        "inWatchlist": true
      },
      {
        "id": "mov_02",
        "title": "Quantum Drift",
        "year": 2023,
        "genre": "Sci-Fi",
        "rating": 8.4,
        "matchScore": 95,
        "inWatchlist": false
      }
    ]
  }
}
```
*(Note: `--noproxy 127.0.0.1` bypasses the shell `HTTP_PROXY` setting when curling loopback.)*

---

## 4. Automated Verification Evidence

Run `npm run test:day8` ([test-output-day8.txt](file:///Users/alokagrahari/Downloads/DT/test-output-day8.txt)):
```text
▶ Day 8 - Linux/POSIX Troubleshooting & Movie Discovery Service
  ✔ reproduces EADDRINUSE port conflict, inspects system state, resolves conflict, and verifies Movie Discovery API (595.274875ms)
  ✔ handles permission error (chmod 0444 read-only log file) and recovers after chmod 0644 (401.853625ms)
✔ Day 8 - Linux/POSIX Troubleshooting & Movie Discovery Service (998.319083ms)
ℹ tests 2
ℹ suites 1
ℹ pass 2
ℹ fail 0
```

- **Visual Proof**: [Screenshot 2026-12-02 Day 8 Linux Troubleshooting.png](file:///Users/alokagrahari/Downloads/DT/ss/Screenshot%202026-12-02%20Day%208%20Linux%20Troubleshooting.png)
- **ESLint**: `npm run lint` passed (`0` errors, `0` warnings).
