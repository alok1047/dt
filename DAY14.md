# Day 14 – File Upload & Storage

## Context: Document Approval Workflow (Version History & Approval Permissions)
Safe multipart file upload, private binary storage, immutable version history, and segregation-of-duties approval permissions ([documentStorage.js](file:///Users/alokagrahari/Downloads/DT/src/day14-documents/documentStorage.js), [documentRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/day14-documents/documentRoutes.js)).

---

## 1. Safe File Upload & Approval Flow Diagram

```mermaid
flowchart TD
    Upload["POST /api/v1/documents\n(or /:docId/versions)\nmultipart/form-data"] --> Auth["1. authenticateToken (JWT)\nVerify identity (401)"]
    Auth --> Size["2. Multer Memory Limit\nMax 5 MB (413 FILE_TOO_LARGE)"]
    Size --> Magic["3. Magic-Byte + MIME + Ext Check\n%PDF-, PNG 89 50 4E 47, UTF-8 TXT\n(415 INVALID_FILE_SIGNATURE)"]
    Magic --> Name["4. Non-User-Controlled Storage Key\n<docId>/v<n>-<uuid>.<ext>\n(Sanitized displayFilename kept as metadata)"]
    Name --> Atomic["5. Atomic Write to Private Storage\nprivate_storage/documents (mode 0600)\ntmp file -> renameSync"]
    Atomic -->|Disk Error / ENOSPC| Rollback["Rollback: unlink .tmp & partial\nReturn 500 STORAGE_WRITE_FAILED"]
    Atomic -->|Success| Version["6. Append Immutable Version Record\n(sha256, sizeBytes, uploadedBy)"]

    Download["GET /:docId/versions/:v/download"] --> Access{"ownerId OR\napproverIds OR admin?"}
    Access -->|No| Deny["403 FORBIDDEN_DOCUMENT_ACCESS"]
    Access -->|Yes| Stream["Send binary with\nContent-Disposition: attachment\nX-Content-Type-Options: nosniff"]

    Decide["POST /:docId/decision"] --> SoD{"ownerId === reviewerId?"}
    SoD -->|Yes| SelfDeny["403 SELF_APPROVAL_FORBIDDEN"]
    SoD -->|No, assigned approver| Lock["Record approvalHistory\nIf approved -> lock new versions (409)"]
```

---

## 2. Security & Reliability Controls

1. **Type & Magic-Byte Validation (`validateFileSignature`)**:
   - Allows only `application/pdf`, `image/png`, and `text/plain`.
   - Verifies both extension-to-MIME consistency and raw binary magic bytes (`%PDF-`, PNG 8-byte header, no NUL bytes in plain text), rejecting spoofed HTML/executable uploads with `415 INVALID_FILE_SIGNATURE`.
2. **Size Limits**:
   - Enforced at the `multer` stream boundary (`limits: { fileSize, files: 1 }`), rejecting oversized payloads (`413 FILE_TOO_LARGE`) and `0`-byte files (`422 VALIDATION_ERROR`).
3. **Non-User-Controlled Storage Names & Path Traversal Defense**:
   - Hostile `originalname` values (e.g., `../../etc/evil<script>.pdf`) are never used for disk paths.
   - Binaries are written under opaque UUID keys (`<docId>/v<n>-<uuid>.<ext>`), validated with `path.resolve` prefix confinement (`resolveSafePath`), and `storageKey` is omitted from public API JSON responses (`toPublicDocumentView`).
4. **Storage Separation**:
   - Stored in `private_storage/documents` (outside `src/`, ignored in `.gitignore`, never exposed via static hosting).
   - Downloads are mediated exclusively through `GET /api/v1/documents/:docId/versions/:version/download` with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
5. **Approval Permissions & Version History**:
   - Only `ownerId`, assigned `approverIds`, or `admin` can view or download documents (`403 FORBIDDEN_DOCUMENT_ACCESS`).
   - Only `ownerId` can upload new versions (`403 FORBIDDEN_NOT_OWNER`), and approved documents are locked (`409 DOCUMENT_LOCKED_APPROVED`).
   - Authors cannot self-approve (`403 SELF_APPROVAL_FORBIDDEN`), and approval decisions require `version === doc.currentVersion` (`409 STALE_VERSION_DECISION`).
6. **Failure Handling & Atomic Rollback**:
   - Writes go to `.tmp-<rand>` first and atomically `renameSync` into place; any `ENOSPC`/I/O error unlinks temp artifacts and leaves `currentVersion` untouched (`500 STORAGE_WRITE_FAILED`).

---

## 3. Verification Output

Run `npm run test:day14` ([test-day14-documents.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/test-day14-documents.js), output in [test-output-day14.txt](file:///Users/alokagrahari/Downloads/DT/test-output-day14.txt)):
```text
[PASS] Safe Upload & Storage Separation: traversal name neutralized -> doc_b9eb0225/v1-6491ada1-35ac-4bc5-abf1-36953262bd09.pdf
[PASS] Type & Size Validation: spoofed PDF -> 415, 0-byte -> 422, oversized (>4KB) -> 413 FILE_TOO_LARGE
[PASS] Permissions & Version History: unassigned -> 403, self-approval -> 403, v1->v2 tracked, locked after approval (409)
[PASS] Failure Handling & Rollback: ENOSPC -> 500 STORAGE_WRITE_FAILED, zero orphaned .tmp files, version kept at v1
```

- **Visual Proof**: [Screenshot 2026-12-09 Day 14 File Upload Storage.png](file:///Users/alokagrahari/Downloads/DT/ss/Screenshot%202026-12-09%20Day%2014%20File%20Upload%20Storage.png)
