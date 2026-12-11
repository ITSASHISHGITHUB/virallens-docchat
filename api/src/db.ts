import pg from "pg";
import { config } from "./config.js";

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });

// Note: vectors are sent as text via pgvector.toSql() and never read back, so we
// deliberately don't register the pg type parser on connect (doing so fails on a
// fresh database where the extension doesn't exist yet).

export type Queryable = Pick<pg.PoolClient, "query">;

export async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Idempotent schema setup, run on every boot. Small enough that a migration
 * framework would be more moving parts than it is worth for v1.
 *
 * Ownership rule: every table that holds user content carries user_id directly,
 * so every read can be scoped with a plain `WHERE user_id = $1` (no joins that
 * could be forgotten), and everything cascades from users -> documents.
 */
export async function migrate(): Promise<void> {
  const dim = config.EMBEDDING_DIM;
  await pool.query(`CREATE EXTENSION IF NOT EXISTS vector`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text NOT NULL UNIQUE,
      password_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title text NOT NULL,
      current_version_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS documents_user_idx ON documents(user_id);

    CREATE TABLE IF NOT EXISTS document_versions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      version int NOT NULL,
      filename text NOT NULL,
      mime_type text NOT NULL,
      size_bytes bigint NOT NULL,
      sha256 text NOT NULL,
      storage_path text,
      -- processing | ready | failed | superseded
      status text NOT NULL DEFAULT 'processing',
      error text,
      page_count int,
      chunk_count int,
      warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
      summary text,
      suggested_questions jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      processed_at timestamptz,
      UNIQUE (document_id, version)
    );
    CREATE INDEX IF NOT EXISTS versions_user_idx ON document_versions(user_id);

    CREATE TABLE IF NOT EXISTS chunks (
      id bigserial PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
      ord int NOT NULL,
      page_start int,
      page_end int,
      heading text,
      content text NOT NULL,
      embedding vector(${dim}) NOT NULL,
      tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
    );
    CREATE INDEX IF NOT EXISTS chunks_user_idx ON chunks(user_id);
    CREATE INDEX IF NOT EXISTS chunks_version_idx ON chunks(version_id);
    CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin(tsv);
    CREATE INDEX IF NOT EXISTS chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops);

    CREATE TABLE IF NOT EXISTS conversations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title text NOT NULL DEFAULT 'New chat',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS conversations_user_idx ON conversations(user_id);

    CREATE TABLE IF NOT EXISTS messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role text NOT NULL,
      content text NOT NULL,
      -- user | answered | not_found | redacted | error
      status text NOT NULL DEFAULT 'answered',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS messages_conv_idx ON messages(conversation_id, created_at);

    CREATE TABLE IF NOT EXISTS citations (
      id bigserial PRIMARY KEY,
      message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      -- Deleting a document deletes every citation (and quote) taken from it.
      document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
      n int NOT NULL,
      document_title text NOT NULL,
      version int NOT NULL,
      page_start int,
      page_end int,
      heading text,
      quote text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS citations_message_idx ON citations(message_id);
    CREATE INDEX IF NOT EXISTS citations_document_idx ON citations(document_id);
  `);

  // Guard against silently mixing embedding sizes if EMBEDDING_DIM changes.
  const { rows } = await pool.query(
    `SELECT atttypmod AS dim FROM pg_attribute
     WHERE attrelid = 'chunks'::regclass AND attname = 'embedding'`,
  );
  if (rows[0] && rows[0].dim !== dim) {
    throw new Error(
      `Database was created with EMBEDDING_DIM=${rows[0].dim} but config says ${dim}. ` +
        `Use the original embedding model or reset the database volume.`,
    );
  }
}
