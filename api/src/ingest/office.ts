import mammoth from "mammoth";
import { type Block, type ParsedDocument, UnsupportedDocumentError, clean } from "./types.js";

const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/** DOCX -> HTML (mammoth keeps tables and headings) -> blocks. */
export async function parseDocx(data: Buffer): Promise<ParsedDocument> {
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: data })).value;
  } catch {
    throw new UnsupportedDocumentError("This file could not be read as a Word document.");
  }
  const blocks: Block[] = [];
  // Tokenise top-level elements in document order.
  const re = /<table[\s\S]*?<\/table>|<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>|<p[^>]*>[\s\S]*?<\/p>|<li[^>]*>[\s\S]*?<\/li>/g;
  for (const m of html.matchAll(re)) {
    const el = m[0];
    if (el.startsWith("<table")) {
      const rows = [...el.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => {
        const cells = [...r[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => clean(decode(c[1])));
        return `| ${cells.join(" | ")} |`;
      });
      if (rows.length) blocks.push({ kind: "table", page: null, rows });
    } else if (el.startsWith("<h")) {
      const text = clean(decode(el));
      if (text) blocks.push({ kind: "heading", page: null, text });
    } else {
      const text = clean(decode(el));
      if (text) blocks.push({ kind: "text", page: null, text: el.startsWith("<li") ? `• ${text}` : text });
    }
  }
  if (!blocks.length) throw new UnsupportedDocumentError("This Word document has no readable text.");
  return { blocks, pageCount: null, warnings: [] };
}

/** Plain text / Markdown: paragraphs split on blank lines, markdown headings and pipe tables kept. */
export function parseText(data: Buffer): ParsedDocument {
  const text = data.toString("utf8");
  if (text.includes("���")) {
    throw new UnsupportedDocumentError("This file doesn't look like UTF-8 text.");
  }
  const blocks: Block[] = [];
  for (const raw of text.split(/\n\s*\n/)) {
    const lines = raw.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
    if (!lines.length) continue;
    if (lines.length >= 2 && lines.every((l) => l.trim().startsWith("|"))) {
      const rows = lines.filter((l) => !/^\|?[\s:|-]+\|?$/.test(l.trim())).map((l) => clean(l));
      blocks.push({ kind: "table", page: null, rows });
      continue;
    }
    const h = lines[0].match(/^#{1,6}\s+(.*)$/);
    if (h) {
      blocks.push({ kind: "heading", page: null, text: clean(h[1]) });
      lines.shift();
    }
    const body = clean(lines.join(" "));
    if (body) blocks.push({ kind: "text", page: null, text: body });
  }
  if (!blocks.length) throw new UnsupportedDocumentError("This file is empty.");
  return { blocks, pageCount: null, warnings: [] };
}
