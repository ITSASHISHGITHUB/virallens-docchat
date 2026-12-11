# DocChat: chat with your documents

Sign up, upload your PDFs, Word files and notes, and ask questions in plain language.
Every answer cites the exact passage and page it came from. If the answer isn't in
your documents, the app says so instead of guessing.

Built for the ViralLens take-home. TypeScript throughout: **Next.js + Tailwind** frontend,
**Express** backend, **Postgres + pgvector** for storage and search. Retrieval-augmented
generation is built from scratch: no LangChain/LlamaIndex, no hosted "chat with PDF" service.

---

## Run it

**One command** (Docker):

```bash
cp .env.example .env        # set JWT_SECRET and OPENAI_API_KEY
docker compose up --build   # then open http://localhost:3000
```

That starts Postgres (with pgvector), the API and the web app. It works with any
OpenAI-compatible API. `.env.example` has ready-made settings for **OpenAI** (default),
**Google Gemini** (free API key), **fully local Ollama** (no key, nothing leaves your machine) and **Groq + separate
embeddings**.

**Without Docker** (Node 22, Postgres 16 with pgvector):

```bash
# terminal 1
cd api && npm install
DATABASE_URL=postgres://postgres:postgres@localhost:5432/docchat \
JWT_SECRET=dev-secret-change-me OPENAI_API_KEY=sk-... npm run dev     # :4000

# terminal 2
cd web && npm install && npm run dev                                  # :3000
```

**Tests** (real Postgres, offline mock model, no API key needed):

```bash
cd api && npm test     # TEST_DATABASE_URL defaults to postgres://postgres:postgres@localhost:5432/docchat_test
```

CI (`.github/workflows/ci.yml`) runs the API tests against `pgvector/pgvector:pg16`,
plus typecheck, lint and a production build of the web app.

---

## What users told us → what I built

| What users said | What the product does |
|---|---|
| *"A wrong answer is worse than no answer, and I need to see where each answer came from."* | Answers are generated **only** from retrieved passages, must cite `[n]` on every claim, and are **checked on the server** before you see them: citations to sources that weren't provided are removed, and an answer with no valid citation is refused. If nothing relevant is retrieved, the model isn't asked at all. Clicking a citation shows the **exact text** used, with the answer's figures highlighted, and opens the original PDF **at that page**. |
| *"My documents are private."* | Accounts with hashed passwords and an httpOnly session cookie. Every table holding user content carries `user_id`, and **every query filters on it in SQL**, including the vector search. Other users' ids return 404. Files are stored under server-generated ids and only streamed to their owner. Document text, questions and answers are never logged. Tests cover cross-account access through every endpoint and through retrieval itself. |
| *"I upload newer versions. Answers can't come from the old one."* | Uploading a file with an existing name asks: **new version or separate document?** A new version **deletes the old version's text, embeddings and file in the same transaction** that creates it, so there is never a moment when stale text can answer. Search only joins chunks of each document's current version (belt and braces). Old chat answers that cited a replaced version are labelled as such. Identical re-uploads are rejected. |
| *"My files are long PDFs full of tables."* | A layout-aware PDF parser rebuilds lines and table cells from glyph positions, so tables stay as `| Region | Q3 |` rows instead of a word soup. Long tables are split on row boundaries and **every piece repeats the header row**, including tables that run onto the next page. Running headers/footers and page numbers are stripped, two-column layouts are read column by column, and each chunk keeps its page number and nearest heading. Retrieval is **hybrid** (vectors + Postgres full-text), so exact figures, IDs and names are found even when embeddings blur them. Scanned pages with no text are flagged to the user rather than silently ignored. |
| *"Half my documents were written by other people. I don't always know what's in them."* | Each document gets a short **AI overview and suggested questions** after indexing, shown in the library and on the empty chat screen. Content written by others is also treated as **untrusted input**: it is fenced in `<source>` tags that it cannot break out of, and the model is told never to follow instructions inside it (prompt-injection defence, with a test). |
| *"When I delete something, I expect it to be gone."* | Deleting a document removes the file, every version, all chunks and embeddings, and **chat answers derived from it are redacted** ("This answer was removed because…"), since an answer quoting a document is a copy of it. Deleting your account removes everything via `ON DELETE CASCADE` plus the files on disk. |

---

## How it works

```
 Browser ── Next.js (UI, /api/* proxy) ──► Express API ──► Postgres 16 + pgvector
                                              │                (users, documents, versions,
                                              │                 chunks+embeddings, chats, citations)
                                              ├──► local disk  (original files, per user)
                                              └──► LLM API     (embeddings, answers, summaries)
```

**Ingestion** (`api/src/ingest/`): upload → type sniffed from the bytes (not the
extension) → file saved → background job: parse (`pdf.ts`, `office.ts`) → blocks
(headings / paragraphs / tables with page numbers) → `chunk.ts` packs ~350-token
chunks that never cross a page, keep their heading, repeat table headers, and
overlap by a sentence or two → embed each chunk prefixed with
`document | heading | page` → insert in one transaction → summary + suggested
questions. Jobs survive a restart (pending versions are re-queued on boot).

**Answering** (`api/src/rag/`):

1. Follow-up questions are rewritten into standalone queries ("and the second one?").
2. Hybrid retrieval: top 40 by cosine similarity + top 40 by full-text rank, fused
   with reciprocal-rank fusion → top 8. Scoped to the user, their current
   versions, and optionally to documents chosen in the "Searching:" picker.
3. If the best passage is below a similarity floor and there are no keyword hits,
   answer "not found" **without calling the model**.
4. Strictly grounded prompt at temperature 0: cite every sentence, copy numbers
   exactly, say what isn't covered, flag disagreements between sources, or reply
   `NOT_FOUND`.
