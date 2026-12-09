# DT Backend & Full-Stack Engineering Tasks

Express 5, Node.js, MongoDB, Redis, React, WebSockets, CI, and Security implementations across 14 daily engineering modules, including **Day 14: Safe File Upload & Document Approval Workflow**.

## Setup & Running Locally

### Prerequisites
- **Node.js** `20+` (verified on `v25.2.1`) and **npm**
- Optional for Day 11 local Redis verification: `redis-server` (falls back if unavailable)

### Install & Verify
```bash
npm install
npm run lint
npm run test:day14
npm run test:all
```

Start the API server (`PORT=8000` by default):
```bash
npm start
```

---

## Day 14: Document Approval Workflow — Design & Decisions

Implemented in [documentStorage.js](file:///Users/alokagrahari/Downloads/DT/src/day14-documents/documentStorage.js) and [documentRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/day14-documents/documentRoutes.js) (see [DAY14.md](file:///Users/alokagrahari/Downloads/DT/DAY14.md) for the full flow diagram).

### Key Decisions
1. **Memory-Buffered Streaming Upload (`multer`) with Strict Size Caps**:
   Files are bounded (`limits: { fileSize, files: 1 }`) before writing to disk, returning `413 FILE_TOO_LARGE` for oversized uploads rather than exhausting disk space.
2. **Magic-Byte Signature Verification**:
   Extension and `Content-Type` headers are untrusted client inputs; `validateFileSignature` inspects leading magic bytes (`%PDF-`, PNG header, or non-binary UTF-8 text) and rejects spoofed files with `415 INVALID_FILE_SIGNATURE`.
3. **Non-User-Controlled Storage Keys & Private Storage Separation**:
   User-supplied filenames (such as `../../etc/evil.pdf`) are sanitized strictly for `Content-Disposition` metadata. On disk, binaries live outside web/public roots in `private_storage/documents/<docId>/v<version>-<uuid>.<ext>` (excluded via `.gitignore`) and are served only through authenticated, ownership-checked download endpoints (`X-Content-Type-Options: nosniff`).
4. **Version Immutability & Segregation of Duties**:
   Every revision appends a new immutable version with SHA-256 checksum; authors cannot self-approve (`403 SELF_APPROVAL_FORBIDDEN`), approvals bind strictly to `currentVersion` (`409 STALE_VERSION_DECISION`), and approved documents lock against further uploads (`409 DOCUMENT_LOCKED_APPROVED`).
5. **Atomic Write + Rollback**:
   Files write to a temporary file and atomically rename; disk write failures (`ENOSPC`) clean up `.tmp` files and leave document metadata unchanged.

---

## Module Index
- **Day 3**: MongoDB schemas & index benchmarks ([test-schema-and-indexes.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/test-schema-and-indexes.js))
- **Day 4**: Express validation & middleware ([DAY4.md](file:///Users/alokagrahari/Downloads/DT/DAY4.md))
- **Day 5**: React state & components ([DAY5.md](file:///Users/alokagrahari/Downloads/DT/DAY5.md))
- **Day 6**: JWT auth & RBAC ([DAY6.md](file:///Users/alokagrahari/Downloads/DT/DAY6.md))
- **Day 7**: GitHub Actions CI pipeline ([DAY7.md](file:///Users/alokagrahari/Downloads/DT/DAY7.md))
- **Day 8**: Linux troubleshooting ([DAY8.md](file:///Users/alokagrahari/Downloads/DT/DAY8.md))
- **Day 10**: E-commerce testing strategy ([DAY10.md](file:///Users/alokagrahari/Downloads/DT/DAY10.md))
- **Day 12**: Security review & threat model ([DAY12.md](file:///Users/alokagrahari/Downloads/DT/DAY12.md))
- **Day 13**: WebSockets realtime disruption feed ([DAY13.md](file:///Users/alokagrahari/Downloads/DT/DAY13.md))
- **Day 14**: File upload & document approval workflow ([DAY14.md](file:///Users/alokagrahari/Downloads/DT/DAY14.md))
