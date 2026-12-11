import { createHash } from "node:crypto";
import type { AIProvider, ChatMessage } from "./provider.js";

/**
 * Offline, deterministic provider so the test-suite (and a reviewer without an
 * API key) can exercise the whole pipeline. Embeddings are hashed bag-of-words,
 * so cosine similarity tracks word overlap. The "model" answers extractively
 * with the first sentence of the best source, or NOT_FOUND.
 */
export class MockProvider implements AIProvider {
  constructor(private dim: number) {}

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.vector(t));
  }

  private vector(text: string): number[] {
    const v = new Array(this.dim).fill(0);
    const words = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
    for (const w of words) {
      if (STOP.has(w)) continue;
      const h = createHash("md5").update(w).digest();
      v[h.readUInt32LE(0) % this.dim] += 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  }

  async complete(messages: ChatMessage[]): Promise<string> {
    const system = messages[0]?.content ?? "";
    const last = messages[messages.length - 1]?.content ?? "";
    if (system.includes("Rewrite the user's latest question")) {
      return last.replace(/^[\s\S]*Latest question:\s*/i, "").trim();
    }
    if (system.includes("summarise")) {
      return JSON.stringify({ summary: "A test document.", questions: ["What is this document about?"] });
    }
    const m = last.match(/<source id="1"[^>]*>\n([\s\S]*?)\n<\/source>/);
    if (!m) return "NOT_FOUND";
    const sentence = m[1].split(/(?<=[.!?])\s/)[0].trim();
    return `${sentence} [1]`;
  }
}

const STOP = new Set(
  "the and for are but not you all any can had her was one our out has his how its may new now see who did get let put say she too use what when where which with this that from they will would there their about into than then them these those does doc document page".split(
    " ",
  ),
);
