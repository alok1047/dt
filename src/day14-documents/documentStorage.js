const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { AppError, ValidationError } = require("../errors/AppError");

const DEFAULT_MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const DEFAULT_STORAGE_ROOT = path.join(__dirname, "../../private_storage/documents");

const ALLOWED_TYPES = {
  "application/pdf": { ext: "pdf", label: "PDF" },
  "image/png": { ext: "png", label: "PNG" },
  "text/plain": { ext: "txt", label: "TXT" },
};

/**
 * Sanitizes a user-supplied filename for display/Content-Disposition ONLY.
 * Never used for actual filesystem storage paths.
 */
function sanitizeDisplayFilename(rawName = "document") {
  const base = path.basename(String(rawName)).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base.slice(0, 80) || "document";
}

/**
 * Validates file buffer against magic-byte signatures to defeat extension & MIME spoofing.
 * - PDF: starts with `%PDF-` (0x25 0x50 0x44 0x46 0x2D)
 * - PNG: starts with 0x89 0x50 0x4E 0x47 0x0D 0x0A 0x1A 0x0A
 * - TXT: non-empty UTF-8 text without NUL bytes (0x00)
 */
function validateFileSignature(buffer, declaredMimeType, originalName) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ValidationError("Uploaded file is empty (0 bytes)", [
      { location: "file", field: "file", message: "File cannot be empty" },
    ]);
  }

  const typeSpec = ALLOWED_TYPES[declaredMimeType];
  if (!typeSpec) {
    throw new AppError(
      `Unsupported MIME type '${declaredMimeType}'. Allowed: ${Object.keys(ALLOWED_TYPES).join(", ")}`,
      415,
      "UNSUPPORTED_MEDIA_TYPE"
    );
  }

  const ext = path.extname(String(originalName || "")).toLowerCase().replace(".", "");
  if (ext && ext !== typeSpec.ext) {
    throw new AppError(
      `File extension '.${ext}' does not match declared MIME type '${declaredMimeType}'`,
      415,
      "EXTENSION_MIME_MISMATCH"
    );
  }

  if (declaredMimeType === "application/pdf") {
    const header = buffer.subarray(0, 5).toString("ascii");
    if (header !== "%PDF-") {
      throw new AppError(
        "File content signature does not match PDF magic bytes (%PDF-).",
        415,
        "INVALID_FILE_SIGNATURE"
      );
    }
  } else if (declaredMimeType === "image/png") {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.length < 8 || !buffer.subarray(0, 8).equals(pngSig)) {
      throw new AppError(
        "File content signature does not match PNG magic bytes.",
        415,
        "INVALID_FILE_SIGNATURE"
      );
    }
  } else if (declaredMimeType === "text/plain") {
    if (buffer.includes(0x00)) {
      throw new AppError(
        "Binary NUL bytes detected in text/plain upload.",
        415,
        "INVALID_FILE_SIGNATURE"
      );
    }
  }

  return typeSpec;
}

/**
 * PrivateDocumentStore
 * Separates binary storage outside web/public roots, uses opaque UUID storage keys,
 * tracks immutable version history + approval audit trail, and rolls back on write failures.
 */
class PrivateDocumentStore {
  constructor(options = {}) {
    this.storageRoot = options.storageRoot || DEFAULT_STORAGE_ROOT;
    this.maxFileSizeBytes = options.maxFileSizeBytes || DEFAULT_MAX_FILE_SIZE_BYTES;
    this.simulateWriteFailure = false;
    this.documents = new Map();
  }

  reset() {
    this.documents.clear();
    this.simulateWriteFailure = false;
  }

  /**
   * Resolves an opaque storageKey safely inside `this.storageRoot`, throwing if traversal escapes root.
   */
  resolveSafePath(storageKey) {
    const rootResolved = path.resolve(this.storageRoot);
    const targetResolved = path.resolve(rootResolved, storageKey);
    if (!targetResolved.startsWith(`${rootResolved}${path.sep}`)) {
      throw new AppError("Path traversal attempt blocked", 400, "INVALID_STORAGE_KEY");
    }
    return targetResolved;
  }

