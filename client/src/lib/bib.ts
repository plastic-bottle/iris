// A forgiving BibTeX reader: just enough to suggest citation keys with their author, year and title.

export interface BibEntry {
  key: string;
  type: string;
  author?: string;
  title?: string;
  year?: string;
  /** The .bib file it came from. */
  file: string;
}

const SKIP = new Set(["string", "comment", "preamble"]);

/** The value of `name = {...}` / `"..."` / bare word in an entry body, with TeX braces and commands removed. */
function field(body: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|[,\\s])${name}\\s*=\\s*`, "i").exec(body);
  if (!m) return undefined;
  let i = m.index + m[0].length;
  let raw = "";
  if (body[i] === "{" || body[i] === '"') {
    const quote = body[i] === '"';
    let depth = quote ? 0 : 1;
    for (i++; i < body.length; i++) {
      const c = body[i];
      if (c === "\\") {
        raw += c + (body[i + 1] ?? "");
        i++;
        continue;
      }
      if (c === "{") depth++;
      else if (c === "}") {
        if (depth === (quote ? 0 : 1)) break;
        depth--;
      } else if (c === '"' && quote && depth === 0) break;
      raw += c;
    }
  } else {
    raw = /^[^,}\s]*/.exec(body.slice(i))![0];
  }
  const clean = raw
    .replace(/\\(LaTeXe?|TeX|BibTeX|XeTeX|LuaTeX|AmS)(?![a-zA-Z])/g, "$1")
    .replace(/\\([&%$#_])/g, "$1")
    .replace(/\\[a-zA-Z]+\s*/g, "")
    .replace(/\\./g, "")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean || undefined;
}

export function parseBib(text: string, file: string): BibEntry[] {
  const out: BibEntry[] = [];
  const starts = [...text.matchAll(/@([a-zA-Z]+)\s*[{(]\s*([^,\s{}()]+)\s*,/g)];
  starts.forEach((m, i) => {
    const type = m[1].toLowerCase();
    if (SKIP.has(type)) return;
    const body = text.slice(m.index! + m[0].length, starts[i + 1]?.index ?? text.length);
    out.push({ key: m[2], type, author: field(body, "author") ?? field(body, "editor"), title: field(body, "title"), year: field(body, "year") ?? field(body, "date")?.slice(0, 4), file });
  });
  return out;
}

/** "Knuth 1984", "Lamport et al. 1994": the first author's surname and the year. */
export function citeLabel(e: BibEntry): string {
  const authors = e.author?.split(/\s+and\s+/i) ?? [];
  const first = authors[0]?.trim() ?? "";
  const surname = first.includes(",") ? first.split(",")[0].trim() : first.split(" ").pop() ?? "";
  return [surname + (authors.length > 1 ? " et al." : ""), e.year].filter(Boolean).join(" ");
}
