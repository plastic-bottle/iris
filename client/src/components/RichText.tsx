import katex from "katex";
import { useMemo } from "react";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Renders AI-written prose: `$math$` / `$$math$$` via KaTeX, `code` in monospace, paragraphs on blank lines. */
export function RichText({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => render(text), [text]);
  return <div className={`rich ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function render(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((para) => `<p>${renderInline(para)}</p>`)
    .join("");
}

function renderInline(text: string): string {
  const out: string[] = [];
  const re = /\$\$([^$]+)\$\$|\$([^$\n]+)\$|`([^`\n]+)`|\\\(([^)]*?)\\\)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    out.push(esc(text.slice(last, m.index)).replace(/\n/g, "<br/>"));
    if (m[3] !== undefined) out.push(`<code>${esc(m[3])}</code>`);
    else {
      const tex = m[1] ?? m[2] ?? m[4] ?? "";
      try {
        out.push(katex.renderToString(tex, { throwOnError: false, displayMode: m[1] !== undefined }));
      } catch {
        out.push(esc(m[0]));
      }
    }
    last = m.index! + m[0].length;
  }
  out.push(esc(text.slice(last)).replace(/\n/g, "<br/>"));
  return out.join("");
}