  /**
   * Writes a validated file buffer atomically via temp file + rename, with rollback on failure.
   */
  writeVersionBinary({ docId, version, ext, buffer }) {
    const objectName = `v${version}-${crypto.randomUUID()}.${ext}`;
    const storageKey = path.join(docId, objectName);
    const finalPath = this.resolveSafePath(storageKey);
    const docDir = path.dirname(finalPath);
    const tmpPath = `${finalPath}.tmp-${crypto.randomUUID().slice(0, 8)}`;

    try {
      fs.mkdirSync(docDir, { recursive: true });
      fs.writeFileSync(tmpPath, buffer, { mode: 0o600 });

      if (this.simulateWriteFailure) {
        const err = new Error("Simulated storage failure (ENOSPC: no space left on device)");
        err.code = "ENOSPC";
        throw err;
      }

      fs.renameSync(tmpPath, finalPath);
      const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
      return { storageKey, sha256 };
    } catch (err) {
      // Clean up partial/temp file so orphaned blobs never remain on disk
      if (fs.existsSync(tmpPath)) {
        fs.rmSync(tmpPath, { force: true });
      }
      if (fs.existsSync(finalPath)) {
        fs.rmSync(finalPath, { force: true });
      }
      throw new AppError(
        `Document binary persistence failed (${err.code || "STORAGE_ERROR"}): ${err.message}`,
        500,
        "STORAGE_WRITE_FAILED"
      );
    }
  }

  createDocument({ title, ownerId, approverIds, file }) {
    const typeSpec = validateFileSignature(file.buffer, file.mimetype, file.originalname);
    const docId = `doc_${crypto.randomUUID().slice(0, 8)}`;
    const version = 1;

    const { storageKey, sha256 } = this.writeVersionBinary({
      docId,
      version,
      ext: typeSpec.ext,
      buffer: file.buffer,
    });

    const now = new Date().toISOString();
    const versionRecord = {
      version,
      storageKey,
      displayFilename: sanitizeDisplayFilename(file.originalname),
      mimeType: file.mimetype,
      sizeBytes: file.buffer.length,
      sha256,
      uploadedBy: ownerId,
      uploadedAt: now,
    };

    const doc = {
      docId,
      title,
      ownerId,
      approverIds: [...new Set(approverIds)],
      status: "pending_review",
      currentVersion: 1,
      versions: [versionRecord],
      approvalHistory: [],
      createdAt: now,
      updatedAt: now,
    };

    this.documents.set(docId, doc);
    return doc;
  }

  addVersion({ docId, actorId, file }) {
    const doc = this.documents.get(docId);
    if (!doc) {
      throw new AppError(`Document '${docId}' not found`, 404, "DOCUMENT_NOT_FOUND");
    }
    if (doc.ownerId !== actorId) {
      throw new AppError(
        "Only the document owner can upload new versions.",
        403,
        "FORBIDDEN_NOT_OWNER"
      );
    }
    if (doc.status === "approved") {
      throw new AppError(
        "Approved documents are locked. Create a new document or request unlock before uploading.",
        409,
        "DOCUMENT_LOCKED_APPROVED"
      );
    }

    const typeSpec = validateFileSignature(file.buffer, file.mimetype, file.originalname);
    const nextVersion = doc.currentVersion + 1;

    const { storageKey, sha256 } = this.writeVersionBinary({
      docId,
      version: nextVersion,
      ext: typeSpec.ext,
      buffer: file.buffer,
    });

    const now = new Date().toISOString();
    const versionRecord = {
      version: nextVersion,
      storageKey,
      displayFilename: sanitizeDisplayFilename(file.originalname),
      mimeType: file.mimetype,
      sizeBytes: file.buffer.length,
      sha256,
      uploadedBy: actorId,
      uploadedAt: now,
    };

    doc.versions.push(versionRecord);
    doc.currentVersion = nextVersion;
    doc.status = "pending_review";
    doc.updatedAt = now;

    return { doc, versionRecord };
  }

