import { z } from "zod";

/**
 * All configuration comes from the environment. Nothing secret lives in the repo:
 * see .env.example at the repo root for the full list.
 */
const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default("postgres://postgres:postgres@localhost:5432/docchat"),
  JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters"),
  UPLOAD_DIR: z.string().default("./data/uploads"),
  MAX_UPLOAD_MB: z.coerce.number().default(25),

  // "openai" = any OpenAI-compatible API (OpenAI, Groq, Gemini, Ollama, LM Studio...)
  // "mock"   = deterministic offline provider used by the test-suite
  AI_PROVIDER: z.enum(["openai", "mock"]).default("openai"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_BASE_URL: z.string().optional(),
  CHAT_MODEL: z.string().default("gpt-4o-mini"),
  EMBEDDING_API_KEY: z.string().optional(),
  EMBEDDING_BASE_URL: z.string().optional(),
  EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
  EMBEDDING_DIM: z.coerce.number().default(1536),

  // Retrieval tuning
  RETRIEVAL_TOP_K: z.coerce.number().default(8),
  // Minimum cosine similarity for the best chunk before we even ask the model.
  // Below this we answer "not found" instead of risking a guess.
  MIN_SIMILARITY: z.coerce.number().default(0.25),
});

export type Config = z.infer<typeof schema>;

function load(): Config {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${msg}`);
  }
  const cfg = parsed.data;
  if (cfg.AI_PROVIDER === "openai" && !cfg.OPENAI_API_KEY && !cfg.OPENAI_BASE_URL) {
    throw new Error(
      "AI_PROVIDER=openai needs OPENAI_API_KEY (or OPENAI_BASE_URL for a keyless local server such as Ollama).",
    );
  }
  return cfg;
}

export const config = load();
