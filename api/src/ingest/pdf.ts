import { type Block, type ParsedDocument, UnsupportedDocumentError, clean } from "./types.js";

/**
 * Layout-aware PDF text extraction.
 *
 * A plain `page.getTextContent().join(" ")` destroys tables: every cell ends up
 * on one long line and numbers lose their column headers. Instead we rebuild
 * lines from glyph positions, split lines into cells on large horizontal gaps,
 * and keep runs of multi-cell lines together as table blocks rendered as
 * `| a | b | c |` rows. The chunker later repeats a table's header row in every
 * chunk the table is split across, so "what was Q3 revenue?" still sees the
 * "Q3" column header next to the number.
 */

type Item = { str: string; x: number; y: number; w: number; size: number };
type Line = { y: number; size: number; cells: { x: number; text: string }[] };

// pdfjs is ESM-only; import lazily so the module loads fast and tests can skip it.
async function loadPdfjs() {
  return await import("pdfjs-dist/legacy/build/pdf.mjs");
}

export async function parsePdf(data: Buffer): Promise<ParsedDocument> {
  const pdfjs = await loadPdfjs();
  let doc;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(data),
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: 0,
    }).promise;
  } catch (err: any) {
    if (err?.name === "PasswordException") {
      throw new UnsupportedDocumentError("This PDF is password-protected. Remove the password and upload it again.");
    }
    throw new UnsupportedDocumentError("This file could not be read as a PDF. It may be damaged.");
  }

  const pageLines: Line[][] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const items: Item[] = [];
    for (const it of content.items as any[]) {
      if (typeof it.str !== "string" || !it.str.trim()) continue;
      const [a, b, , d, e, f] = it.transform as number[];
      const size = Math.max(Math.hypot(a, b), Math.abs(d), it.height || 0, 1);
      items.push({ str: it.str, x: e, y: f, w: it.width || 0, size });
    }
    pageLines.push(buildLines(items));
    page.cleanup();
  }
  await doc.destroy();

  stripRunningHeaders(pageLines);

  const blocks: Block[] = [];
  const warnings: string[] = [];
  const emptyPages: number[] = [];
  pageLines.forEach((lines, i) => {
    const pageNo = i + 1;
    const pageBlocks = linesToBlocks(lines, pageNo);
    if (pageBlocks.length === 0) emptyPages.push(pageNo);
    blocks.push(...pageBlocks);
  });

  const totalChars = blocks.reduce((n, b) => n + (b.kind === "table" ? b.rows.join("").length : b.text.length), 0);
  if (totalChars < 20) {
    throw new UnsupportedDocumentError(
      "No text could be extracted from this PDF. It looks like a scanned image; OCR is not supported yet.",
    );
  }
  if (emptyPages.length) {
    warnings.push(
      `${emptyPages.length} page(s) had no extractable text (${formatRanges(emptyPages)}). ` +
        `They may be scanned images or pictures, so questions about them can't be answered.`,
    );
  }
  return { blocks, pageCount: doc.numPages, warnings };
}

function buildLines(items: Item[]): Line[] {
  // PDF origin is bottom-left: sort top-to-bottom, then left-to-right.
  items.sort((p, q) => q.y - p.y || p.x - q.x);
  const rows: { y: number; size: number; items: Item[] }[] = [];
  for (const it of items) {
    const row = rows.find((r) => Math.abs(r.y - it.y) <= Math.max(2, Math.min(r.size, it.size) * 0.45));
    if (row) {
      row.items.push(it);
      row.size = Math.max(row.size, it.size);
    } else rows.push({ y: it.y, size: it.size, items: [it] });
  }
  rows.sort((p, q) => q.y - p.y);

  return rows.map((r) => {
    r.items.sort((p, q) => p.x - q.x);
    const cells: { x: number; text: string }[] = [];
    let cur: { x: number; text: string; end: number } | null = null;
    for (const it of r.items) {
      const gap = cur ? it.x - cur.end : 0;
      if (!cur || gap > Math.max(r.size * 0.9, 6)) {
        if (cur) cells.push({ x: cur.x, text: cur.text });
        cur = { x: it.x, text: it.str, end: it.x + it.w };
      } else {
        const needsSpace = gap > r.size * 0.12 && !cur.text.endsWith(" ") && !it.str.startsWith(" ");
        cur.text += (needsSpace ? " " : "") + it.str;
        cur.end = Math.max(cur.end, it.x + it.w);
      }
    }
    if (cur) cells.push({ x: cur.x, text: cur.text });
    return {
      y: r.y,
      size: r.size,
      cells: cells.map((c) => ({ x: c.x, text: clean(c.text) })).filter((c) => c.text),
    };
  }).filter((l) => l.cells.length > 0);
}

