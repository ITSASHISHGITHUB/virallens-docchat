import pgvector from "pgvector/pg";
import { pool, withTx } from "../db.js";
import { ai } from "../ai/provider.js";
import { readFile } from "../storage.js";
import { chunkBlocks, type Chunk } from "./chunk.js";
import { detectKind, parseFile } from "./parse.js";
import { UnsupportedDocumentError } from "./types.js";
import { summarisePrompt } from "../rag/prompts.js";
import { aiErrorMessage } from "../ai/provider.js";

/**
 * In-process ingestion queue. Uploads return immediately; parsing + embedding
 * happen here and the UI polls the document status. On boot, anything left in
 * "processing" (e.g. the server restarted mid-job) is picked up again.
 *
 * Trade-off: a single API process. A real deployment would move this to a
 * worker + durable queue (pg-boss / BullMQ); the job is idempotent so that
 * move is mechanical.
 */
const CONCURRENCY = 2;
const queue: string[] = [];
let running = 0;
const idleWaiters: (() => void)[] = [];

export function enqueue(versionId: string) {
  queue.push(versionId);
  pump();
}

/** For tests: resolves when the queue is drained. */
export function whenIdle(): Promise<void> {
  if (running === 0 && queue.length === 0) return Promise.resolve();
  return new Promise((r) => idleWaiters.push(r));
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const id = queue.shift()!;
    running++;
    processVersion(id)
      .catch((err) => console.error(`[ingest] version ${id} crashed:`, err?.message ?? err))
      .finally(() => {
        running--;
        pump();
        if (running === 0 && queue.length === 0) idleWaiters.splice(0).forEach((r) => r());
      });
  }
}

export async function resumePending() {
  const { rows } = await pool.query(`SELECT id FROM document_versions WHERE status = 'processing' ORDER BY created_at`);
  rows.forEach((r) => enqueue(r.id));
  if (rows.length) console.log(`[ingest] resumed ${rows.length} pending document(s)`);
}

export function embeddingText(title: string, c: Pick<Chunk, "heading" | "pageStart" | "content">) {
  const where = [title, c.heading, c.pageStart ? `page ${c.pageStart}` : null].filter(Boolean).join(" | ");
  return `${where}\n${c.content}`;
}

async function processVersion(versionId: string) {
  const { rows } = await pool.query(
    `SELECT v.*, d.title FROM document_versions v JOIN documents d ON d.id = v.document_id
     WHERE v.id = $1 AND v.status = 'processing'`,
    [versionId],
  );
  const v = rows[0];
  if (!v) return; // deleted or superseded while queued

  const started = Date.now();
  try {
    const data = await readFile(v.storage_path);
    const parsed = await parseFile(detectKind(v.filename, data), data);
    const chunks = chunkBlocks(parsed.blocks);
    if (!chunks.length) throw new UnsupportedDocumentError("No readable text was found in this file.");

    const vectors = await ai().embed(chunks.map((c) => embeddingText(v.title, c)));

    const stored = await withTx(async (tx) => {
      // Re-check under lock: the user may have deleted the document or uploaded
      // a newer version while we were embedding. Never resurrect stale content.
      const cur = await tx.query(
        `SELECT 1 FROM documents d JOIN document_versions v ON v.id = d.current_version_id
         WHERE d.current_version_id = $1 AND v.status = 'processing' FOR UPDATE OF d`,
        [versionId],
      );
      if (!cur.rowCount) return false;
      for (let i = 0; i < chunks.length; i += 200) {
        const slice = chunks.slice(i, i + 200);
        const values: unknown[] = [];
        const tuples = slice.map((c, j) => {
          const b = values.length;
          values.push(v.user_id, v.document_id, versionId, c.ord, c.pageStart, c.pageEnd, c.heading, c.content,
            pgvector.toSql(vectors[i + j]));
          return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9})`;
        });
        await tx.query(
          `INSERT INTO chunks (user_id, document_id, version_id, ord, page_start, page_end, heading, content, embedding)
           VALUES ${tuples.join(",")}`,
          values,
        );
      }
      await tx.query(
        `UPDATE document_versions SET status='ready', page_count=$2, chunk_count=$3, warnings=$4, processed_at=now()
         WHERE id=$1`,
        [versionId, parsed.pageCount, chunks.length, JSON.stringify(parsed.warnings)],
      );
      return true;
    });
    if (!stored) return;
    console.log(`[ingest] version ${versionId}: ${chunks.length} chunks in ${Date.now() - started}ms`);

    await summarise(versionId, v.title, chunks).catch((err) =>
      console.warn(`[ingest] summary failed for ${versionId}: ${err?.message ?? err}`),
    );
  } catch (err: any) {
    const userMessage =
      err instanceof UnsupportedDocumentError
        ? err.message
        : aiErrorMessage(err) ?? "Processing failed. Try uploading again; if it keeps failing the file may be damaged.";
    if (!(err instanceof UnsupportedDocumentError)) console.error(`[ingest] ${versionId}:`, err?.message ?? err);
    await pool.query(`UPDATE document_versions SET status='failed', error=$2, processed_at=now() WHERE id=$1`, [
      versionId,
      userMessage,
    ]);
  }
}

/**
 * "Half my documents were written by other people. I don't always know what's
 * in them." Every document gets a short overview and questions it can answer.
 */
async function summarise(versionId: string, title: string, chunks: Chunk[]) {
  let sample = "";
  for (const c of chunks) {
    if (sample.length > 7000) break;
    sample += `\n[${c.pageStart ? `p.${c.pageStart}` : "section"}] ${c.content}\n`;
  }
  const raw = await ai().complete(summarisePrompt(title, sample, chunks.length), { maxTokens: 400 });
  const json = raw.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return;
  const parsed = JSON.parse(json);
  const summary = typeof parsed.summary === "string" ? parsed.summary.slice(0, 1200) : null;
  const questions = Array.isArray(parsed.questions)
    ? parsed.questions.filter((q: unknown) => typeof q === "string").slice(0, 4)
    : [];
  await pool.query(`UPDATE document_versions SET summary=$2, suggested_questions=$3 WHERE id=$1`, [
    versionId,
    summary,
    JSON.stringify(questions),
  ]);
}
