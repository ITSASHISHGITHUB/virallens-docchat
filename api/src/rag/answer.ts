import { ai, type ChatMessage } from "../ai/provider.js";
import { config } from "../config.js";
import { NOT_FOUND, answerPrompt, rewritePrompt, type PromptSource } from "./prompts.js";
import { retrieve, type RetrievedChunk } from "./retrieve.js";

export type Citation = {
  n: number;
  documentId: string;
  versionId: string;
  documentTitle: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  quote: string;
};

export type AnswerResult =
  | { status: "answered"; content: string; citations: Citation[] }
  | { status: "not_found"; content: string; citations: [] };

export const NOT_FOUND_MESSAGE =
  "I couldn't find an answer to that in your documents, so I'd rather not guess. Try rephrasing, or check that the right document is uploaded and has finished processing.";

const UNSUPPORTED_MESSAGE =
  "I found related passages, but couldn't produce an answer that I could tie to a specific source, so I'm not showing one. Try asking more specifically.";

/**
 * The answer pipeline, built around "a wrong answer is worse than no answer":
 *   1. rewrite follow-ups into standalone queries (so "and the second one?" retrieves well)
 *   2. hybrid retrieval scoped to the user's current document versions
 *   3. refuse before calling the model if nothing relevant was retrieved
 *   4. strictly grounded generation, model may answer NOT_FOUND
 *   5. verify citations: drop any that point at sources we didn't provide, and
 *      refuse the whole answer if nothing it says is cited
 */
export async function answerQuestion(
  userId: string,
  question: string,
  history: ChatMessage[],
  documentIds?: string[],
): Promise<AnswerResult> {
  const standalone = history.length
    ? (await ai().complete(rewritePrompt(history, question), { maxTokens: 120 })).trim() || question
    : question;

  const { chunks, bestSimilarity, keywordHits } = await retrieve(userId, standalone, documentIds);
  if (!chunks.length || (bestSimilarity < config.MIN_SIMILARITY && keywordHits === 0)) {
    return { status: "not_found", content: NOT_FOUND_MESSAGE, citations: [] };
  }

  const sources: PromptSource[] = chunks.map((c, i) => ({
    n: i + 1,
    title: c.title,
    version: c.version,
    page: c.pageStart,
    heading: c.heading,
    content: c.content,
  }));

  const raw = await ai().complete(answerPrompt(question, sources, history.slice(-6)));
  return verifyCitations(raw, chunks);
}

export function verifyCitations(raw: string, chunks: RetrievedChunk[]): AnswerResult {
  const text = raw.trim();
  if (!text || text.replace(/[^A-Z_]/g, "") === NOT_FOUND || text.startsWith(NOT_FOUND)) {
    return { status: "not_found", content: NOT_FOUND_MESSAGE, citations: [] };
  }

  // Renumber citations 1..m in order of first use, discarding invented ones.
  const renumber = new Map<number, number>();
  const cleaned = text
    .replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_, group: string) =>
      group
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => n >= 1 && n <= chunks.length)
        .map((n) => {
          if (!renumber.has(n)) renumber.set(n, renumber.size + 1);
          return `[${renumber.get(n)}]`;
        })
        .join(""),
    )
    .replace(new RegExp(`\\s*${NOT_FOUND}\\s*`, "g"), " ")
    .replace(/[ \t]+\n/g, "\n")
    .trim();

  if (renumber.size === 0) {
    return { status: "not_found", content: UNSUPPORTED_MESSAGE, citations: [] };
  }

  const citations: Citation[] = [...renumber.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([orig, n]) => {
      const c = chunks[orig - 1];
      return {
        n,
        documentId: c.documentId,
        versionId: c.versionId,
        documentTitle: c.title,
        version: c.version,
        pageStart: c.pageStart,
        pageEnd: c.pageEnd,
        heading: c.heading,
        quote: c.content,
      };
    });
  return { status: "answered", content: cleaned, citations };
}
