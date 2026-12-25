// LaTeX commands, environments, packages and classes offered by the editor's autocompletion.

export interface CommandSpec {
  /** Without the backslash, e.g. `frac` or `section*`. */
  name: string;
  /** Arguments in order: `req` = {required}, `opt` = [optional], with display names. */
  args: Array<{ kind: "req" | "opt"; name: string }>;
  /** Shown next to the completion, e.g. the package that provides it. */
  detail?: string;
  /** Common enough to rank above other matches. */
  common?: boolean;
}

export interface EnvSpec {
  name: string;
  /** Snippet text placed right after `\begin{name}`, e.g. a column spec `{${}}`. */
  args?: string;
  /** Snippet for the body lines; a leading tab indents one level. Defaults to one empty line. */
  body?: string;
  detail?: string;
}

// Each entry is a command followed by its arguments: {name} required, [name] optional.
// A leading `!` marks a common command. Grouped by the package that provides them.
const GROUPS: Array<[detail: string, entries: string]> = [
  [
    "",
    `documentclass{class} documentclass[options]{class} !usepackage{package} usepackage[options]{package}
    !begin{environment} !end{environment}
    title{title} author{name} date{date} thanks{text} maketitle tableofcontents listoffigures listoftables
    part{title} chapter{title} chapter*{title} !section{title} section*{title} !subsection{title} subsection*{title}
    subsubsection{title} subsubsection*{title} paragraph{title} subparagraph{title} appendix
    !label{key} !ref{key} pageref{key} !cite{key} cite[note]{key} nocite{key}
    footnote{text} footnotemark footnotetext{text} bibliography{file} bibliographystyle{style} bibitem{key}
    caption{text} centering input{file} include{file} !item item[label]
    !textbf{text} !textit{text} textsl{text} textsc{text} texttt{text} textrm{text} textsf{text} textup{text} textmd{text}
    textnormal{text} !emph{text} underline{text} textsuperscript{text} textsubscript{text}
    mbox{text} fbox{text} makebox[width]{text} parbox{width}{text} raisebox{lift}{text}
    tiny scriptsize footnotesize small normalsize large Large LARGE huge Huge
    bfseries itshape slshape scshape ttfamily rmfamily sffamily mdseries upshape normalfont
    newline linebreak newpage clearpage cleardoublepage pagebreak nopagebreak noindent indent par
    vspace{length} vspace*{length} hspace{length} hspace*{length} vfill hfill smallskip medskip bigskip
    quad qquad enspace linewidth textwidth textheight columnwidth
    setlength{length}{value} addtolength{length}{value} setcounter{counter}{value} addtocounter{counter}{value}
    stepcounter{counter} newcounter{name} refstepcounter{counter}
    newcommand{name}{definition} newcommand{name}[args]{definition} renewcommand{name}{definition}
    providecommand{name}{definition} newenvironment{name}{begin}{end} renewenvironment{name}{begin}{end}
    pagestyle{style} thispagestyle{style} pagenumbering{style}
    today LaTeX TeX ldots dots textbackslash textasciitilde textdegree copyright dag ddag
    hline cline{columns} multicolumn{columns}{align}{text} tabularnewline verb protect
    !frac{numerator}{denominator} !sqrt{x} sqrt[n]{x} !sum prod coprod !int iint iiint oint !lim limsup liminf
    sup inf max min log ln lg exp sin cos tan sec csc cot arcsin arccos arctan sinh cosh tanh coth
    det dim ker deg gcd hom arg Pr bmod pmod{m}
    !left !right middle big Big bigg Bigg bigl bigr Bigl Bigr biggl biggr
    langle rangle lfloor rfloor lceil rceil lbrace rbrace vert Vert backslash
    !alpha !beta !gamma !delta !epsilon !varepsilon zeta eta !theta vartheta iota kappa !lambda !mu nu xi !pi varpi
    rho varrho !sigma varsigma tau upsilon !phi !varphi chi psi !omega
    Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega
    mathrm{text} mathbf{text} mathit{text} mathsf{text} mathtt{text} !mathcal{letter} mathnormal{text}
    hat{x} widehat{x} tilde{x} widetilde{x} bar{x} !overline{x} vec{x} dot{x} ddot{x} acute{x} grave{x} check{x} breve{x}
    overbrace{expr} underbrace{expr} stackrel{above}{relation}
    !leq !geq !neq le ge ll gg !approx !equiv !sim simeq !cong propto doteq asymp prec succ preceq succeq
    !subset !subseteq supset supseteq !in notin ni !mid parallel perp models vdash dashv sqsubseteq sqsupseteq
    !times !cdot div !pm mp !circ ast star bullet otimes oplus ominus odot oslash !cup !cap sqcup sqcap uplus
    !setminus wedge vee bigcup bigcap bigsqcup bigoplus bigotimes bigodot biguplus bigwedge bigvee
    lnot neg land lor !forall !exists nabla !partial !infty emptyset aleph hbar ell Re Im wp angle triangle
    prime top bot flat sharp natural
    !to !rightarrow leftarrow !Rightarrow Leftarrow leftrightarrow !Leftrightarrow !mapsto longrightarrow longleftarrow
    Longrightarrow Longleftarrow longleftrightarrow Longleftrightarrow longmapsto hookrightarrow hookleftarrow
    uparrow downarrow updownarrow Uparrow Downarrow nearrow searrow swarrow nwarrow
    rightharpoonup leftharpoondown rightleftharpoons iff
    !cdots !ldots vdots ddots colon displaystyle textstyle scriptstyle limits nolimits
    mathop{operator} mathbin{operator} mathrel{relation} not`,
  ],
  [
    "amsmath",
    `!text{text} dfrac{numerator}{denominator} tfrac{numerator}{denominator} cfrac{numerator}{denominator}
    !binom{n}{k} dbinom{n}{k} tbinom{n}{k} !operatorname{name} operatorname*{name} DeclareMathOperator{command}{text}
    DeclareMathOperator*{command}{text} !eqref{key} tag{label} tag*{label} notag nonumber intertext{text}
    substack{lines} overset{above}{base} underset{below}{base} boxed{expr} xrightarrow{above} xleftarrow{above}
    !implies impliedby lvert rvert lVert rVert numberwithin{counter}{within} allowdisplaybreaks boldsymbol{x}
    dotsc dotsb dotsm dotsi`,
  ],
  [
    "amssymb",
    `!mathbb{letter} mathfrak{letter} varnothing nexists complement square blacksquare lozenge Box Diamond
    leqslant geqslant lesssim gtrsim nleq ngeq subsetneq supsetneq nsubseteq triangleq therefore because
    twoheadrightarrow rightrightarrows leftleftarrows circlearrowright curvearrowright rightsquigarrow leadsto
    mho beth gimel Bbbk varkappa`,
  ],
  ["amsthm", "newtheorem{name}{title} newtheorem{name}[counter]{title} newtheorem*{name}{title} theoremstyle{style} qedhere qed qedsymbol"],
  ["mathtools", "coloneqq eqqcolon DeclarePairedDelimiter{command}{left}{right} mathclap{expr} mathllap{expr} mathrlap{expr} shortintertext{text} xmapsto{above}"],
  ["hyperref", "href{URL}{text} url{URL} autoref{key} nameref{key} hyperref[key]{text}"],
  ["graphicx", "includegraphics{file} includegraphics[options]{file} rotatebox{angle}{text} scalebox{factor}{text} resizebox{width}{height}{text}"],
  ["cleveref", "cref{key} Cref{key}"],
  ["natbib", "citep{key} citet{key} citep[note]{key} citeauthor{key} citeyear{key}"],
  ["biblatex", "addbibresource{file} printbibliography parencite{key} textcite{key} autocite{key} footcite{key}"],
  ["xcolor", "textcolor{color}{text} color{color} colorbox{color}{text}"],
  ["mathrsfs", "mathscr{letter}"],
  ["bm", "bm{x}"],
];

