import { Router } from "express";
import multer from "multer";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { config } from "../config.js";
import { pool, withTx } from "../db.js";
import { requireAuth, uid } from "../auth.js";
import { enqueue } from "../ingest/pipeline.js";
import { ACCEPTED, MIME, detectKind } from "../ingest/parse.js";
import { UnsupportedDocumentError } from "../ingest/types.js";
import { removeFile, saveFile } from "../storage.js";

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

export const REDACTED =
  "This answer was removed because a document it was based on has been deleted.";

const idSchema = z.string().uuid();

const LIST_SQL = `
  SELECT d.id, d.title, d.created_at, d.updated_at,
         v.id AS version_id, v.version, v.filename, v.mime_type, v.size_bytes, v.status, v.error,
         v.page_count, v.chunk_count, v.warnings, v.summary, v.suggested_questions, v.created_at AS version_created_at
  FROM documents d
  LEFT JOIN document_versions v ON v.id = d.current_version_id
  WHERE d.user_id = $1`;

function shape(r: any) {
  return {
    id: r.id,
    title: r.title,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    current: r.version_id
      ? {
          id: r.version_id,
          version: r.version,
          filename: r.filename,
          mimeType: r.mime_type,
          sizeBytes: Number(r.size_bytes),
          status: r.status,
          error: r.error,
          pageCount: r.page_count,
          chunkCount: r.chunk_count,
          warnings: r.warnings,
          summary: r.summary,
          suggestedQuestions: r.suggested_questions,
          uploadedAt: r.version_created_at,
        }
      : null,
  };
}

documentsRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(`${LIST_SQL} ORDER BY d.updated_at DESC`, [uid(req)]);
  res.json({ documents: rows.map(shape) });
});

documentsRouter.get("/:id", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Document not found" });
  const { rows } = await pool.query(`${LIST_SQL} AND d.id = $2`, [uid(req), id.data]);
  if (!rows[0]) return res.status(404).json({ error: "Document not found" });
  const versions = await pool.query(
    `SELECT id, version, filename, size_bytes, status, created_at FROM document_versions
     WHERE document_id = $1 AND user_id = $2 ORDER BY version DESC`,
    [id.data, uid(req)],
  );
  res.json({
    document: {
      ...shape(rows[0]),
      versions: versions.rows.map((v) => ({
        id: v.id,
        version: v.version,
        filename: v.filename,
        sizeBytes: Number(v.size_bytes),
        status: v.status,
        uploadedAt: v.created_at,
      })),
    },
  });
});

/** Streams the current version's original file to its owner (used to open a cited page). */
documentsRouter.get("/:id/file", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Document not found" });
  const { rows } = await pool.query(
    `SELECT v.filename, v.mime_type, v.storage_path FROM documents d
     JOIN document_versions v ON v.id = d.current_version_id
     WHERE d.id = $1 AND d.user_id = $2`,
    [id.data, uid(req)],
  );
  const v = rows[0];
  if (!v?.storage_path) return res.status(404).json({ error: "File not found" });
  res.setHeader("Content-Type", v.mime_type);
  res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(v.filename)}`);
  res.setHeader("Cache-Control", "private, no-store");
  res.sendFile(v.storage_path);
});

/**
 * Upload. If a document with the same name already exists we don't guess:
 * the client gets 409 and asks the user "new version, or separate document?".
 * Pass `mode=new` to force a separate document.
 */
documentsRouter.post("/", upload.single("file"), async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: `Choose a file to upload (${ACCEPTED}).` });
  const filename = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 200);
  const userId = uid(req);

  let kind;
  try {
    kind = detectKind(filename, file.buffer);
  } catch (e) {
    if (e instanceof UnsupportedDocumentError) return res.status(415).json({ error: e.message });
    throw e;
  }

  if (req.body?.mode !== "new") {
    const existing = await pool.query(
      `SELECT d.id, d.title, v.version FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id
       WHERE d.user_id = $1 AND lower(d.title) = lower($2) LIMIT 1`,
      [userId, filename],
    );
    if (existing.rows[0]) {
      return res.status(409).json({
        error: `You already have a document named "${filename}".`,
        code: "possible_new_version",
        existing: existing.rows[0],
      });
    }
  }

  const title = await uniqueTitle(userId, filename);
  const result = await createVersion(userId, null, title, filename, MIME[kind], file.buffer);
  res.status(201).json(result);
});

/** Upload a new version. The previous version's text is removed from search in the same transaction. */
documentsRouter.post("/:id/versions", upload.single("file"), async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Document not found" });
  const file = req.file;
  if (!file) return res.status(400).json({ error: `Choose a file to upload (${ACCEPTED}).` });
  const filename = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 200);
  let kind;
  try {
    kind = detectKind(filename, file.buffer);
  } catch (e) {
    if (e instanceof UnsupportedDocumentError) return res.status(415).json({ error: e.message });
    throw e;
  }
  const result = await createVersion(uid(req), id.data, null, filename, MIME[kind], file.buffer);
  if ("error" in result) return res.status(result.status).json({ error: result.error });
  res.status(201).json(result);
});

documentsRouter.delete("/:id", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Document not found" });
  const userId = uid(req);
  const paths = await withTx(async (tx) => {
    const doc = await tx.query(`SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id.data, userId]);
    if (!doc.rowCount) return null;
    // Answers built from this document are derived content: remove them too.
    const redacted = await tx.query(
      `UPDATE messages SET content = $3, status = 'redacted'
       WHERE user_id = $2 AND id IN (SELECT message_id FROM citations WHERE document_id = $1 AND user_id = $2)
       RETURNING id`,
      [id.data, userId, REDACTED],
    );
    if (redacted.rowCount) {
      await tx.query(`DELETE FROM citations WHERE message_id = ANY($1::uuid[])`, [redacted.rows.map((r) => r.id)]);
    }
    const files = await tx.query(
      `SELECT storage_path FROM document_versions WHERE document_id = $1 AND user_id = $2`,
      [id.data, userId],
    );
    // Cascades to versions, chunks (text + embeddings) and remaining citations.
    await tx.query(`DELETE FROM documents WHERE id = $1 AND user_id = $2`, [id.data, userId]);
    return files.rows.map((r) => r.storage_path as string | null);
  });
  if (!paths) return res.status(404).json({ error: "Document not found" });
  await Promise.all(paths.map(removeFile));
  res.json({ ok: true });
});

