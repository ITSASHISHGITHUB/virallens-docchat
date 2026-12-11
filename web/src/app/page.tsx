"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, type Citation, type Conversation, type Doc, type Message, type User } from "@/lib/api";
import { ChatView } from "@/components/ChatView";
import { DocumentDetails } from "@/components/DocumentDetails";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { Logo } from "@/components/Logo";
import { SourcePanel } from "@/components/SourcePanel";
import { Button, Modal, Spinner } from "@/components/ui";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<Doc[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [scope, setScope] = useState<string[]>([]);
  const [citation, setCitation] = useState<(Citation & { highlights: string[] }) | null>(null);
  const [openDoc, setOpenDoc] = useState<Doc | null>(null);
  const [tab, setTab] = useState<"documents" | "chats">("documents");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);

  const loadDocuments = useCallback(async () => {
    const r = await api.documents();
    setDocuments(r.documents);
    // Drop deleted documents from the chat scope.
    setScope((s) => s.filter((id) => r.documents.some((d) => d.id === id)));
  }, []);
  const loadConversations = useCallback(async () => setConversations((await api.conversations()).conversations), []);

  useEffect(() => {
    api
      .me()
      .then((r) => {
        setUser(r.user);
        loadDocuments();
        loadConversations();
      })
      .catch(() => router.replace("/login"));
  }, [router, loadDocuments, loadConversations]);

  // Poll while anything is processing so status flips to "Ready" on its own.
  const processing = documents.some((d) => d.current?.status === "processing");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(loadDocuments, 2000);
    return () => clearInterval(t);
  }, [processing, loadDocuments]);

  async function openConversation(id: string) {
    setCitation(null);
    setChatError(null);
    setSidebarOpen(false);
    const r = await api.conversation(id);
    setConversationId(id);
    setMessages(r.messages);
  }

  function newChat() {
    setConversationId(undefined);
    setMessages([]);
    setCitation(null);
    setChatError(null);
    setSidebarOpen(false);
  }

  async function ask(question: string, onlyDocumentId?: string) {
    const docScope = onlyDocumentId ? [onlyDocumentId] : scope;
    if (onlyDocumentId) setScope(docScope);
    setPending(question);
    setChatError(null);
    try {
      const r = await api.ask(question, conversationId, docScope);
      setConversationId(r.conversationId);
      setMessages((m) => [...m, ...r.messages]);
      loadConversations();
    } catch (e) {
      setChatError((e as Error).message);
    } finally {
      setPending(null);
    }
  }

  async function onDocumentsChanged() {
    // The open source may belong to a document that was just deleted or replaced.
    setCitation(null);
    await loadDocuments();
    // A deletion may have redacted answers in the open conversation.
    if (conversationId) api.conversation(conversationId).then((r) => setMessages(r.messages)).catch(newChat);
  }

  if (!user)
    return (
      <div className="flex h-full items-center justify-center text-stone-400">
        <Spinner className="h-6 w-6" />
      </div>
    );

  const sidebar = (
    <aside
      className={`fixed inset-y-0 left-0 z-30 flex w-80 flex-col border-r border-stone-200 bg-white transition-transform md:static md:translate-x-0 ${
        sidebarOpen ? "translate-x-0" : "-translate-x-full"
      }`}
    >
      <div className="flex items-center gap-2 px-4 py-4">
        <Logo />
        <span className="font-semibold tracking-tight">DocChat</span>
        <button onClick={newChat} className="ml-auto rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium hover:bg-stone-50">
          + New chat
        </button>
      </div>
      <div className="mx-3 mb-3 grid grid-cols-2 rounded-lg bg-stone-100 p-1 text-sm">
        {(["documents", "chats"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-md py-1.5 font-medium capitalize ${tab === t ? "bg-white shadow-sm" : "text-stone-500"}`}
          >
            {t === "documents" ? `Documents (${documents.length})` : "Chats"}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {tab === "documents" ? (
          <DocumentsPanel documents={documents} onChanged={onDocumentsChanged} onOpen={setOpenDoc} />
        ) : (
          <ul className="scrollbar-thin min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
            {conversations.length === 0 && <li className="px-3 py-6 text-center text-sm text-stone-500">No chats yet.</li>}
            {conversations.map((c) => (
              <li key={c.id} className="group flex items-center">
                <button
                  onClick={() => openConversation(c.id)}
                  className={`min-w-0 flex-1 truncate rounded-lg px-3 py-2 text-left text-sm hover:bg-stone-100 ${
                    c.id === conversationId ? "bg-stone-100 font-medium" : ""
                  }`}
                >
                  {c.title}
                </button>
                <button
                  onClick={async () => {
                    await api.deleteConversation(c.id);
                    if (c.id === conversationId) newChat();
                    loadConversations();
                  }}
                  className="hidden rounded p-1.5 text-xs text-stone-400 hover:text-red-600 group-hover:block"
                  aria-label="Delete chat"
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <button
        onClick={() => setAccountOpen(true)}
        className="flex items-center gap-2 border-t border-stone-200 px-4 py-3 text-left text-sm hover:bg-stone-50"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-stone-200 text-xs font-semibold uppercase">
          {user.email[0]}
        </span>
        <span className="truncate text-stone-700">{user.email}</span>
      </button>
    </aside>
  );

  return (
    <div className="flex h-full">
      {sidebarOpen && <div className="fixed inset-0 z-20 bg-stone-900/30 md:hidden" onClick={() => setSidebarOpen(false)} />}
      {sidebar}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-stone-200 bg-white px-4 py-3 md:hidden">
          <button onClick={() => setSidebarOpen(true)} className="rounded-lg border border-stone-200 px-2.5 py-1 text-sm">
            ☰
          </button>
          <Logo className="h-6 w-6" />
          <span className="font-semibold">DocChat</span>
        </header>
        <ChatView
          messages={messages}
          documents={documents}
          pendingQuestion={pending}
          error={chatError}
          scope={scope}
          onScopeChange={setScope}
          onAsk={(q) => ask(q)}
          onCite={(c, m) => setCitation({ ...c, highlights: highlightsFor(m.content, c.n) })}
          onUploadClick={() => {
            setTab("documents");
            setSidebarOpen(true);
            // Wait for the Documents tab to render, then open the file picker.
            setTimeout(() => document.getElementById("upload-dropzone")?.click(), 0);
          }}
        />
      </main>
      <SourcePanel citation={citation} onClose={() => setCitation(null)} />

      <DocumentDetails key={openDoc?.id ?? "none"} doc={openDoc} onClose={() => setOpenDoc(null)} onChanged={onDocumentsChanged} onAsk={(q, id) => ask(q, id)} />

      <AccountModal open={accountOpen} onClose={() => setAccountOpen(false)} email={user.email} />
    </div>
  );
}

function AccountModal({ open, onClose, email }: { open: boolean; onClose: () => void; email: string }) {
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={onClose} title="Account">
      <div className="space-y-5 text-sm">
        <p className="text-stone-600">
          Signed in as <strong className="text-stone-900">{email}</strong>
        </p>
        <Button
          variant="secondary"
          className="w-full"
          onClick={async () => {
            await api.logout();
            window.location.href = "/login";
          }}
        >
          Sign out
        </Button>
        <div className="rounded-xl border border-red-200 p-4">
          <p className="font-medium text-red-800">Delete account</p>
          <p className="mt-1 text-stone-600">
            Permanently deletes your account, every document, all extracted text and all chats. Type <strong>delete</strong> to
            confirm.
          </p>
          <input
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className="mt-3 w-full rounded-lg border border-stone-300 px-3 py-2 outline-none focus:border-red-400"
            placeholder="delete"
          />
          <Button
            variant="danger"
            className="mt-3 w-full"
            disabled={confirm !== "delete" || busy}
            onClick={async () => {
              setBusy(true);
              await api.deleteAccount();
              window.location.href = "/signup";
            }}
          >
            Delete everything
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Terms to highlight in a source: numbers and quoted phrases from the answer
 * sentences that cite it. Lets a reader check "77.7" against the table at a glance.
 */
function highlightsFor(answer: string, n: number): string[] {
  const sentences = answer.split(/(?<=[.!?\n])\s+(?!\[)/).filter((s) => s.includes(`[${n}]`));
  const terms = new Set<string>();
  for (const s of sentences) {
    const clean = s.replace(/\[\d+\]/g, "");
    for (const m of clean.match(/\d[\d,]*(?:\.\d+)?%?/g) ?? []) if (m.replace(/\D/g, "").length >= 2 || m.includes(".")) terms.add(m.replace(/[.,]$/, ""));
    for (const m of clean.match(/["“]([^"”]{3,80})["”]/g) ?? []) terms.add(m.slice(1, -1));
  }
  return [...terms];
}