/** Remove page numbers and running headers/footers that repeat on most pages. */
function stripRunningHeaders(pages: Line[][]) {
  if (pages.length < 3) return;
  const key = (l: Line) => l.cells.map((c) => c.text).join(" ").toLowerCase().replace(/\d+/g, "#").trim();
  const counts = new Map<string, number>();
  for (const lines of pages) {
    const edge = new Set([...lines.slice(0, 2), ...lines.slice(-2)].map(key));
    for (const k of edge) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
  const repeated = new Set([...counts].filter(([k, n]) => n >= threshold && k.length < 120).map(([k]) => k));
  for (let i = 0; i < pages.length; i++) {
    const lines = pages[i];
    const edgeIdx = new Set([0, 1, lines.length - 2, lines.length - 1]);
    pages[i] = lines.filter((l, idx) => !(edgeIdx.has(idx) && repeated.has(key(l))));
  }
}

function linesToBlocks(lines: Line[], page: number): Block[] {
  if (!lines.length) return [];
  lines = maybeSplitTwoColumns(lines);

  const sizes = lines.map((l) => l.size).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)];
  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[] = [];
  let prevY: number | null = null;
  let prevSize = bodySize;

  const flushPara = () => {
    if (para.length) {
      const text = clean(para.join(" ").replace(/(\w)- (\p{Ll})/gu, "$1$2"));
      if (text) blocks.push({ kind: "text", page, text });
    }
    para = [];
  };
  const flushTable = () => {
    // A lone row at the very top of a page is usually a table running over from
    // the previous page; keep it as a table so the chunker can re-attach the header.
    if (table.length >= 2 || (table.length === 1 && blocks.length === 0 && para.length === 0))
      blocks.push({ kind: "table", page, rows: table });
    else if (table.length === 1) para.push(table[0].replace(/^\| | \|$/g, "").replace(/ \| /g, "  "));
    table = [];
  };

  for (const line of lines) {
    const text = line.cells.map((c) => c.text).join(" ");
    const gap = prevY === null ? 0 : prevY - line.y;
    const isHeading = line.size >= bodySize * 1.2 && text.length < 120 && line.cells.length === 1;
    const isRow = line.cells.length >= 2;

    if (isRow) {
      flushPara();
      table.push(`| ${line.cells.map((c) => c.text).join(" | ")} |`);
    } else if (isHeading) {
      flushTable();
      flushPara();
      blocks.push({ kind: "heading", page, text });
    } else {
      flushTable();
      if (prevY !== null && gap > Math.max(prevSize, line.size) * 1.9) flushPara();
      para.push(text);
    }
    prevY = line.y;
    prevSize = line.size;
  }
  flushTable();
  flushPara();
  return blocks;
}

/**
 * Two-column layouts look like a page full of two-cell "table rows". If most
 * lines split into two long cells at roughly the same x, read the left column
 * top-to-bottom and then the right one.
 */
function maybeSplitTwoColumns(lines: Line[]): Line[] {
  const two = lines.filter((l) => l.cells.length === 2 && l.cells.every((c) => c.text.length > 25));
  if (lines.length < 8 || two.length < lines.length * 0.5) return lines;
  const xs = two.map((l) => l.cells[1].x).sort((a, b) => a - b);
  const splitX = xs[Math.floor(xs.length / 2)] - 5;
  const left: Line[] = [];
  const right: Line[] = [];
  for (const l of lines) {
    const lc = l.cells.filter((c) => c.x < splitX);
    const rc = l.cells.filter((c) => c.x >= splitX);
    if (lc.length) left.push({ ...l, cells: [{ x: lc[0].x, text: lc.map((c) => c.text).join(" ") }] });
    if (rc.length) right.push({ ...l, cells: [{ x: rc[0].x, text: rc.map((c) => c.text).join(" ") }] });
  }
  // Fake a large gap between the columns so they don't merge into one paragraph.
  const minY = Math.min(...left.map((l) => l.y));
  const shift = Math.max(...right.map((l) => l.y)) - minY + 1000;
  return [...left, ...right.map((l) => ({ ...l, y: l.y - shift }))];
}

function formatRanges(nums: number[]): string {
  const parts: string[] = [];
  let start = nums[0];
  let prev = nums[0];
  for (const n of [...nums.slice(1), Infinity]) {
    if (n !== prev + 1) {
      parts.push(start === prev ? `p. ${start}` : `pp. ${start}-${prev}`);
      start = n;
    }
    prev = n;
  }
  return parts.join(", ");
}
