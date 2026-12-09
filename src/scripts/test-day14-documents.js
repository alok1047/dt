/**
 * Day 14 - File Upload & Storage Verification Suite
 * Context: Document Approval Workflow (Version History & Approval Permissions)
 *
 * Verifies:
 * 1. Safe multipart upload: magic-byte validation, UUID non-user-controlled storage names,
 *    private storage separation outside web roots, and sanitized Content-Disposition download
 * 2. Spoofing & size rejection: fake PDF magic bytes -> 415; empty -> 422; oversized -> 413
 * 3. Approval permissions & version history: BOLA blocked (403), self-approval blocked (403),
 *    v1 changes_requested -> v2 upload -> v2 approved -> locked (409)
 * 4. Failure handling & atomic rollback: simulated ENOSPC leaves zero orphaned temp files
 */

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const createApp = require("../app");
const { SEED_PASSWORD } = require("../day6-auth/users");
const { PrivateDocumentStore } = require("../day14-documents/documentStorage");

function buildMultipartForm({ title, approverIds, filename, content, mimeType }) {
  const form = new FormData();
  if (title !== undefined) form.append("title", title);
  if (approverIds !== undefined) form.append("approverIds", approverIds);
  if (content !== undefined) {
    const blob = new Blob([content], { type: mimeType });
    form.append("file", blob, filename);
  }
  return form;
}