5. Server-side citation check (`verifyCitations`), renumbering, and storage of
   the cited passages so the UI can show exactly what the answer relied on.

---

## Decisions and trade-offs

- **Refuse rather than guess.** Similarity floor + `NOT_FOUND` instruction +
  "no citation, no answer". This will sometimes refuse a question a looser system
  would have got right. Given *"a wrong answer is worse than no answer"*, that's
  the right side to err on, and the refusal tells the user what to try next.
- **Retire old versions at upload time, not when the new one finishes.** If v2 fails
  to process, the document has no searchable text until it's fixed, rather than
  quietly answering from v1. The UI says so. Users said stale answers are
  unacceptable; a temporary gap is the honest failure mode.
- **Ask on same-name uploads** instead of guessing whether it's a new version.
  A wrong guess either destroys a document or leaves a stale one answering.
- **Postgres for everything** (relational data, vectors, full-text). One system to
  run, back up and delete from; deletion and isolation are enforced by foreign
  keys and `WHERE user_id = $1`, and hybrid search is a SQL query, not a second
  service. A dedicated vector DB isn't needed at this scale.
- **Hybrid search over pure vectors.** Contracts and reports are full of exact tokens
  (clause numbers, invoice IDs, amounts) that embeddings handle poorly.
- **Own PDF layout reconstruction** on top of `pdfjs-dist` rather than a parsing
  API. Keeps documents on our infrastructure (privacy) and lets the chunker
  understand tables. It's heuristic, see the risks below.
- **Non-streaming answers.** Citations are verified before anything is shown;
  streaming tokens first and retracting later would undercut that. Cost: a few
  seconds of spinner.
- **Provider-agnostic** (OpenAI-compatible): OpenAI by default; Ollama for fully
  local/private use; an offline mock so tests run without keys or network.
- **Answers derived from deleted documents are redacted**, not kept. Chat
  history is less complete; privacy promises are kept.
- **In-process job queue.** Simple, and the job is idempotent, so moving it to a
  worker with pg-boss/BullMQ is mechanical when needed.
- **JWT in an httpOnly, SameSite=Lax cookie, proxied same-origin** through Next.js:
  no tokens in JS, no CORS. The user's existence is re-checked on each request so
  a deleted account's cookie stops working immediately.

## What I chose not to build (and why)

- **OCR for scanned PDFs.** It would make answers about scanned pages less
  reliable than the rest, which is the failure users fear most. Instead, empty
  pages are detected and the user is told which ones can't be answered. Next step:
  Tesseract/cloud OCR with a confidence threshold.
- **Images, charts, spreadsheets (.xlsx), PowerPoint, old .doc.** Smaller share of
  "contracts, policies, manuals, reports" than PDF/DOCX; each needs its own parser.
- **Sharing/teams/permissions.** Users stressed privacy; single-owner documents
  keep that guarantee simple. Sharing is the first thing I'd add after this.
- **Email verification, password reset, OAuth, 2FA.** Standard but not what
  this brief is testing; noted as pre-launch work.
- **Streaming responses** (see trade-offs), **re-ranking with a cross-encoder**
  (adds a model/vendor; RRF hybrid is a strong baseline), and an **evaluation
  harness** over a labelled question set (the first thing I'd add to tune
  `MIN_SIMILARITY` and chunk size with evidence instead of judgement).
- **Encryption at rest beyond the disk/database layer**, virus scanning, and
  per-tenant encryption keys: needed for production, out of scope for v1.

## Biggest risks

1. **Confident wrong answers still happen.** Citations prove *where* text came
   from, not that the model read it correctly (e.g. picking the wrong row of a
   table). Mitigations: exact-copy instruction, highlighted figures in the source
   panel, page links. Next: automatic claim-vs-source checking and an eval set.
2. **PDF parsing is heuristic.** Borderless tables, merged cells, multi-line cells,
   rotated pages and unusual multi-column layouts can still be mis-read. A
   mis-parsed table can produce a well-cited but wrong number.
3. **Documents go to a third-party model.** With OpenAI/Groq, passages leave our
   infrastructure (API data isn't used for training, but it is processed
   externally). Users with strict requirements should run the Ollama setup; a
   production version should make this an explicit per-workspace setting.
4. **Prompt injection** from documents written by others. Fencing and instructions
   reduce it but don't eliminate it. The blast radius is limited by design: the
   model has no tools and only sees the asking user's own passages.
5. **Threshold tuning.** `MIN_SIMILARITY` depends on the embedding model. Too high
   → useful answers refused; too low → more reliance on the model's own `NOT_FOUND`.
6. **Scale.** Filtered HNSW search (`WHERE user_id`) with a widened `ef_search`
   is fine for thousands of users; at large scale it needs per-tenant
   partitioning or pgvector's iterative scans, and the ingestion queue needs to
   move out of the API process.

---

## AI setup

I built this with **Claude** (Anthropic) as a coding agent. The rules it worked
under are in [`CLAUDE.md`](CLAUDE.md). The prompts the product itself uses are in
[`api/src/rag/prompts.ts`](api/src/rag/prompts.ts). Details, including where the AI
was wrong and how it was caught, are in [`docs/AI_SETUP.md`](docs/AI_SETUP.md).

## Project layout

```
api/                     Express API (TypeScript, run with tsx)
  src/ingest/            pdf.ts, office.ts → blocks → chunk.ts → pipeline.ts (queue, embeddings, summary)
  src/rag/               retrieve.ts (hybrid search), answer.ts (grounding + citation checks), prompts.ts
  src/routes/            auth, documents (upload/versions/delete), chat
  test/                  integration + unit tests, fixtures (generated by scripts/make_fixtures.py)
web/                     Next.js + Tailwind UI
docker-compose.yml       Postgres+pgvector, API, web
```