  recordDecision({ docId, reviewerId, reviewerRole, version, decision, comment }) {
    const doc = this.documents.get(docId);
    if (!doc) {
      throw new AppError(`Document '${docId}' not found`, 404, "DOCUMENT_NOT_FOUND");
    }

    // Prevent self-approval by the document author (segregation of duties)
    if (doc.ownerId === reviewerId) {
      throw new AppError(
        "Authors cannot approve or reject their own documents (segregation of duties).",
        403,
        "SELF_APPROVAL_FORBIDDEN"
      );
    }

    const isAssignedApprover = doc.approverIds.includes(reviewerId);
    const isAdmin = reviewerRole === "admin";
    if (!isAssignedApprover && !isAdmin) {
      throw new AppError(
        "User is not an assigned approver for this document.",
        403,
        "FORBIDDEN_NOT_APPROVER"
      );
    }

    if (version !== doc.currentVersion) {
      throw new AppError(
        `Version mismatch: expected current version v${doc.currentVersion}, got v${version}.`,
        409,
        "STALE_VERSION_DECISION"
      );
    }

    const entry = {
      version,
      decision,
      reviewerId,
      comment: comment || "",
      decidedAt: new Date().toISOString(),
    };

    doc.approvalHistory.push(entry);
    doc.status = decision;
    doc.updatedAt = entry.decidedAt;

    return { doc, entry };
  }

  assertCanReadDocument(doc, actorId, actorRole) {
    const allowed =
      doc.ownerId === actorId ||
      doc.approverIds.includes(actorId) ||
      actorRole === "admin";
    if (!allowed) {
      throw new AppError(
        "You do not have permission to view or download this document.",
        403,
        "FORBIDDEN_DOCUMENT_ACCESS"
      );
    }
  }

  getDocumentForActor(docId, actorId, actorRole) {
    const doc = this.documents.get(docId);
    if (!doc) {
      throw new AppError(`Document '${docId}' not found`, 404, "DOCUMENT_NOT_FOUND");
    }
    this.assertCanReadDocument(doc, actorId, actorRole);
    return doc;
  }

  readVersionBinary({ docId, versionNumber, actorId, actorRole }) {
    const doc = this.getDocumentForActor(docId, actorId, actorRole);
    const versionRecord = doc.versions.find((v) => v.version === versionNumber);
    if (!versionRecord) {
      throw new AppError(
        `Version v${versionNumber} not found for document '${docId}'`,
        404,
        "VERSION_NOT_FOUND"
      );
    }

    const filePath = this.resolveSafePath(versionRecord.storageKey);
    if (!fs.existsSync(filePath)) {
      throw new AppError(
        "Stored document file is missing from private storage.",
        500,
        "STORAGE_OBJECT_MISSING"
      );
    }

    return {
      versionRecord,
      buffer: fs.readFileSync(filePath),
    };
  }
}

/**
 * Strips internal storageKey from API responses so raw storage paths are never leaked.
 */
function toPublicDocumentView(doc) {
  return {
    docId: doc.docId,
    title: doc.title,
    ownerId: doc.ownerId,
    approverIds: doc.approverIds,
    status: doc.status,
    currentVersion: doc.currentVersion,
    versions: doc.versions.map((v) => ({
      version: v.version,
      displayFilename: v.displayFilename,
      mimeType: v.mimeType,
      sizeBytes: v.sizeBytes,
      sha256: v.sha256,
      uploadedBy: v.uploadedBy,
      uploadedAt: v.uploadedAt,
    })),
    approvalHistory: doc.approvalHistory,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

module.exports = {
  DEFAULT_MAX_FILE_SIZE_BYTES,
  ALLOWED_TYPES,
  sanitizeDisplayFilename,
  validateFileSignature,
  PrivateDocumentStore,
  toPublicDocumentView,
};
