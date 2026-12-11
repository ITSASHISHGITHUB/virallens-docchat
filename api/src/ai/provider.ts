import OpenAI from "openai";
import { config } from "../config.js";
import { MockProvider } from "./mock.js";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export interface AIProvider {
  embed(texts: string[]): Promise<number[][]>;
  complete(messages: ChatMessage[], opts?: { maxTokens?: number }): Promise<string>;
}

const EMBED_BATCH = 64;

class OpenAICompatibleProvider implements AIProvider {
  private chat: OpenAI;
  private embedder: OpenAI;

  constructor() {
    this.chat = new OpenAI({
      apiKey: config.OPENAI_API_KEY || "not-needed",
      baseURL: config.OPENAI_BASE_URL || undefined,
      // Fail fast instead of hanging when a provider is overloaded (seen with Gemini 503s).
      timeout: 60_000,
    });
    // Embeddings can come from a different endpoint (e.g. Groq has chat but no embeddings).
    this.embedder = new OpenAI({
      apiKey: config.EMBEDDING_API_KEY || config.OPENAI_API_KEY || "not-needed",
      baseURL: config.EMBEDDING_BASE_URL || config.OPENAI_BASE_URL || undefined,
    });
  }

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH);
      const res = await this.embedder.embeddings.create({
        model: config.EMBEDDING_MODEL,
        input: batch,
        // Models with adjustable output size (OpenAI text-embedding-3, Gemini) are asked for
        // exactly EMBEDDING_DIM, so e.g. Gemini's 3072-d vectors fit pgvector's HNSW limit.
        ...(/^(text-embedding-3|gemini-embedding)/.test(config.EMBEDDING_MODEL) ? { dimensions: config.EMBEDDING_DIM } : {}),
      });
      const sorted = [...res.data].sort((a, b) => a.index - b.index);
      for (const d of sorted) {
        if (d.embedding.length !== config.EMBEDDING_DIM) {
          throw new Error(
            `Embedding model returned ${d.embedding.length} dimensions but EMBEDDING_DIM=${config.EMBEDDING_DIM}`,
          );
        }
        out.push(d.embedding as number[]);
      }
    }
    return out;
  }

  async complete(messages: ChatMessage[], opts: { maxTokens?: number } = {}): Promise<string> {
    const res = await this.chat.chat.completions.create({
      model: config.CHAT_MODEL,
      messages,
      temperature: 0,
      max_tokens: opts.maxTokens ?? 900,
    });
    return res.choices[0]?.message?.content?.trim() ?? "";
  }
}

/** Turns AI-provider failures (bad key, no credits, rate limits) into a message a user can act on. */
export function aiErrorMessage(err: any): string | null {
  const status = err?.status;
  if (status === 401) return "The AI service rejected the API key. Check OPENAI_API_KEY in .env.";
  if (status === 429 && /credit|quota|billing/i.test(String(err?.message)))
    return "The AI service account has no credits left. Add credits, then upload the file again.";
  if (status === 429) return "The AI service is rate-limiting requests. Wait a minute and try again.";
  if (status === 404) return "The configured AI model wasn't found. Check CHAT_MODEL / EMBEDDING_MODEL in .env.";
  if (typeof status === "number" || err?.code === "ECONNREFUSED") return "The AI service didn't respond. Please try again.";
  return null;
}

let instance: AIProvider | null = null;

export function ai(): AIProvider {
  if (!instance) {
    instance = config.AI_PROVIDER === "mock" ? new MockProvider(config.EMBEDDING_DIM) : new OpenAICompatibleProvider();
  }
  return instance;
}

/** Test hook. */
export function setProvider(p: AIProvider) {
  instance = p;
}
