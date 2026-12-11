"use client";

import { useEffect, useRef, useState } from "react";
import { api, formatBytes, type Doc } from "@/lib/api";
import { StatusBadge } from "./DocumentsPanel";
import { Button, Modal, Spinner } from "./ui";

export function DocumentDetails({
  doc,
  onClose,
  onChanged,
  onAsk,
}: {
  doc: Doc | null;
  onClose: () => void;
  onChanged: () => void;
  onAsk: (question: string, documentId: string) => void;
}) {
  const [full, setFull] = useState<Doc | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const versionInput = useRef<HTMLInputElement>(null);

  // The parent remounts this component per document (key=doc.id), so state starts fresh.
  useEffect(() => {
    if (doc) api.document(doc.id).then((r) => setFull(r.document)).catch(() => {});
  }, [doc]);

  if (!doc) return null;
  const d = full ?? doc;
  const v = d.current;

  async function remove() {
    setBusy(true);
    try {
      await api.deleteDocument(d.id);
      onChanged();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function newVersion(file: File) {
    setBusy(true);
    setError(null);
    try {
      await api.uploadVersion(d.id, file);
      onChanged();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={d.title} wide>
      <div className="space-y-5 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-stone-500">
          <StatusBadge doc={d} />
          {v && <span>Version {v.version}</span>}
          {v?.pageCount ? <span>{v.pageCount} pages</span> : null}
          {v && <span>{formatBytes(v.sizeBytes)}</span>}
          {v && <span>Uploaded {new Date(v.uploadedAt).toLocaleString()}</span>}
        </div>

        {v?.status === "failed" && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-700">{v.error}</p>}
        {v?.warnings?.map((w) => (
          <p key={w} className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">
            {w}
          </p>
        ))}

        {v?.status === "processing" && (
          <p className="flex items-center gap-2 text-stone-600">
            <Spinner /> Reading and indexing this document. Large PDFs can take a minute.
          </p>
        )}

        {v?.summary && (
          <section>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">What&apos;s in it</h3>
            <p className="leading-relaxed text-stone-700">{v.summary}</p>
            <p className="mt-1 text-xs text-stone-400">AI-generated overview of the opening sections. Check the source for anything important.</p>
          </section>
        )}

        {v?.suggestedQuestions?.length ? (
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">Questions it can answer</h3>
            <div className="flex flex-wrap gap-2">
              {v.suggestedQuestions.map((q) => (
                <button
                  key={q}
                  onClick={() => {
                    onAsk(q, d.id);
                    onClose();
                  }}
                  className="rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-left text-indigo-800 hover:bg-indigo-100"
                >
                  {q}
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {full?.versions && full.versions.length > 1 && (
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">Version history</h3>
            <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
              {full.versions.map((ver) => (
                <li key={ver.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="truncate">
                    v{ver.version} · {ver.filename}
                  </span>
                  <span className="shrink-0 text-xs text-stone-500">
                    {ver.status === "superseded" ? "Replaced, contents deleted" : ver.status} ·{" "}
                    {new Date(ver.uploadedAt).toLocaleDateString()}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-700">{error}</p>}

        {confirmDelete ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4">
            <p className="font-medium text-red-800">Delete “{d.title}” permanently?</p>
            <p className="mt-1 text-red-700">
              This deletes the file, every version, all text extracted from it, and any chat answers that quoted it. It
              can&apos;t be undone.
            </p>
            <div className="mt-3 flex gap-2">
              <Button variant="danger" onClick={remove} disabled={busy}>
                {busy ? <Spinner /> : null} Delete permanently
              </Button>
              <Button variant="secondary" onClick={() => setConfirmDelete(false)} disabled={busy}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-4">
            {v?.status === "ready" && (
              <a href={api.fileUrl(d.id)} target="_blank" rel="noreferrer">
                <Button variant="secondary">Open original</Button>
              </a>
            )}
            <Button variant="secondary" onClick={() => versionInput.current?.click()} disabled={busy}>
              {busy ? <Spinner /> : null} Upload new version
            </Button>
            <input
              ref={versionInput}
              type="file"
              accept=".pdf,.docx,.txt,.md"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) newVersion(f);
                e.target.value = "";
              }}
            />
            <Button variant="ghost" className="ml-auto text-red-600 hover:bg-red-50" onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
