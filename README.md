# Iris

A LaTeX editor with a live PDF preview, like Overleaf, plus a **Formalize in Lean** button.
It sends your document to Claude, which translates the mathematics into Lean 4 with Mathlib and checks every
statement and proof step with the real Lean compiler. Steps that are wrong, or that leap too far for the AI to
fill in, are highlighted in the source and in the PDF, with an explanation. The AI keeps going after a failure,
so one bad step doesn't hide problems further down. For drafts, **Review** gets quicker feedback: the AI reads
the mathematics as a referee would and comments on it the same way, without Lean.

## Requirements

- **Node.js 20+**
- **A built Lean project that depends on Mathlib**, with [Lean installed](https://lean-lang.org/install/)
  (elan). If you already have one (it needs `lean-toolchain` and `.lake/packages/mathlib`), enter its path in
  Settings; it stays where it is and you keep using it for your own Lean work. The app only reads it. Without
  a path, the app uses `lean-workspace` in this folder (git-ignored); to make one there (the second step
  downloads Mathlib already built, a few GB):
  ```sh
  lake +leanprover-community/mathlib4:lean-toolchain new lean-workspace math
  cd lean-workspace && lake exe cache get
  ```
- **An [Anthropic API key](https://platform.claude.com/settings/keys)**, entered in Settings when you first use the
  AI, or in the `ANTHROPIC_API_KEY` environment variable. Runs are billed per token to your API credits; each
  shows its estimated cost.

LaTeX is handled by [Tectonic](https://tectonic-typesetting.github.io), a single self-contained binary that
`npm run setup` downloads into `tools/`. No TeX distribution is needed; packages are fetched on first use.

## Running it

```sh
npm install
npm run setup     # downloads Tectonic (once)
npm start         # builds the UI, starts the server on http://localhost:3210 and opens it
```

`npm run dev` runs the server with auto-reload and the UI with hot reload on http://localhost:5173.
`npm test` runs the unit tests; `npm run typecheck` type-checks everything.

## Using it

- **Write** LaTeX on the left. The PDF on the right recompiles when you pause typing (or press Ctrl+S).
  Double-click the PDF to jump to that line of the source; **Find in PDF →** goes the other way.
- **Fix LaTeX errors**: in the **Log** tab, click an error or warning to go to it, then **Ask AI how to
  fix…**, say what you were trying to do if you like, and press **Ask** (Ctrl+Enter). The AI reads the
  document and the log around the problem, and answers with the cause and the corrected LaTeX (**Copy**
  copies it; **Show the lines to change** takes you there). The answer stays until the problem is gone from
  the log. It uses the model and effort chosen in Settings.
- **LaTeX from a screenshot**: click where the LaTeX should go, then **Tools ▾ → LaTeX from screenshot…**.
  Paste a screenshot (Ctrl+V), drop an image, or choose a file: a formula, part of a paper or a book, slides,
  handwritten notes. Add instructions if you like ("only the theorems", "use align* for displays"); they're
  kept for next time, even after a restart, until you change them. Then press **Convert to LaTeX**. The AI reads your preamble too, so it uses your macros and theorem environments.
  Edit the result if you want, then **Insert** it at the cursor (adding any `\usepackage` it needs to the
  preamble, unless you untick that) or **Copy** it. Large images are scaled down to what the model reads.
  You can close the window while it works; open it again from **Tools** for the result.
- **Files**: each project is a folder. The panel left of the editor adds files (**+**), uploads them (the
  upload button, or drop files onto the panel), and renames, moves (`chapters/intro.tex`) or deletes them.
  The copy button next to a file copies its path as you'd write it in LaTeX (`figures/plot.png`);
  right-click a file or folder to copy its full path on disk instead.
  Text files open in the editor; images and PDFs show a preview. Add a `references.bib` and use
  `\bibliography{references}` (BibTeX runs automatically); `\includegraphics` figures the same way.
- **Split documents**: `\input`, `\include` and `\subfile` of project `.tex` files work everywhere. The AI
  formalizes the whole document, and issues, Lean links, LaTeX errors and warnings, and the PDF ↔ source links
  all point into the file the text is in.
- **Autocomplete** works like Overleaf's: type `\` for commands (Tab accepts, then moves between the
  arguments), `\begin{` for environments (the matching `\end` is added), `\ref{` for your labels, and
  `\cite{` for entries in your `.bib` files. `\input{`, `\includegraphics{` and `\bibliography{` suggest
  project files. Your own `\newcommand`s and `\newtheorem`s are included. Brackets close themselves:
  `\[`, `\(` and `\{` get a closing `\]`, `\)` and `\}`, `\left(` (or `[`, `|`, `\{`, and `\bigl(` …) gets its
  `\right)`, and in math a `|` that opens an absolute value gets its closing `|`. A `$` in text gets its
  closing `$` (typing `$` again at the closer steps over it, and `$$` gives `$$…$$`). A bracket or `$`
  typed just before text is left open, so you can put its closer after that text.
- **Formalize in Lean** when a piece of work is finished. The AI never runs on its own. Progress streams into the
  panel at the bottom; a run on a few pages typically takes a few minutes.
- **Formalize part of a long document** with the **▾** next to the button: choose a section (from your
  `\chapter`/`\section`/`\subsection` headings) or the text selected in the editor. The AI still reads the whole
  document, but only formalizes that part. Results it uses from elsewhere are stated in Lean as assumptions
  (`axiom`s, shown dashed and marked "assumed"), and work on other parts from earlier runs is kept, so you can go
  through a paper section by section. A later run on the part an assumption comes from proves it.
- **Review** a draft for quick feedback: the AI reads the document (or, with the **▾** next to it, a section
  or the selected text) as a referee would and comments on errors, gaps, unclear points and unmatched brackets
  or bars in formulas, without Lean. It's
  much quicker than a formalization, but nothing is checked, so weigh each comment yourself. The bottom panel's
  **Formalization** and **Review** tabs switch between the two sets of results (and their highlights); a review
  never replaces Lean work. Reviewing a part keeps the last review's comments on other parts. To work out
  the fixes yourself, untick **Suggest fixes in review comments** in Settings: reviews then say what is wrong
  and why, but not how to fix it, and suggestions already in comments are hidden until you tick it again.
- **Conventions**: when a statement holds under one convention but not another and your document doesn't
  say which (does $\mathbb{N}$ contain 0? which base is $\log$?), the AI raises it once, as a note marked
  **Convention?** with the possible answers as buttons. Click one, or **Other…** to write your own, and it
  joins the project's conventions: every later review and formalization follows them and doesn't raise
  them again. Edit the list with **Conventions…** in the project menu, or **Edit** under the results.
- **See what's been reviewed**: the Review **▾** menu marks each section **Up to date** (reviewed, and
  unchanged since), **Out of date** (some of it is new or edited since, or wasn't covered) or **Not
  reviewed**. The Review panel counts them under **Sections**; **Show list** lists them, with a **Review**
  button for each section that isn't up to date. Blank lines and comments don't count.
- **Review again**: **Ctrl+Shift+Enter** (⌘⇧Enter on a Mac) reviews again whatever the last review read, from
  anywhere in the app: the same section, found again after your edits (even if you renamed its heading),
  the same selected text, or the whole document. After a review of a part, the Review **▾** menu also lists
  it under **Last reviewed**, and the panel has a **Review again** button.
- **Issues** appear in the bottom panel, as tinted lines in the editor (hover for the explanation), and as
  highlights in the PDF (click for details and, after a formalization, the relevant Lean code):
  - **Error**: the statement or a step is false, ideally with a counterexample.
  - **Gap**: the step may be true, but the text doesn't justify it and the AI couldn't fill it in.
  - **Note**: no error, but the text skips a real argument there, leaves something unclear, or the AI had to
    pick an interpretation.

  Once you've read them, untick **Highlights** in the bottom panel's header to hide them from the editor and
  the PDF; the next run's results are highlighted again. While they're hidden, clicking an issue in the list shows just that one. To dismiss a single issue,
  open it in the list (or click it in the PDF) and press **Ignore**: it loses its highlights and moves to a
  collapsed **Ignored** list, where **Restore** brings it back and **Delete** removes it for good (**Delete
  all ignored** clears the list, after asking). A run on another part of the document keeps
  it ignored; a new run on its own part reports afresh.
- **Lean links**: with the toggle on, formalized parts of the PDF are underlined (green = verified by Lean,
  blue = depends on an unproven step). Click one to see its Lean code. The **Lean** tab shows the whole file,
  and moving the cursor through it shows which LaTeX lines each part formalizes.
- Keep editing after a run: highlights follow your edits. The next run starts from the previous Lean file, with
  its anchors renumbered to your edited document and checked by Lean before the AI starts, and the AI only
  changes what your edits affect. After a small edit, a re-run is much faster and uses far less of your budget.

## How the formalization works

The server runs an agent loop with Claude (default `claude-opus-5-5`) on the Claude API
(`server/ai/apiDriver.ts`). Claude edits a working Lean file through tools that type-check every change against
Mathlib (`server/ai/session.ts`), so it can't simply claim success:

| Tool | Purpose |
|---|---|
| `write_lean_file`, `edit_lean_file` | Replace or patch the file, then run Lean and return its errors, warnings and messages |
| `view_lean_file` | Show the current file with line numbers |
| `search_mathlib` | Look up Mathlib lemma names (an in-memory index of the Mathlib sources) |
| `submit_formalization` | Finish with a summary and issues; rejected if the file has Lean errors or untagged `sorry`s |

Every declaration and proof step in the Lean file carries an anchor comment such as `-- @tex 21-23`, giving the
LaTeX lines it formalizes. Each step that can't be justified becomes a `sorry` tagged `-- @issue I2`, matching an
issue in the submission. After submission the server compiles the file once more and works out, for each
anchored segment, whether it is verified, depends on a `sorry`, or fails. Any Lean error or untagged `sorry` the
model didn't explain becomes an issue automatically. SyncTeX then maps the LaTeX lines to positions in the PDF.

A quick review (`server/ai/review.ts`) runs through the same driver with a referee's prompt and a single tool,
`submit_review`, which rejects comments outside the part being reviewed. Before it starts, a checker
(`shared/delimiters.ts`) lists the formulas whose brackets or bars don't pair up; the AI reports the ones that are
slips and ignores intentional ones such as a set-builder `|`. When the review reports errors or gaps, a fresh
conversation checks it against the document once and corrects it; a review with only notes is shown as it is.
Its results are stored apart from the formalization's, in the project's `formalization/review.json`.

A document split across files is handled as one: the server expands `main.tex`'s `\input`/`\include` files in
place, between `% ===== begin <file> =====` and `% ===== end <file> =====` lines (`shared/flatten.ts`), and keeps a
map from each line of this combined document back to a file and line. The AI, the compile results and SyncTeX
all use combined line numbers; the editor maps them back to files.

Lean runs as a persistent language server (`lake serve`), so Mathlib is imported once and a re-check takes a
second or two, even for a long file. The first check after starting the app waits for that import, which takes
about a minute; the app starts it in the background when you open a project. Each project's Lean file holds
its own copy of Mathlib (~3 GB of memory), so opening a project closes the others' unless they're being
formalized, and projects check side by side rather than waiting for each other.

## Settings

| Setting | Default | Notes |
|---|---|---|
| Anthropic API key | — | Kept in `data/settings.json`, and only sent to the Anthropic API |
| Model | Claude Opus 5.5 | Opus 5.6 is newer, at the same price; Claude Fable 5.1 is more capable and pricier; Sonnet 5.5 is cheaper and faster; or enter a model id |
| Effort | High | How hard the model thinks; higher is slower and more expensive |
| Lean checks per run | 30 | Upper bound on Lean runs, which bounds the time and cost of a run |
| Start from previous formalization | On | Reuse the last Lean file when re-running (runs on part of the document always do) |
| Keep the document cached between runs | Off | See below |
| Lean project with Mathlib | `lean-workspace` | Or the path of a project you already have; see Requirements. **Test Lean** checks it |
| Tectonic executable | `tools/tectonic` | Downloaded by `npm run setup` |
| Recompile automatically | On | Off: compile with **Compile** or Ctrl+S |

Model and effort apply to reviews too. Each run shows its token usage and estimated cost in the panel header.
API requests use prompt caching and server-side refusal fallbacks (`fallbacks: "default"`).

Within a run, the AI rereads the document from the prompt cache on every step. **Keep the document cached
between runs** extends that across runs: the document moves from the AI's first message into the system prompt,
where it is cached for an hour, so a later run on the unchanged document (such as the next section) rereads it
from the cache, which is quicker and cheaper. It only helps between runs of the same kind (two formalizations, or
two reviews) with the same model and effort, and any edit to the document, including its `\input` files, starts a
fresh cache. The hour-long cache costs more to write than the default five minutes, so a run that
isn't followed by another costs a little more: about $0.09 for a 20-page paper on Opus 5.5. The panel header's tooltip shows how many input
tokens came from the cache.

## Project layout

```
server/            Express API, LaTeX compilation, Lean checking, the AI agent
  ai/              prompts, the agent loop (formalization and quick review), pricing
  latex/           Tectonic runner, SyncTeX parser
  lean/            LSP client for `lake serve`, Lean file analysis, Mathlib search index
client/src/        React UI: CodeMirror editor, pdf.js viewer, Lean view, issue panel
shared/            Types, the combined-document map for \input files, and SyncTeX queries, used by both sides
data/              Your projects (one folder each: main.tex and your other files) and settings
                   (git-ignored; the API key is stored in data/settings.json)
```

## Privacy

The server answers only this computer, and only pages it serves itself: requests addressed to another name, or
sent by another site's page, are refused (`server/localOnly.ts`). When you run the AI, your document (and any
screenshot you give it) goes to the Anthropic API. Otherwise your documents stay on this computer.

## Limitations

- `\input` paths are resolved from the project folder, as TeX does. Commands that load files through a
  macro (`\import`, `\input{\chapterdir/x}`) are compiled but not followed for the formalization or the links.
- Bibliographies use BibTeX. biblatex with its default `biber` backend needs a separate `biber`
  installation; use `\usepackage[backend=bibtex]{biblatex}` instead.
- How much the AI can formalize depends on Mathlib's coverage of your area; anything it can't formalize is
  reported as a gap or a note, not silently skipped.
- A formalization is only as faithful as its statements. The AI is told to keep them faithful, and the
  issues list flags interpretations it chose, but read the Lean statements of your main results.

## License

[MIT](LICENSE).