/** Parses `name{arg}[opt]` into a command spec (`!` prefix = common). */
export function parseCommandSpec(entry: string, detail?: string): CommandSpec {
  const common = entry.startsWith("!");
  const text = common ? entry.slice(1) : entry;
  const name = /^[a-zA-Z@]+\*?/.exec(text)![0];
  const args: CommandSpec["args"] = [];
  for (const m of text.slice(name.length).matchAll(/\{([^}]*)\}|\[([^\]]*)\]/g)) {
    args.push(m[1] !== undefined ? { kind: "req", name: m[1] } : { kind: "opt", name: m[2] });
  }
  return { name, args, detail: detail || undefined, common };
}

export const COMMANDS: CommandSpec[] = GROUPS.flatMap(([detail, entries]) => entries.split(/\s+/).filter(Boolean).map((e) => parseCommandSpec(e, detail)));

const item = "\t\\item ${}";
export const ENVIRONMENTS: EnvSpec[] = [
  { name: "document" },
  { name: "abstract" },
  { name: "itemize", body: item },
  { name: "enumerate", body: item },
  { name: "description", body: "\t\\item[${}] ${}" },
  { name: "equation" },
  { name: "equation*", detail: "amsmath" },
  { name: "align", detail: "amsmath" },
  { name: "align*", detail: "amsmath" },
  { name: "gather", detail: "amsmath" },
  { name: "gather*", detail: "amsmath" },
  { name: "multline", detail: "amsmath" },
  { name: "multline*", detail: "amsmath" },
  { name: "flalign", detail: "amsmath" },
  { name: "flalign*", detail: "amsmath" },
  { name: "alignat", args: "{${}}", detail: "amsmath" },
  { name: "alignat*", args: "{${}}", detail: "amsmath" },
  { name: "split", detail: "amsmath" },
  { name: "aligned", detail: "amsmath" },
  { name: "gathered", detail: "amsmath" },
  { name: "subequations", detail: "amsmath" },
  { name: "cases", body: "\t${} & ${}", detail: "amsmath" },
  { name: "dcases", body: "\t${} & ${}", detail: "mathtools" },
  { name: "matrix", detail: "amsmath" },
  { name: "pmatrix", detail: "amsmath" },
  { name: "bmatrix", detail: "amsmath" },
  { name: "Bmatrix", detail: "amsmath" },
  { name: "vmatrix", detail: "amsmath" },
  { name: "Vmatrix", detail: "amsmath" },
  { name: "smallmatrix", detail: "amsmath" },
  { name: "array", args: "{${}}" },
  { name: "tabular", args: "{${}}" },
  { name: "figure", args: "[htbp]", body: "\t\\centering\n\t${}\n\t\\caption{${}}\n\t\\label{fig:${}}" },
  { name: "table", args: "[htbp]", body: "\t\\centering\n\t\\begin{tabular}{${}}\n\t\t${}\n\t\\end{tabular}\n\t\\caption{${}}\n\t\\label{tab:${}}" },
  { name: "center" },
  { name: "flushleft" },
  { name: "flushright" },
  { name: "quote" },
  { name: "quotation" },
  { name: "verse" },
  { name: "verbatim" },
  { name: "minipage", args: "{${}}" },
  { name: "proof", detail: "amsthm" },
  { name: "thebibliography", args: "{99}", body: "\t\\bibitem{${}} ${}" },
  { name: "tikzpicture", detail: "tikz" },
];

export const PACKAGES = `amsmath amssymb amsthm mathtools thmtools geometry graphicx hyperref cleveref enumitem xcolor tikz tikz-cd
  pgfplots booktabs array tabularx longtable multirow caption subcaption float fancyhdr natbib biblatex csquotes babel
  inputenc fontenc lmodern microtype siunitx physics bm mathrsfs stmaryrd dsfont bbm esint cancel listings minted
  algorithm algorithmic algpseudocode url verbatim setspace parskip titlesec appendix lipsum todonotes comment
  mdframed tcolorbox xparse etoolbox ifthen calc xspace upgreek bussproofs quiver faktor nicefrac`
  .split(/\s+/)
  .filter(Boolean);

export const CLASSES = "article amsart report book amsbook memoir beamer letter scrartcl scrreprt scrbook standalone revtex4-2 IEEEtran llncs elsarticle exam"
  .split(" ");