describe("Day 14 - File Upload & Storage (Document Approval Workflow)", () => {
  let tempStorageRoot;
  let documentStore;
  let server;
  let baseUrl;
  let aliceToken;
  let bobToken;
  let danApproverToken;
  const reportLines = [];

  before(async () => {
    tempStorageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "doc-private-storage-"));
    documentStore = new PrivateDocumentStore({
      storageRoot: tempStorageRoot,
      maxFileSizeBytes: 4096, // 4 KB test cap for fast 413 testing
    });

    const app = createApp({ silentLogger: true, documentStore });
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const login = async (email) => {
      const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: SEED_PASSWORD }),
      });
      return (await r.json()).data.token;
    };

    aliceToken = await login("alice@commuter.transit");
    bobToken = await login("bob@commuter.transit");
    danApproverToken = await login("dan@metro.transit");
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempStorageRoot, { recursive: true, force: true });
    const outPath = path.join(__dirname, "../../test-output-day14.txt");
    fs.writeFileSync(outPath, `${reportLines.join("\n")}\n`, "utf-8");
  });

  beforeEach(() => {
    documentStore.reset();
  });

  it("SAFE UPLOAD & STORAGE SEPARATION: neutralizes traversal filenames, stores opaque UUID binaries privately, and mediates downloads", async () => {
    const pdfBytes = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Title (Q4 Budget) >>\nendobj\n");
    const form = buildMultipartForm({
      title: "Q4 Compliance Policy",
      approverIds: "usr_dan",
      filename: "../../etc/evil<script>.pdf",
      content: pdfBytes,
      mimeType: "application/pdf",
    });

    const res = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: form,
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    const doc = body.data;

    assert.equal(doc.currentVersion, 1);
    assert.equal(doc.versions[0].storageKey, undefined); // Internal storage path never leaked
    assert.ok(!doc.versions[0].displayFilename.includes(".."));
    assert.ok(!doc.versions[0].displayFilename.includes("/"));

    // Verify private storage holds opaque UUID file `v1-<uuid>.pdf` inside <docId>/
    const storedFiles = fs.readdirSync(path.join(tempStorageRoot, doc.docId));
    assert.equal(storedFiles.length, 1);
    assert.match(storedFiles[0], /^v1-[0-9a-f-]+\.pdf$/);

    // Download mediated through auth endpoint with Content-Disposition + nosniff
    const dlRes = await fetch(`${baseUrl}/api/v1/documents/${doc.docId}/versions/1/download`, {
      headers: { Authorization: `Bearer ${danApproverToken}` },
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get("x-content-type-options"), "nosniff");
    assert.ok(dlRes.headers.get("content-disposition").startsWith("attachment; filename="));
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(dlBuf.equals(pdfBytes), true);

    reportLines.push(
      `[PASS] Safe Upload & Storage Separation: traversal name neutralized -> ${doc.docId}/${storedFiles[0]}`
    );
  });

  it("TYPE & SIZE VALIDATION: blocks MIME/magic-byte spoofing (415), empty files (422), and oversized uploads (413)", async () => {
    // 1. Spoofed PDF (HTML payload disguised as .pdf) -> 415 INVALID_FILE_SIGNATURE
    const spoofForm = buildMultipartForm({
      title: "Fake PDF Payload",
      approverIds: "usr_dan",
      filename: "malicious.pdf",
      content: Buffer.from("<script>alert('xss')</script>"),
      mimeType: "application/pdf",
    });
    const spoofRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: spoofForm,
    });
    assert.equal(spoofRes.status, 415);
    assert.equal((await spoofRes.json()).error.code, "INVALID_FILE_SIGNATURE");

    // 2. Empty 0-byte upload -> 422 VALIDATION_ERROR
    const emptyForm = buildMultipartForm({
      title: "Empty Draft",
      approverIds: "usr_dan",
      filename: "empty.txt",
      content: Buffer.alloc(0),
      mimeType: "text/plain",
    });
    const emptyRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: emptyForm,
    });
    assert.equal(emptyRes.status, 422);

    // 3. Oversized upload (> 4096 bytes cap) -> 413 FILE_TOO_LARGE
    const bigForm = buildMultipartForm({
      title: "Oversized Spec",
      approverIds: "usr_dan",
      filename: "huge.txt",
      content: Buffer.alloc(5000, "A"),
      mimeType: "text/plain",
    });
    const bigRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: bigForm,
    });
    assert.equal(bigRes.status, 413);
    assert.equal((await bigRes.json()).error.code, "FILE_TOO_LARGE");

    reportLines.push(
      "[PASS] Type & Size Validation: spoofed PDF -> 415, 0-byte -> 422, oversized (>4KB) -> 413 FILE_TOO_LARGE"
    );
  });

  it("APPROVAL PERMISSIONS & VERSION HISTORY: enforces access control, blocks self-approval, tracks v1->v2, and locks after approval", async () => {
    const createForm = buildMultipartForm({
      title: "Vendor Security Addendum",
      approverIds: "usr_dan",
      filename: "addendum-v1.pdf",
      content: Buffer.from("%PDF-1.7\nVersion 1 draft"),
      mimeType: "application/pdf",
    });
    const createRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: createForm,
    });
    const docId = (await createRes.json()).data.docId;

    // 1. Unassigned Bob cannot view or download -> 403 FORBIDDEN_DOCUMENT_ACCESS
    const bobGet = await fetch(`${baseUrl}/api/v1/documents/${docId}`, {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    assert.equal(bobGet.status, 403);
    assert.equal((await bobGet.json()).error.code, "FORBIDDEN_DOCUMENT_ACCESS");

    // 2. Author Alice cannot self-approve -> 403 SELF_APPROVAL_FORBIDDEN
    const selfApprove = await fetch(`${baseUrl}/api/v1/documents/${docId}/decision`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ version: 1, decision: "approved" }),
    });
    assert.equal(selfApprove.status, 403);
    assert.equal((await selfApprove.json()).error.code, "SELF_APPROVAL_FORBIDDEN");

    // 3. Assigned approver Dan requests changes on v1
    const reqChanges = await fetch(`${baseUrl}/api/v1/documents/${docId}/decision`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${danApproverToken}`,
      },
      body: JSON.stringify({
        version: 1,
        decision: "changes_requested",
        comment: "Add SOC2 clause in Section 4.",
      }),
    });
    assert.equal(reqChanges.status, 200);

    // 4. Author Alice uploads v2; v1 and v2 are both preserved
    const v2Form = buildMultipartForm({
      filename: "addendum-v2.pdf",
      content: Buffer.from("%PDF-1.7\nVersion 2 with SOC2 clause"),
      mimeType: "application/pdf",
    });
    const v2Res = await fetch(`${baseUrl}/api/v1/documents/${docId}/versions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: v2Form,
    });
    assert.equal(v2Res.status, 201);
    const v2Body = (await v2Res.json()).data;
    assert.equal(v2Body.currentVersion, 2);
    assert.equal(v2Body.versions.length, 2);

    // 5. Dan approves v2; document locks so uploading v3 is rejected (409)
    const approveRes = await fetch(`${baseUrl}/api/v1/documents/${docId}/decision`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${danApproverToken}`,
      },
      body: JSON.stringify({ version: 2, decision: "approved", comment: "LGTM" }),
    });
    assert.equal(approveRes.status, 200);
    assert.equal((await approveRes.json()).data.document.status, "approved");

    const v3Blocked = await fetch(`${baseUrl}/api/v1/documents/${docId}/versions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: buildMultipartForm({
        filename: "addendum-v3.pdf",
        content: Buffer.from("%PDF-1.7\nUnauthorized post-approval edit"),
        mimeType: "application/pdf",
      }),
    });
    assert.equal(v3Blocked.status, 409);
    assert.equal((await v3Blocked.json()).error.code, "DOCUMENT_LOCKED_APPROVED");

    reportLines.push(
      "[PASS] Permissions & Version History: unassigned -> 403, self-approval -> 403, v1->v2 tracked, locked after approval (409)"
    );
  });

  it("FAILURE HANDLING & ATOMIC ROLLBACK: cleans up temp files on storage error (ENOSPC) without corrupting version state", async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: buildMultipartForm({
        title: "Disaster Recovery Plan",
        approverIds: "usr_dan",
        filename: "dr-v1.txt",
        content: Buffer.from("Initial DR plan v1"),
        mimeType: "text/plain",
      }),
    });
    const docId = (await createRes.json()).data.docId;

    // Simulate disk-full failure on v2 upload
    documentStore.simulateWriteFailure = true;
    const failRes = await fetch(`${baseUrl}/api/v1/documents/${docId}/versions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: buildMultipartForm({
        filename: "dr-v2.txt",
        content: Buffer.from("Updated DR plan v2"),
        mimeType: "text/plain",
      }),
    });
    assert.equal(failRes.status, 500);
    assert.equal((await failRes.json()).error.code, "STORAGE_WRITE_FAILED");

    // Verify no orphaned .tmp files exist and version remains cleanly at v1
    const filesOnDisk = fs.readdirSync(path.join(tempStorageRoot, docId));
    assert.equal(filesOnDisk.length, 1);
    assert.equal(filesOnDisk.some((f) => f.includes(".tmp")), false);

    const docRes = await fetch(`${baseUrl}/api/v1/documents/${docId}`, {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    assert.equal((await docRes.json()).data.currentVersion, 1);

    reportLines.push(
      "[PASS] Failure Handling & Rollback: ENOSPC -> 500 STORAGE_WRITE_FAILED, zero orphaned .tmp files, version kept at v1"
    );
  });
});
