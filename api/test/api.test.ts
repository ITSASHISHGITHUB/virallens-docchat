import fs from "node:fs";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { migrate, pool } from "../src/db.js";
import { whenIdle } from "../src/ingest/pipeline.js";
import { retrieve } from "../src/rag/retrieve.js";

/**
 * End-to-end through HTTP against a real Postgres + pgvector, with the offline
 * mock AI provider. These are the behaviours users told us they depend on.
 */
const app = createApp();
const fixture = (name: string) => fs.readFileSync(`test/fixtures/${name}`);

async function signup(email: string) {
  const agent = request.agent(app);
  const res = await agent.post("/auth/signup").send({ email, password: "correct horse battery" });
  expect(res.status).toBe(201);
  return { agent, id: res.body.user.id as string };
}

async function upload(agent: request.Agent, file: string, as = file, mode?: string) {
  const req = agent.post("/documents").attach("file", fixture(file), as);
  if (mode) req.field("mode", mode);
  return req;
}

async function waitReady(agent: request.Agent, id: string) {
  await whenIdle();
  const res = await agent.get(`/documents/${id}`);
  return res.body.document;
}

let alice: Awaited<ReturnType<typeof signup>>;
let bob: Awaited<ReturnType<typeof signup>>;
let reportId: string;

beforeAll(async () => {
  await migrate();
  await pool.query("TRUNCATE users CASCADE");
  fs.rmSync("data/test-uploads", { recursive: true, force: true });
  alice = await signup("alice@example.com");
  bob = await signup("bob@example.com");
});

afterAll(async () => {
  await pool.end();
});

describe("auth", () => {
  it("rejects duplicate emails, bad passwords and anonymous access", async () => {
    expect((await request(app).post("/auth/signup").send({ email: "ALICE@example.com", password: "whatever123" })).status).toBe(409);
    expect((await request(app).post("/auth/login").send({ email: "alice@example.com", password: "wrong-password" })).status).toBe(401);
    expect((await request(app).get("/documents")).status).toBe(401);
    const me = await alice.agent.get("/auth/me");
    expect(me.body.user.email).toBe("alice@example.com");
  });
});

describe("upload and answer with citations", () => {
  it("processes a PDF with tables and answers from it with page citations", async () => {
    const res = await upload(alice.agent, "annual-report.pdf");
    expect(res.status).toBe(201);
    reportId = res.body.documentId;
    const doc = await waitReady(alice.agent, reportId);
    expect(doc.current.status).toBe("ready");
    expect(doc.current.pageCount).toBe(3);
    expect(doc.current.summary).toBeTruthy();

    const ask = await alice.agent.post("/chat").send({ question: "Railways Q3 revenue region table" });
    expect(ask.status).toBe(200);
    const answer = ask.body.messages[1];
    expect(answer.status).toBe("answered");
    expect(answer.citations[0]).toMatchObject({ documentId: reportId, version: 1, pageStart: 1 });
    expect(answer.citations[0].quote).toContain("| Railways | 23.0 | 25.0 | 77.7 | 28.0 |");
  });

  it("says it can't find an answer instead of guessing", async () => {
    const ask = await alice.agent.post("/chat").send({ question: "Who won the football world cup?" });
    expect(ask.body.messages[1].status).toBe("not_found");
    expect(ask.body.messages[1].citations).toEqual([]);
  });

  it("rejects unsupported files", async () => {
    const res = await alice.agent.post("/documents").attach("file", Buffer.from("not a pdf"), "evil.pdf");
    expect(res.status).toBe(415);
  });
});

describe("privacy: users never see each other's documents", () => {
  it("hides documents, files and chats across accounts", async () => {
    expect((await bob.agent.get("/documents")).body.documents).toEqual([]);
    expect((await bob.agent.get(`/documents/${reportId}`)).status).toBe(404);
    expect((await bob.agent.get(`/documents/${reportId}/file`)).status).toBe(404);
    expect((await bob.agent.delete(`/documents/${reportId}`)).status).toBe(404);
    expect((await bob.agent.post(`/documents/${reportId}/versions`).attach("file", fixture("injection.txt"), "x.txt")).status).toBe(404);

    const convs = await alice.agent.get("/conversations");
    const aliceConv = convs.body.conversations[0].id;
    expect((await bob.agent.get(`/conversations/${aliceConv}`)).status).toBe(404);
    expect((await bob.agent.post("/chat").send({ conversationId: aliceConv, question: "hi" })).status).toBe(404);
  });

  it("never retrieves another user's chunks, even when asked to filter by their document id", async () => {
    await upload(bob.agent, "leave-policy.docx");
    await whenIdle();
    const r = await retrieve(bob.id, "Railways Q3 revenue region table", [reportId]);
    expect(r.chunks).toEqual([]);
    const all = await retrieve(bob.id, "Railways Q3 revenue region table");
    expect(all.chunks.every((c) => c.documentId !== reportId)).toBe(true);

    const ask = await bob.agent.post("/chat").send({ question: "Railways Q3 revenue region table" });
    for (const c of ask.body.messages[1].citations) expect(c.documentId).not.toBe(reportId);
  });
});

