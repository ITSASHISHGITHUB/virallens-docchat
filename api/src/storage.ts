import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

/**
 * Original files live on local disk under UPLOAD_DIR/<userId>/<versionId>.
 * Paths are built only from server-generated UUIDs, never from user filenames.
 */
const root = path.resolve(config.UPLOAD_DIR);

const uuid = /^[0-9a-f-]{36}$/;

export function pathFor(userId: string, versionId: string): string {
  if (!uuid.test(userId) || !uuid.test(versionId)) throw new Error("bad id");
  return path.join(root, userId, versionId);
}

export async function saveFile(userId: string, versionId: string, data: Buffer): Promise<string> {
  const p = pathFor(userId, versionId);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, data, { mode: 0o600 });
  return p;
}

export async function readFile(p: string): Promise<Buffer> {
  return fs.readFile(p);
}

export async function removeFile(p: string | null | undefined): Promise<void> {
  if (!p) return;
  await fs.rm(p, { force: true });
}

export async function removeUserFiles(userId: string): Promise<void> {
  if (!uuid.test(userId)) throw new Error("bad id");
  await fs.rm(path.join(root, userId), { recursive: true, force: true });
}
