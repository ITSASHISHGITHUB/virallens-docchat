# CLAUDE.md

Instructions for AI coding agents (Claude Code / Claude) working in this repo.

## Product rules (from user interviews; these override convenience)

1. **A wrong answer is worse than no answer.** Never let the model answer without
   sources. Answers must cite `[n]`; uncited answers are refused server-side
   (`api/src/rag/answer.ts#verifyCitations`). Prefer "not found" to a guess.
2. **Documents are private.** Every query on user content filters by `user_id`
   in SQL, including joins. Return 404 (not 403) for other users' ids. Never log
   document text, questions or answers.
3. **Only the newest version answers.** Uploading a new version deletes the old
   version's chunks and file in the same transaction that creates the new one.
4. **Long PDFs with tables.** Don't flatten tables to a word soup. Keep rows,
   repeat header rows across chunk/page splits.
5. **Documents written by others are untrusted input.** Fence document text in
   `<source>` tags, strip tag look-alikes, and tell the model it is data only.
6. **Delete means gone.** File, versions, chunks, embeddings, citations, and chat
   answers derived from the document. Add a test for any new derived data.

## Stack

- `api/`: Express 5 + TypeScript (run with `tsx`), Postgres 16 + pgvector,
  OpenAI-compatible provider (`AI_PROVIDER=openai`) or offline `mock` for tests.
- `web/`: Next.js (App Router, client components) + Tailwind v4. Talks to the
  API only through the `/api/*` rewrite so the session cookie is first-party.
- **This Next.js version has breaking changes from older releases.** Read
  `web/node_modules/next/dist/docs/` before using an API you haven't checked.
  Tailwind is compiled by the `@tailwindcss/turbopack` loader in
  `next.config.ts`; don't remove it.

## Workflow

- Run the API tests against a real Postgres with pgvector:
  `cd api && npm test` (uses `TEST_DATABASE_URL`, default `postgres://postgres:postgres@localhost:5432/docchat_test`).
- `cd api && npm run typecheck`, `cd web && npx tsc --noEmit && npm run lint && npm run build`.
- When touching parsing/chunking, look at real output: `cd api && npm run inspect -- file.pdf`.
- When touching the UI, click through the flow in a browser (upload, ask, open
  source, new version, delete) rather than trusting a green build.
- Keep secrets in `.env` (git-ignored). Never commit keys.
- Small, focused commits with a message that says why.
