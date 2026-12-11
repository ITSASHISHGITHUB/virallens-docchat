export type User = { id: string; email: string };

export type DocVersion = {
  id: string;
  version: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  status: "processing" | "ready" | "failed" | "superseded";
  error: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  warnings: string[];
  summary: string | null;
  suggestedQuestions: string[];
  uploadedAt: string;
};

export type Doc = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  current: DocVersion | null;
  versions?: { id: string; version: number; filename: string; sizeBytes: number; status: string; uploadedAt: string }[];
};

export type Citation = {
  n: number;
  documentId: string;
  documentTitle: string;
  version: number;
  isCurrentVersion: boolean;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  quote: string;
};

export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "user" | "answered" | "not_found" | "redacted" | "error";
  createdAt: string;
  citations: Citation[];
};

export type Conversation = { id: string; title: string; updatedAt: string };

export type ErrorBody = {
  error?: string;
  code?: string;
  existing?: { id: string; title: string; version: number };
};

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: ErrorBody | null,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: isForm ? init.headers : { "Content-Type": "application/json", ...init.headers },
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* empty or non-JSON body */
  }
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/auth/")) {
      window.location.href = "/login";
    }
    const err = body as ErrorBody | null;
    throw new ApiError(err?.error ?? `Request failed (${res.status})`, res.status, err);
  }
  return body as T;
}

const json = (data: unknown) => JSON.stringify(data);

export const api = {
  me: () => call<{ user: User }>("/auth/me"),
  signup: (email: string, password: string) =>
    call<{ user: User }>("/auth/signup", { method: "POST", body: json({ email, password }) }),
  login: (email: string, password: string) =>
    call<{ user: User }>("/auth/login", { method: "POST", body: json({ email, password }) }),
  logout: () => call("/auth/logout", { method: "POST" }),
  deleteAccount: () => call("/auth/account", { method: "DELETE" }),

  documents: () => call<{ documents: Doc[] }>("/documents"),
  document: (id: string) => call<{ document: Doc }>(`/documents/${id}`),
  upload: (file: File, mode?: "new") => {
    const fd = new FormData();
    if (mode) fd.append("mode", mode);
    fd.append("file", file);
    return call<{ documentId: string; version: number }>("/documents", { method: "POST", body: fd });
  },
  uploadVersion: (id: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return call<{ documentId: string; version: number }>(`/documents/${id}/versions`, { method: "POST", body: fd });
  },
  deleteDocument: (id: string) => call(`/documents/${id}`, { method: "DELETE" }),
  fileUrl: (id: string, page?: number | null) => `/api/documents/${id}/file${page ? `#page=${page}` : ""}`,

  conversations: () => call<{ conversations: Conversation[] }>("/conversations"),
  conversation: (id: string) => call<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`),
  deleteConversation: (id: string) => call(`/conversations/${id}`, { method: "DELETE" }),
  ask: (question: string, conversationId?: string, documentIds?: string[]) =>
    call<{ conversationId: string; messages: Message[] }>("/chat", {
      method: "POST",
      body: json({ question, conversationId, documentIds: documentIds?.length ? documentIds : undefined }),
    }),
};

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function pageLabel(c: Pick<Citation, "pageStart" | "pageEnd">) {
  if (!c.pageStart) return null;
  return c.pageEnd && c.pageEnd !== c.pageStart ? `pp. ${c.pageStart}–${c.pageEnd}` : `p. ${c.pageStart}`;
}