async function uniqueTitle(userId: string, filename: string): Promise<string> {
  const { rows } = await pool.query(`SELECT lower(title) AS t FROM documents WHERE user_id = $1`, [userId]);
  const taken = new Set(rows.map((r) => r.t));
  if (!taken.has(filename.toLowerCase())) return filename;
  const dot = filename.lastIndexOf(".");
  const [base, ext] = dot > 0 ? [filename.slice(0, dot), filename.slice(dot)] : [filename, ""];
  for (let i = 2; ; i++) {
    const t = `${base} (${i})${ext}`;
    if (!taken.has(t.toLowerCase())) return t;
  }
}

async function createVersion(
  userId: string,
  documentId: string | null,
  title: string | null,
  filename: string,
  mimeType: string,
  data: Buffer,
): Promise<any> {
  const versionId = randomUUID();
  const sha256 = createHash("sha256").update(data).digest("hex");
  const storagePath = await saveFile(userId, versionId, data);

  let outcome: any;
  try {
    outcome = await withTx(async (tx) => {
      let docId = documentId;
      let oldPaths: string[] = [];
      let version = 1;
      if (docId) {
        const doc = await tx.query(
          `SELECT d.id, v.sha256, v.status FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id
           WHERE d.id = $1 AND d.user_id = $2 FOR UPDATE OF d`,
          [docId, userId],
        );
        if (!doc.rowCount) return { error: "Document not found", status: 404 };
        if (doc.rows[0].sha256 === sha256 && doc.rows[0].status !== "failed") {
          return { error: "This file is identical to the current version.", status: 409 };
        }
        const max = await tx.query(`SELECT COALESCE(MAX(version), 0) AS m FROM document_versions WHERE document_id = $1`, [
          docId,
        ]);
        version = max.rows[0].m + 1;
        // Retire every older version: its chunks leave the search index now,
        // before the new version is even processed, so there is never a moment
        // where stale text can answer a question.
        const old = await tx.query(
          `SELECT storage_path FROM document_versions WHERE document_id = $1 AND storage_path IS NOT NULL`,
          [docId],
        );
        oldPaths = old.rows.map((r) => r.storage_path);
        await tx.query(
          `UPDATE document_versions SET status = 'superseded', storage_path = NULL WHERE document_id = $1`,
          [docId],
        );
        await tx.query(`DELETE FROM chunks WHERE document_id = $1 AND user_id = $2`, [docId, userId]);
      } else {
        const d = await tx.query(`INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id`, [userId, title]);
        docId = d.rows[0].id;
      }
      await tx.query(
        `INSERT INTO document_versions (id, document_id, user_id, version, filename, mime_type, size_bytes, sha256, storage_path)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [versionId, docId, userId, version, filename, mimeType, data.length, sha256, storagePath],
      );
      await tx.query(`UPDATE documents SET current_version_id = $1, updated_at = now() WHERE id = $2`, [versionId, docId]);
      return { documentId: docId, versionId, version, oldPaths };
    });
  } catch (err) {
    await removeFile(storagePath);
    throw err;
  }
  if ("error" in outcome) {
    await removeFile(storagePath);
    return outcome;
  }
  await Promise.all(outcome.oldPaths.map(removeFile));
  enqueue(versionId);
  return { documentId: outcome.documentId, versionId, version: outcome.version, status: "processing" };
}
