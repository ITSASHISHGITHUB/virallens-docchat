import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool, withTx } from "../db.js";
import { requireAuth, uid } from "../auth.js";
import { answerQuestion } from "../rag/answer.js";
import { aiErrorMessage } from "../ai/provider.js";
import type { ChatMessage } from "../ai/provider.js";

export const chatRouter = Router();
chatRouter.use(requireAuth);

const askLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  keyGenerator: (req) => uid(req),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many questions in a minute. Please wait a moment." },
});

const idSchema = z.string().uuid();

chatRouter.get("/conversations", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 100`,
    [uid(req)],
  );
  res.json({ conversations: rows.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updated_at })) });
});

chatRouter.get("/conversations/:id", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Conversation not found" });
  const conv = await pool.query(`SELECT id, title FROM conversations WHERE id = $1 AND user_id = $2`, [id.data, uid(req)]);
  if (!conv.rowCount) return res.status(404).json({ error: "Conversation not found" });
  res.json({ conversation: conv.rows[0], messages: await loadMessages(uid(req), id.data) });
});

chatRouter.delete("/conversations/:id", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Conversation not found" });
  const r = await pool.query(`DELETE FROM conversations WHERE id = $1 AND user_id = $2`, [id.data, uid(req)]);
  if (!r.rowCount) return res.status(404).json({ error: "Conversation not found" });
  res.json({ ok: true });
});

const askSchema = z.object({
  conversationId: z.string().uuid().nullish(),
  question: z.string().trim().min(1, "Ask a question").max(2000, "Question is too long"),
  documentIds: z.array(z.string().uuid()).max(100).nullish(),
});

chatRouter.post("/chat", askLimiter, async (req, res) => {
  const parsed = askSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const userId = uid(req);
  const { question, documentIds } = parsed.data;

  let conversationId = parsed.data.conversationId;
  let history: ChatMessage[] = [];
  if (conversationId) {
    const conv = await pool.query(`SELECT 1 FROM conversations WHERE id = $1 AND user_id = $2`, [conversationId, userId]);
    if (!conv.rowCount) return res.status(404).json({ error: "Conversation not found" });
    const { rows } = await pool.query(
      `SELECT role, content FROM messages WHERE conversation_id = $1 AND user_id = $2 AND status <> 'redacted'
       ORDER BY created_at DESC LIMIT 6`,
      [conversationId, userId],
    );
    // Strip old [n] markers: they refer to earlier source lists and would confuse new citations.
    history = rows.reverse().map((r) => ({ role: r.role, content: r.content.replace(/\[\d+\]/g, "") }));
  }

  const ready = await pool.query(
    `SELECT count(*) FILTER (WHERE v.status = 'ready') AS ready, count(*) FILTER (WHERE v.status = 'processing') AS processing
     FROM documents d JOIN document_versions v ON v.id = d.current_version_id WHERE d.user_id = $1`,
    [userId],
  );
  const readyCount = Number(ready.rows[0].ready);
  const processingCount = Number(ready.rows[0].processing);

  let result;
  if (readyCount === 0) {
    result = {
      status: "not_found" as const,
      content: processingCount
        ? "Your documents are still being processed. Ask again in a moment."
        : "You don't have any documents yet. Upload one and then ask me about it.",
      citations: [] as [],
    };
  } else {
    try {
      result = await answerQuestion(userId, question, history, documentIds ?? undefined);
    } catch (err: any) {
      console.error("[chat] answer failed:", err?.status ?? "", err?.message ?? err);
      return res.status(502).json({ error: aiErrorMessage(err) ?? "The AI service didn't respond. Please try again." });
    }
    if (result.status === "not_found" && processingCount) {
      result.content += ` (${processingCount} document${processingCount > 1 ? "s are" : " is"} still processing and wasn't searched.)`;
    }
  }

  const ids = await withTx(async (tx) => {
    if (!conversationId) {
      const c = await tx.query(`INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING id`, [
        userId,
        question.slice(0, 80),
      ]);
      conversationId = c.rows[0].id;
    } else {
      await tx.query(`UPDATE conversations SET updated_at = now() WHERE id = $1`, [conversationId]);
    }
    await tx.query(
      `INSERT INTO messages (conversation_id, user_id, role, content, status) VALUES ($1, $2, 'user', $3, 'user')`,
      [conversationId, userId, question],
    );
    const a = await tx.query(
      `INSERT INTO messages (conversation_id, user_id, role, content, status, created_at)
       VALUES ($1, $2, 'assistant', $3, $4, now() + interval '1 millisecond') RETURNING id`,
      [conversationId, userId, result.content, result.status],
    );
    for (const c of result.citations) {
      await tx.query(
        `INSERT INTO citations (message_id, user_id, document_id, version_id, n, document_title, version, page_start, page_end, heading, quote)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [a.rows[0].id, userId, c.documentId, c.versionId, c.n, c.documentTitle, c.version, c.pageStart, c.pageEnd, c.heading, c.quote],
      );
    }
    return a.rows[0].id;
  }).catch(async (err) => {
    // A document can be deleted while its answer is being generated; the FK then
    // rejects the citation. Don't store an answer whose source no longer exists.
    if (err.code === "23503") return null;
    throw err;
  });
  if (!ids) return res.status(409).json({ error: "A document used for this answer was just deleted. Please ask again." });

  res.json({ conversationId, messages: (await loadMessages(userId, conversationId!)).slice(-2) });
});

async function loadMessages(userId: string, conversationId: string) {
  const { rows } = await pool.query(
    `SELECT m.id, m.role, m.content, m.status, m.created_at,
            COALESCE(json_agg(json_build_object(
              'n', c.n, 'documentId', c.document_id, 'documentTitle', c.document_title, 'version', c.version,
              'isCurrentVersion', d.current_version_id = c.version_id,
              'pageStart', c.page_start, 'pageEnd', c.page_end, 'heading', c.heading, 'quote', c.quote
            ) ORDER BY c.n) FILTER (WHERE c.id IS NOT NULL), '[]') AS citations
     FROM messages m
     LEFT JOIN citations c ON c.message_id = m.id AND c.user_id = m.user_id
     LEFT JOIN documents d ON d.id = c.document_id
     WHERE m.conversation_id = $1 AND m.user_id = $2
     GROUP BY m.id ORDER BY m.created_at`,
    [conversationId, userId],
  );
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    content: r.content,
    status: r.status,
    createdAt: r.created_at,
    citations: r.citations,
  }));
}
