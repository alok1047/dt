const express = require("express");
const multer = require("multer");
const { z } = require("zod");
const { authenticateToken } = require("../day6-auth/authMiddlewares");
const validate = require("../middlewares/validate");
const { AppError, ValidationError } = require("../errors/AppError");
const {
  DEFAULT_MAX_FILE_SIZE_BYTES,
  toPublicDocumentView,
} = require("./documentStorage");

const createDocMetaSchema = z.object({
  title: z.string().trim().min(3, "Document title must be at least 3 characters").max(120),
  approverIds: z.union([z.string(), z.array(z.string())]).transform((val) => {
    const arr = Array.isArray(val) ? val : val.split(",");
    return arr.map((s) => s.trim()).filter(Boolean);
  }),
});

const docParamsSchema = z.object({
  docId: z.string().trim().regex(/^doc_[a-zA-Z0-9_-]+$/, "Invalid docId"),
});

const downloadParamsSchema = docParamsSchema.extend({
  version: z.coerce.number().int().min(1),
});

const decisionBodySchema = z.object({
  version: z.number().int().min(1),
  decision: z.enum(["approved", "changes_requested", "rejected"]),
  comment: z.string().trim().max(500).optional(),
});

/**
 * Wraps multer upload to translate MulterError (e.g. LIMIT_FILE_SIZE) into clean AppError HTTP responses.
 */
function createSingleFileUploadMiddleware(maxFileSizeBytes) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxFileSizeBytes,
      files: 1,
    },
  }).single("file");

  return (req, res, next) => {
    upload(req, res, (err) => {
      if (!err) {
        if (!req.file) {
          return next(
            new ValidationError("Multipart field 'file' is required", [
              { location: "file", field: "file", message: "No file uploaded" },
            ])
          );
        }
        return next();
      }

      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        return next(
          new AppError(
            `Uploaded file exceeds maximum allowed size of ${maxFileSizeBytes} bytes.`,
            413,
            "FILE_TOO_LARGE",
            { maxFileSizeBytes }
          )
        );
      }

      return next(
        new AppError(`File upload failed: ${err.message}`, 400, "UPLOAD_MALFORMED")
      );
    });
  };
}

function createDocumentRouter(documentStore) {
  const router = express.Router();
  const maxBytes = documentStore.maxFileSizeBytes || DEFAULT_MAX_FILE_SIZE_BYTES;
  const uploadSingle = createSingleFileUploadMiddleware(maxBytes);

  /**
   * POST /api/v1/documents
   * Creates a document with v1 binary upload inside private storage.
   */
  router.post(
    "/",
    authenticateToken,
    uploadSingle,
    validate({ body: createDocMetaSchema }),
    (req, res, next) => {
      try {
        if (req.body.approverIds.length === 0) {
          throw new ValidationError("At least one approverId is required", [
            { location: "body", field: "approverIds", message: "Provide at least 1 approver" },
          ]);
        }

        const doc = documentStore.createDocument({
          title: req.body.title,
          ownerId: req.user.id,
          approverIds: req.body.approverIds,
          file: req.file,
        });

        res.status(201).json({
          success: true,
          data: toPublicDocumentView(doc),
          meta: { requestId: req.id },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  /**
   * POST /api/v1/documents/:docId/versions
   * Uploads a new version (owner only, blocked if already approved).
   */
  router.post(
    "/:docId/versions",
    authenticateToken,
    validate({ params: docParamsSchema }),
    uploadSingle,
    (req, res, next) => {
      try {
        const { doc } = documentStore.addVersion({
          docId: req.params.docId,
          actorId: req.user.id,
          file: req.file,
        });

        res.status(201).json({
          success: true,
          data: toPublicDocumentView(doc),
          meta: { requestId: req.id },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  /**
   * GET /api/v1/documents/:docId
   * Retrieves metadata, version history, and approval audit trail (owner, assigned approver, or admin).
   */
  router.get(
    "/:docId",
    authenticateToken,
    validate({ params: docParamsSchema }),
    (req, res, next) => {
      try {
        const doc = documentStore.getDocumentForActor(
          req.params.docId,
          req.user.id,
          req.user.role
        );
        res.json({
          success: true,
          data: toPublicDocumentView(doc),
          meta: { requestId: req.id },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  /**
   * GET /api/v1/documents/:docId/versions/:version/download
   * Mediated binary download from private storage (no direct static URL exposure).
   */
  router.get(
    "/:docId/versions/:version/download",
    authenticateToken,
    validate({ params: downloadParamsSchema }),
    (req, res, next) => {
      try {
        const versionNumber = Number(req.params.version);
        const { versionRecord, buffer } = documentStore.readVersionBinary({
          docId: req.params.docId,
          versionNumber,
          actorId: req.user.id,
          actorRole: req.user.role,
        });

        res.setHeader("Content-Type", versionRecord.mimeType);
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${versionRecord.displayFilename}"`
        );
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.send(buffer);
      } catch (err) {
        next(err);
      }
    }
  );

  /**
   * POST /api/v1/documents/:docId/decision
   * Approves or requests changes on the current version (assigned approver or admin; author self-approval blocked).
   */
  router.post(
    "/:docId/decision",
    authenticateToken,
    validate({ params: docParamsSchema, body: decisionBodySchema }),
    (req, res, next) => {
      try {
        const { doc, entry } = documentStore.recordDecision({
          docId: req.params.docId,
          reviewerId: req.user.id,
          reviewerRole: req.user.role,
          version: req.body.version,
          decision: req.body.decision,
          comment: req.body.comment,
        });

        res.json({
          success: true,
          data: {
            document: toPublicDocumentView(doc),
            decisionRecorded: entry,
          },
          meta: { requestId: req.id },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

module.exports = { createDocumentRouter };
