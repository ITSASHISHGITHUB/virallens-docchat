"use client";

import { Fragment } from "react";
import type { Citation } from "@/lib/api";

/**
 * Minimal, safe renderer for model output: paragraphs, bullet/numbered lists,
 * **bold**, and [n] citation markers turned into buttons. No HTML from the
 * model is ever injected into the page.
 */
export function AnswerText({
  text,
  citations,
  onCite,
}: {
  text: string;
  citations: Citation[];
  onCite: (c: Citation) => void;
}) {
  const byN = new Map(citations.map((c) => [c.n, c]));
  const blocks: { type: "p" | "ul" | "ol"; lines: string[] }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) {
      blocks.push({ type: "p", lines: [] });
      continue;
    }
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    const numbered = line.match(/^\d+[.)]\s+(.*)$/);
    const type = bullet ? "ul" : numbered ? "ol" : "p";
    const content = bullet?.[1] ?? numbered?.[1] ?? line;
    const last = blocks[blocks.length - 1];
    if (last && last.type === type && (type !== "p" || last.lines.length)) last.lines.push(content);
    else blocks.push({ type, lines: [content] });
  }

  const inline = (s: string, key: string) => {
    const parts = s.split(/(\[\d+\]|\*\*[^*]+\*\*)/g);
    return parts.map((p, i) => {
      const cite = p.match(/^\[(\d+)\]$/);
      if (cite) {
        const c = byN.get(Number(cite[1]));
        if (!c) return null;
        return (
          <button
            key={`${key}-${i}`}
            onClick={() => onCite(c)}
            title={`${c.documentTitle}${c.pageStart ? `, page ${c.pageStart}` : ""}`}
            className="mx-0.5 inline-flex h-[1.15rem] min-w-[1.15rem] -translate-y-px items-center justify-center rounded bg-indigo-100 px-1 align-middle text-[0.7rem] font-semibold text-indigo-700 hover:bg-indigo-200"
          >
            {c.n}
          </button>
        );
      }
      const bold = p.match(/^\*\*([^*]+)\*\*$/);
      if (bold) return <strong key={`${key}-${i}`}>{bold[1]}</strong>;
      return <Fragment key={`${key}-${i}`}>{p}</Fragment>;
    });
  };

  return (
    <div className="space-y-2 leading-relaxed">
      {blocks
        .filter((b) => b.lines.length)
        .map((b, i) => {
          if (b.type === "p") return <p key={i}>{inline(b.lines.join(" "), `p${i}`)}</p>;
          const List = b.type;
          return (
            <List key={i} className={`space-y-1 pl-5 ${b.type === "ul" ? "list-disc" : "list-decimal"}`}>
              {b.lines.map((l, j) => (
                <li key={j}>{inline(l, `l${i}-${j}`)}</li>
              ))}
            </List>
          );
        })}
    </div>
  );
}
