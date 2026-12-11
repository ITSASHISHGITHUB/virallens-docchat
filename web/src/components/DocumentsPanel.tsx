"use client";

import { useRef, useState } from "react";
import { ApiError, api, formatBytes, type Doc } from "@/lib/api";
import { Button, FileIcon, Modal, Spinner } from "./ui";

const ACCEPT = ".pdf,.docx,.txt,.md";

type Conflict = { file: File; existing: { id: string; title: string; version: number } };

export function DocumentsPanel({
  documents,
  onChanged,
  onOpen,
}: {
  documents: Doc[];
  onChanged: () => void;
  onOpen: (doc: Doc) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState<string[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);

  async function uploadFiles(files: File[]) {
    setErrors([]);
    for (const file of files) {
      setUploading((u) => [...u, file.name]);
      try {
        await api.upload(file);
      } catch (err) {
        if (err instanceof ApiError && err.body?.code === "possible_new_version" && err.body.existing) {
          const existing = err.body.existing;
          setConflicts((c) => [...c, { file, existing }]);
        } else {
          setErrors((e) => [...e, `${file.name}: ${(err as Error).message}`]);
        }
      } finally {
        setUploading((u) => u.filter((n) => n !== file.name));
        onChanged();
      }
    }
  }

  async function resolveConflict(choice: "version" | "separate" | "cancel") {
    const [current, ...rest] = conflicts;
    setConflicts(rest);
    if (!current || choice === "cancel") return;
    try {
      if (choice === "version") await api.uploadVersion(current.existing.id, current.file);
      else await api.upload(current.file, "new");
    } catch (err) {
      setErrors((e) => [...e, `${current.file.name}: ${(err as Error).message}`]);
    }
    onChanged();
  }

  const conflict = conflicts[0];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        id="upload-dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          uploadFiles([...e.dataTransfer.files]);
        }}
        onClick={() => input.current?.click()}
        className={`mx-3 mb-3 cursor-pointer rounded-xl border-2 border-dashed px-3 py-4 text-center text-sm transition ${
          dragging ? "border-indigo-400 bg-indigo-50" : "border-stone-300 hover:border-indigo-300 hover:bg-stone-50"
        }`}
      >
        <p className="font-medium text-stone-700">Drop files or click to upload</p>
        <p className="mt-0.5 text-xs text-stone-500">PDF, Word (.docx), TXT, Markdown · up to 25 MB</p>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            uploadFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </div>

      {errors.map((e) => (
        <p key={e} className="mx-3 mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
          {e}
        </p>
      ))}

      <ul className="scrollbar-thin min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
        {uploading.map((name) => (
          <li key={name} className="flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-stone-500">
            <Spinner /> Uploading {name}…
          </li>
        ))}
        {documents.length === 0 && uploading.length === 0 && (
          <li className="px-3 py-6 text-center text-sm text-stone-500">No documents yet.</li>
        )}
        {documents.map((d) => (
          <li key={d.id}>
            <button
              onClick={() => onOpen(d)}
              className="group flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-stone-100"
            >
              <FileIcon className="mt-0.5 h-5 w-5 shrink-0 text-stone-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-stone-800" title={d.title}>
                  {d.title}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-xs text-stone-500">
                  <StatusBadge doc={d} />
                  {d.current && d.current.version > 1 && <span>v{d.current.version}</span>}
                  {d.current?.pageCount ? <span>· {d.current.pageCount} pages</span> : null}
                  {d.current && <span>· {formatBytes(d.current.sizeBytes)}</span>}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>

      <Modal open={!!conflict} onClose={() => resolveConflict("cancel")} title="Is this a new version?">
        {conflict && (
          <div className="space-y-4 text-sm text-stone-600">
            <p>
              You already have <strong className="text-stone-900">{conflict.existing.title}</strong>
              {conflict.existing.version ? ` (version ${conflict.existing.version})` : ""}.
            </p>
            <p>
              If this is an updated copy, upload it as a new version. The old version is removed straight away, so answers
              will only ever come from the new one.
            </p>
            <div className="flex flex-col gap-2">
              <Button onClick={() => resolveConflict("version")}>Replace with new version</Button>
              <Button variant="secondary" onClick={() => resolveConflict("separate")}>
                Keep both as separate documents
              </Button>
              <Button variant="ghost" onClick={() => resolveConflict("cancel")}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export function StatusBadge({ doc }: { doc: Doc }) {
  const s = doc.current?.status;
  if (s === "processing")
    return (
      <span className="inline-flex items-center gap-1 text-amber-700">
        <Spinner className="h-3 w-3" /> Processing
      </span>
    );
  if (s === "failed") return <span className="font-medium text-red-600">Failed</span>;
  if (s === "ready" && doc.current?.warnings?.length) return <span className="text-amber-700">Ready · see notes</span>;
  if (s === "ready") return <span className="text-emerald-700">Ready</span>;
  return null;
}
