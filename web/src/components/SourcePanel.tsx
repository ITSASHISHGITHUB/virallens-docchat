"use client";

import { api, pageLabel, type Citation } from "@/lib/api";
import { XIcon } from "./ui";

/** Shows exactly what text an answer was based on, and links to the original page. */
export function SourcePanel({
  citation,
  onClose,
}: {
  citation: (Citation & { highlights?: string[] }) | null;
  onClose: () => void;
}) {
  if (!citation) return null;
  const c = citation;
  const page = pageLabel(c);
  const isTable = c.quote.trim().startsWith("|");
  return (
    <aside className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-stone-200 bg-white shadow-xl lg:static lg:z-auto lg:shadow-none">
      <div className="flex items-start justify-between gap-3 border-b border-stone-200 px-5 py-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-indigo-600">Source {c.n}</p>
          <h2 className="mt-1 truncate font-semibold" title={c.documentTitle}>
            {c.documentTitle}
          </h2>
          <p className="mt-0.5 text-sm text-stone-500">
            {[page, c.heading ? `“${c.heading}”` : null, `version ${c.version}`].filter(Boolean).join(" · ")}
          </p>
        </div>
        <button onClick={onClose} className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700" aria-label="Close source">
          <XIcon />
        </button>
      </div>
      {!c.isCurrentVersion && (
        <p className="mx-5 mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          This answer came from version {c.version}, which has since been replaced. Ask again to get an answer from the
          current version.
        </p>
      )}
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <p className="mb-2 text-xs font-medium text-stone-500">Exact text the answer was based on</p>
        <div
          className={`whitespace-pre-wrap rounded-lg border border-stone-200 bg-stone-50 p-4 text-sm leading-relaxed text-stone-800 ${
            isTable ? "overflow-x-auto font-mono text-xs" : ""
          }`}
        >
          <Highlighted text={c.quote} terms={c.highlights ?? []} />
        </div>
        {c.highlights && c.highlights.length > 0 && (
          <p className="mt-2 text-xs text-stone-500">Figures and quotes from the answer are highlighted.</p>
        )}
      </div>
      {c.isCurrentVersion && (
        <div className="border-t border-stone-200 px-5 py-3">
          <a
            href={api.fileUrl(c.documentId, c.pageStart)}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-medium text-indigo-600 hover:underline"
          >
            Open original{page ? ` at ${page}` : ""} ↗
          </a>
        </div>
      )}
    </aside>
  );
}

function Highlighted({ text, terms }: { text: string; terms: string[] }) {
  const usable = terms.filter((t) => text.includes(t));
  if (!usable.length) return <>{text}</>;
  const escaped = usable.sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = text.split(new RegExp(`(${escaped.join("|")})`, "g"));
  return (
    <>
      {parts.map((p, i) =>
        usable.includes(p) ? (
          <mark key={i} className="rounded bg-yellow-200 px-0.5 text-stone-900">
            {p}
          </mark>
        ) : (
          p
        ),
      )}
    </>
  );
}
