"use client";

import { useEffect, useRef, useState } from "react";
import { pageLabel, type Citation, type Doc, type Message } from "@/lib/api";
import { AnswerText } from "./AnswerText";
import { Spinner } from "./ui";

export function ChatView({
  messages,
  documents,
  pendingQuestion,
  error,
  scope,
  onScopeChange,
  onAsk,
  onCite,
  onUploadClick,
}: {
  messages: Message[];
  documents: Doc[];
  pendingQuestion: string | null;
  error: string | null;
  scope: string[];
  onScopeChange: (ids: string[]) => void;
  onAsk: (q: string) => void;
  onCite: (c: Citation, m: Message) => void;
  onUploadClick: () => void;
}) {
  const [draft, setDraft] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const ready = documents.filter((d) => d.current?.status === "ready");

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pendingQuestion]);

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    const q = draft.trim();
    if (!q || pendingQuestion) return;
    onAsk(q);
    setDraft("");
  }

  const empty = messages.length === 0 && !pendingQuestion;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
          {empty && <EmptyState documents={documents} ready={ready} onAsk={onAsk} onUploadClick={onUploadClick} />}
          <div className="space-y-6">
            {messages.map((m) => (
              <MessageView key={m.id} m={m} onCite={onCite} />
            ))}
            {pendingQuestion && (
              <>
                <UserBubble text={pendingQuestion} />
                <div className="flex items-center gap-2 text-sm text-stone-500">
                  <Spinner /> Searching your documents…
                </div>
              </>
            )}
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          </div>
          <div ref={bottom} />
        </div>
      </div>

      <div className="border-t border-stone-200 bg-white/80 backdrop-blur">
        <form onSubmit={submit} className="mx-auto max-w-3xl px-4 py-3 sm:px-6">
          <ScopePicker documents={ready} scope={scope} onChange={onScopeChange} />
          <div className="flex items-end gap-2 rounded-2xl border border-stone-300 bg-white p-2 shadow-sm focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-100">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) submit(e);
              }}
              rows={1}
              maxLength={2000}
              placeholder={ready.length ? "Ask a question about your documents…" : "Upload a document to start asking questions"}
              className="max-h-40 min-h-[2.5rem] flex-1 resize-none bg-transparent px-2 py-2 text-sm outline-none"
            />
            <button
              disabled={!draft.trim() || !!pendingQuestion}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-40"
            >
              Ask
            </button>
          </div>
          <p className="mt-1.5 text-center text-xs text-stone-400">
            Answers come only from your documents and link to their sources. If it isn&apos;t in them, you&apos;ll be told.
          </p>
        </form>
      </div>
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-indigo-600 px-4 py-2.5 text-sm text-white">
        {text}
      </div>
    </div>
  );
}

function MessageView({ m, onCite }: { m: Message; onCite: (c: Citation, m: Message) => void }) {
  if (m.role === "user") return <UserBubble text={m.content} />;
  if (m.status === "redacted")
    return <p className="text-sm italic text-stone-400">{m.content}</p>;
  if (m.status === "not_found")
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-700">Not found in your documents</p>
        {m.content}
      </div>
    );
  const stale = m.citations.some((c) => !c.isCurrentVersion);
  return (
    <div className="text-sm text-stone-800">
      <AnswerText text={m.content} citations={m.citations} onCite={(c) => onCite(c, m)} />
      {stale && (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
          Based on an older version of a document that has since been replaced. Ask again for an up-to-date answer.
        </p>
      )}
      {m.citations.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {m.citations.map((c) => (
            <button
              key={c.n}
              onClick={() => onCite(c, m)}
              className="flex max-w-full items-center gap-2 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-left text-xs hover:border-indigo-300 hover:bg-indigo-50"
            >
              <span className="flex h-4 min-w-4 items-center justify-center rounded bg-indigo-100 px-1 font-semibold text-indigo-700">
                {c.n}
              </span>
              <span className="truncate font-medium text-stone-700">{c.documentTitle}</span>
              {pageLabel(c) && <span className="shrink-0 text-stone-500">{pageLabel(c)}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ScopePicker({ documents, scope, onChange }: { documents: Doc[]; scope: string[]; onChange: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false);
  if (documents.length < 2) return null;
  const label =
    scope.length === 0
      ? "All documents"
      : scope.length === 1
        ? documents.find((d) => d.id === scope[0])?.title ?? "1 document"
        : `${scope.length} documents`;
  return (
    <div className="relative mb-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex max-w-full items-center gap-1 rounded-full border border-stone-200 bg-white px-3 py-1 text-xs text-stone-600 hover:bg-stone-50"
      >
        Searching: <span className="truncate font-medium text-stone-800">{label}</span> ▾
      </button>
      {open && (
        <div className="absolute bottom-full z-20 mb-2 max-h-72 w-80 max-w-[90vw] overflow-y-auto rounded-xl border border-stone-200 bg-white p-2 shadow-lg">
          <button
            type="button"
            onClick={() => {
              onChange([]);
              setOpen(false);
            }}
            className={`w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-stone-100 ${scope.length === 0 ? "font-semibold" : ""}`}
          >
            All documents
          </button>
          {documents.map((d) => (
            <label key={d.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-stone-100">
              <input
                type="checkbox"
                checked={scope.includes(d.id)}
                onChange={(e) => onChange(e.target.checked ? [...scope, d.id] : scope.filter((x) => x !== d.id))}
              />
              <span className="truncate">{d.title}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function EmptyState({
  documents,
  ready,
  onAsk,
  onUploadClick,
}: {
  documents: Doc[];
  ready: Doc[];
  onAsk: (q: string) => void;
  onUploadClick: () => void;
}) {
  if (documents.length === 0)
    return (
      <div className="mx-auto mt-16 max-w-md text-center">
        <h2 className="text-xl font-semibold">Ask questions about your documents</h2>
        <p className="mt-2 text-sm text-stone-500">
          Upload contracts, policies, manuals or reports. Every answer cites the page it came from, and when the answer
          isn&apos;t in your documents, you&apos;ll be told instead of getting a guess.
        </p>
        <button onClick={onUploadClick} className="mt-6 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700">
          Upload your first document
        </button>
      </div>
    );
  const withSummary = ready.filter((d) => d.current?.summary).slice(0, 4);
  return (
    <div className="mb-8 mt-6">
      <h2 className="text-lg font-semibold">What would you like to know?</h2>
      <p className="mt-1 text-sm text-stone-500">
        {ready.length} document{ready.length === 1 ? "" : "s"} ready
        {documents.length > ready.length ? `, ${documents.length - ready.length} still processing` : ""}.
      </p>
      {withSummary.length > 0 && (
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {withSummary.map((d) => (
            <div key={d.id} className="rounded-xl border border-stone-200 bg-white p-4">
              <p className="truncate text-sm font-semibold" title={d.title}>
                {d.title}
              </p>
              <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-stone-600">{d.current?.summary}</p>
              <div className="mt-3 flex flex-col items-start gap-1.5">
                {d.current?.suggestedQuestions.slice(0, 2).map((q) => (
                  <button key={q} onClick={() => onAsk(q)} className="text-left text-xs font-medium text-indigo-700 hover:underline">
                    {q} →
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
