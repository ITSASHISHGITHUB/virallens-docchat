import { parsePdf } from "./pdf.js";
import { parseDocx, parseText } from "./office.js";
import { type ParsedDocument, UnsupportedDocumentError } from "./types.js";

export const ACCEPTED = ".pdf, .docx, .txt, .md";

export type FileKind = "pdf" | "docx" | "text";

/** Decide the type from the bytes, not just the extension a user can rename. */
export function detectKind(filename: string, data: Buffer): FileKind {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  const isZip = data[0] === 0x50 && data[1] === 0x4b;
  if (isZip && ext === "docx") return "docx";
  if (["txt", "md", "markdown"].includes(ext) && !data.subarray(0, 4096).includes(0)) return "text";
  if (ext === "doc") throw new UnsupportedDocumentError("Old .doc files aren't supported. Save it as .docx or PDF.");
  throw new UnsupportedDocumentError(`Unsupported file type. Supported: ${ACCEPTED}`);
}

export const MIME: Record<FileKind, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  text: "text/plain",
};

export async function parseFile(kind: FileKind, data: Buffer): Promise<ParsedDocument> {
  if (kind === "pdf") return parsePdf(data);
  if (kind === "docx") return parseDocx(data);
  return parseText(data);
}
