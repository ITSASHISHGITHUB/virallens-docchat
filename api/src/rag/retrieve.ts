import pgvector from "pgvector/pg";
import { pool } from "../db.js";
import { ai } from "../ai/provider.js";
import { config } from "../config.js";

export type RetrievedChunk = {
  id: string;
  documentId: string;
  versionId: string;
  title: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  content: string;
  similarity: number | null;
  score: number;
};

const STOP = new Set(
  "a an the and or of to in on for is are was were be been with what which who whom when where why how does do did can could should would will this that these those it its as at by from about into than then there their them they i me my we our you your please tell show give find list".split(
    " ",
  ),
);

/** OR-query over the meaningful words, so a question doesn't need every word to match. */
export function keywordQuery(q: string): string | null {
  const words = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w) && w.length > 1);
  const unique = [...new Set(words)].slice(0, 24);
  return unique.length ? unique.join(" | ") : null;
}

/**
 * Hybrid retrieval: semantic (pgvector cosine) + lexical (Postgres full-text),
 * merged with reciprocal-rank fusion. Lexical search catches exact tokens that
 * embeddings blur: invoice numbers, clause IDs, names, figures in tables.
 *
 * Isolation and freshness are enforced in SQL, not in application code:
 *   - c.user_id = $1                       -> only this user's chunks
 *   - d.current_version_id = c.version_id  -> only the latest version of each document
 */
export async function retrieve(
  userId: string,
  query: string,
  documentIds?: string[],
): Promise<{ chunks: RetrievedChunk[]; bestSimilarity: number; keywordHits: number }> {
  const [vec] = await ai().embed([query]);
  const docFilter = documentIds?.length ? `AND c.document_id = ANY($3::uuid[])` : "";
  const params: unknown[] = [userId, pgvector.toSql(vec)];
  if (documentIds?.length) params.push(documentIds);

  const client = await pool.connect();
  let vectorRows: { id: string; sim: number }[] = [];
  let keywordRows: { id: string }[] = [];
  try {
    await client.query("BEGIN");
    // Filtered HNSW search: widen the candidate list so per-user filtering doesn't starve results.
    await client.query("SET LOCAL hnsw.ef_search = 200");
    vectorRows = (
      await client.query(
        `SELECT c.id, 1 - (c.embedding <=> $2) AS sim
         FROM chunks c JOIN documents d ON d.current_version_id = c.version_id AND d.user_id = c.user_id
         WHERE c.user_id = $1 ${docFilter}
         ORDER BY c.embedding <=> $2
         LIMIT 40`,
        params,
      )
    ).rows;
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }

  const kq = keywordQuery(query);
  if (kq) {
    const kParams: unknown[] = [userId, kq];
    if (documentIds?.length) kParams.push(documentIds);
    keywordRows = (
      await pool.query(
        `SELECT c.id
         FROM chunks c JOIN documents d ON d.current_version_id = c.version_id AND d.user_id = c.user_id,
              to_tsquery('english', $2) q
         WHERE c.user_id = $1 AND c.tsv @@ q ${docFilter}
         ORDER BY ts_rank_cd(c.tsv, q, 32) DESC
         LIMIT 40`,
        kParams,
      )
    ).rows;
  }

  const fused = new Map<string, number>();
  const K = 60;
  vectorRows.forEach((r, i) => fused.set(r.id, (fused.get(r.id) ?? 0) + 1 / (K + i + 1)));
  keywordRows.forEach((r, i) => fused.set(r.id, (fused.get(r.id) ?? 0) + 1 / (K + i + 1)));
  const top = [...fused.entries()].sort((a, b) => b[1] - a[1]).slice(0, config.RETRIEVAL_TOP_K);
  const bestSimilarity = vectorRows.length ? Number(vectorRows[0].sim) : 0;
  if (!top.length) return { chunks: [], bestSimilarity, keywordHits: 0 };

  const simById = new Map(vectorRows.map((r) => [String(r.id), Number(r.sim)]));
  const { rows } = await pool.query(
    `SELECT c.id, c.document_id, c.version_id, d.title, v.version, c.page_start, c.page_end, c.heading, c.content
     FROM chunks c
     JOIN documents d ON d.id = c.document_id
     JOIN document_versions v ON v.id = c.version_id
     WHERE c.user_id = $1 AND c.id = ANY($2::bigint[])`,
    [userId, top.map(([id]) => id)],
  );
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const chunks = top
    .map(([id, score]) => {
      const r = byId.get(String(id));
      if (!r) return null;
      return {
        id: String(r.id),
        documentId: r.document_id,
        versionId: r.version_id,
        title: r.title,
        version: r.version,
        pageStart: r.page_start,
        pageEnd: r.page_end,
        heading: r.heading,
        content: r.content,
        similarity: simById.get(String(id)) ?? null,
        score,
      } satisfies RetrievedChunk;
    })
    .filter((c): c is RetrievedChunk => c !== null);

  return { chunks, bestSimilarity, keywordHits: keywordRows.length };
}