describe("versions: answers only come from the newest version", () => {
  it("asks before treating a same-name upload as a new version", async () => {
    const res = await upload(alice.agent, "annual-report-v2.pdf", "annual-report.pdf");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("possible_new_version");
    expect(res.body.existing.id).toBe(reportId);
  });

  it("retires the old version's text and file immediately", async () => {
    const before = await pool.query(`SELECT storage_path FROM document_versions WHERE document_id = $1`, [reportId]);
    const oldPath = before.rows[0].storage_path;
    expect(fs.existsSync(oldPath)).toBe(true);

    const res = await alice.agent
      .post(`/documents/${reportId}/versions`)
      .attach("file", fixture("annual-report-v2.pdf"), "annual-report.pdf");
    expect(res.status).toBe(201);
    expect(res.body.version).toBe(2);
    expect(fs.existsSync(oldPath)).toBe(false);

    const doc = await waitReady(alice.agent, reportId);
    expect(doc.current.version).toBe(2);
    expect(doc.versions.map((v: any) => v.status)).toEqual(["ready", "superseded"]);

    const stale = await pool.query(`SELECT count(*) FROM chunks WHERE content LIKE '%77.7%'`);
    expect(Number(stale.rows[0].count)).toBe(0);

    const ask = await alice.agent.post("/chat").send({ question: "Railways Q3 revenue region table" });
    const answer = ask.body.messages[1];
    expect(answer.citations[0].version).toBe(2);
    expect(answer.citations[0].quote).toContain("91.3");
    expect(JSON.stringify(answer)).not.toContain("77.7");
  });

  it("refuses to re-upload an identical file as a new version", async () => {
    const res = await alice.agent
      .post(`/documents/${reportId}/versions`)
      .attach("file", fixture("annual-report-v2.pdf"), "annual-report.pdf");
    expect(res.status).toBe(409);
  });
});

describe("deletion: gone means gone", () => {
  it("removes the file, the text, the embeddings and answers derived from it", async () => {
    const paths = await pool.query(`SELECT storage_path FROM document_versions WHERE document_id = $1`, [reportId]);
    const cited = await pool.query(`SELECT DISTINCT message_id FROM citations WHERE document_id = $1`, [reportId]);
    expect(cited.rowCount).toBeGreaterThan(0);

    expect((await alice.agent.delete(`/documents/${reportId}`)).status).toBe(200);

    for (const r of paths.rows) if (r.storage_path) expect(fs.existsSync(r.storage_path)).toBe(false);
    for (const t of ["chunks", "document_versions", "citations"]) {
      const n = await pool.query(`SELECT count(*) FROM ${t} WHERE document_id = $1`, [reportId]);
      expect(Number(n.rows[0].count)).toBe(0);
    }
    const msgs = await pool.query(`SELECT status, content FROM messages WHERE id = ANY($1::uuid[])`, [
      cited.rows.map((r) => r.message_id),
    ]);
    for (const m of msgs.rows) {
      expect(m.status).toBe("redacted");
      expect(m.content).not.toMatch(/Railways|91\.3|77\.7/);
    }
    const ask = await alice.agent.post("/chat").send({ question: "Railways Q3 revenue region table" });
    expect(ask.body.messages[1].status).toBe("not_found");
  });

  it("deleting an account removes everything the user ever uploaded", async () => {
    const res = await bob.agent.delete("/auth/account");
    expect(res.status).toBe(200);
    for (const t of ["documents", "chunks", "conversations", "messages"]) {
      const n = await pool.query(`SELECT count(*) FROM ${t} WHERE user_id = $1`, [bob.id]);
      expect(Number(n.rows[0].count)).toBe(0);
    }
    expect(fs.existsSync(`data/test-uploads/${bob.id}`)).toBe(false);
    expect((await bob.agent.get("/documents")).status).toBe(401);
  });
});
