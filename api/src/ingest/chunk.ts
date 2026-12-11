import type { Block } from "./types.js";

export type Chunk = {
  ord: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  content: string;
};

const MAX_CHARS = 1400;
const OVERLAP_CHARS = 250;

const cols = (row: string) => row.split("|").length - 2;

/**
 * Packs blocks into ~350-token chunks.
 *  - A chunk never crosses a page, so every citation points at one page.
 *  - The nearest heading travels with each chunk (used for retrieval + display).
 *  - Tables are split on row boundaries only, and every piece starts with the
 *    table's header row, including tables continuing onto the next page.
 *  - Consecutive prose chunks overlap by a sentence or two.
 */
export function chunkBlocks(blocks: Block[]): Chunk[] {
  const chunks: Chunk[] = [];
  let parts: string[] = [];
  let size = 0;
  let page: number | null = null;
  let heading: string | null = null;
  let chunkHeading: string | null = null;
  let lastTable: { header: string; cols: number; page: number | null } | null = null;
  let prevKind: Block["kind"] | null = null;
  let lastProse = "";

  const flush = (carryOverlap: boolean) => {
    const content = parts.join("\n\n").trim();
    if (content) chunks.push({ ord: chunks.length, pageStart: page, pageEnd: page, heading: chunkHeading, content });
    parts = [];
    size = 0;
    chunkHeading = heading;
    if (carryOverlap && lastProse) {
      const tail = tailSentences(lastProse, OVERLAP_CHARS);
      if (tail) {
        parts.push(tail);
        size = tail.length;
      }
    }
  };
  const add = (text: string) => {
    if (size + text.length > MAX_CHARS && size > 0) flush(true);
    parts.push(text);
    size += text.length + 2;
  };

  for (const block of blocks) {
    const prevWasTable = prevKind === "table";
    prevKind = block.kind;
    if (block.page !== page) {
      flush(false);
      page = block.page;
      lastProse = "";
    }
    if (block.kind === "heading") {
      if (size > MAX_CHARS * 0.4) flush(false);
      heading = block.text;
      if (!size) chunkHeading = heading;
      add(block.text);
      lastProse = "";
      continue;
    }
    if (block.kind === "text") {
      for (const piece of splitLong(block.text, MAX_CHARS)) {
        add(piece);
        lastProse = piece;
      }
      continue;
    }

    // Table
    let rows = block.rows;
    let header = rows[0];
    const continued =
      prevWasTable &&
      lastTable &&
      block.page !== null &&
      lastTable.page === block.page - 1 &&
      parts.length === 0 &&
      cols(rows[0]) === lastTable.cols &&
      rows[0] !== lastTable.header;
    if (continued && lastTable) {
      // Table running over from the previous page: re-attach its header.
      header = lastTable.header;
      rows = [header, ...rows];
    }
    lastTable = { header, cols: cols(header), page: block.page };
    lastProse = "";

    let current: string[] = [];
    const tableText = (rs: string[]) => rs.join("\n");
    for (const row of rows) {
      const candidate = tableText([...current, row]);
      if (current.length > 1 && size + candidate.length > MAX_CHARS) {
        add(tableText(current));
        flush(false);
        current = [header, "(table continued)"];
      }
      current.push(row);
    }
    if (current.length) add(tableText(current));
  }
  flush(false);
  return chunks.filter((c) => c.content.replace(/[|\-\s]/g, "").length >= 15);
}

function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > max) {
      out.push(cur.trim());
      cur = "";
    }
    if (s.length > max) {
      for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max).trim());
    } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function tailSentences(text: string, max: number): string {
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*/g);
  if (!sentences) return "";
  let tail = "";
  for (let i = sentences.length - 1; i >= 0; i--) {
    if (tail.length + sentences[i].length > max) break;
    tail = sentences[i] + tail;
  }
  return tail.trim();
}
