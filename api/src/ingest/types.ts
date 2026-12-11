/** A structural unit of a parsed document. Chunks are packed from blocks. */
export type Block =
  | { kind: "heading"; page: number | null; text: string }
  | { kind: "text"; page: number | null; text: string }
  /** rows[0] is treated as the header row and repeated when a table is split. */
  | { kind: "table"; page: number | null; rows: string[] };

export type ParsedDocument = {
  blocks: Block[];
  pageCount: number | null;
  /** Shown to the user, e.g. "Pages 4-6 had no extractable text (scanned?)". */
  warnings: string[];
};

export class UnsupportedDocumentError extends Error {}

/** Postgres rejects NUL bytes; PDFs and DOCX files routinely contain odd control chars. */
export function clean(s: string): string {
  return s
    .replace(/\u0000/g, "")
    .replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/­/g, "")
    .replace(/[ \t ]+/g, " ")
    .trim();
}
