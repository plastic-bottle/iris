import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  scrollPastEnd,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

const highlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.tagName], color: "var(--hl-keyword)" },
  { tag: [t.standard(t.variableName), t.special(t.variableName)], color: "var(--hl-builtin)" },
  { tag: [t.typeName, t.className], color: "var(--hl-type)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--hl-comment)", fontStyle: "italic" },
  { tag: [t.meta], color: "var(--hl-meta)" },
  { tag: [t.string, t.special(t.string)], color: "var(--hl-string)" },
  { tag: [t.number, t.atom, t.bool], color: "var(--hl-number)" },
  { tag: [t.operator], color: "var(--hl-operator)" },
  { tag: [t.bracket], color: "var(--hl-bracket)" },
  { tag: [t.invalid], color: "var(--hl-invalid)", fontWeight: "600" },
]);

export const baseTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "13.5px", backgroundColor: "var(--editor-bg)", color: "var(--text)" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--accent)" },
  ".cm-gutters": { backgroundColor: "var(--editor-gutter)", color: "var(--text-faint)", borderRight: "1px solid var(--border)" },
  ".cm-activeLine": { backgroundColor: "var(--editor-active)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--editor-active)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--editor-selection) !important" },
  ".cm-cursor": { borderLeftColor: "var(--accent)" },
  ".cm-searchMatch": { backgroundColor: "var(--search-match)" },
  ".cm-panels": { backgroundColor: "var(--panel)", color: "var(--text)" },
  ".cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-tooltip": { border: "none", backgroundColor: "transparent" },
  // The Ctrl+F panel, with the app's buttons, fields and checkboxes.
  ".cm-panel.cm-search": {
    padding: "6px 46px 6px 10px",
    backgroundColor: "var(--panel-2)",
    fontFamily: "var(--sans)",
    fontSize: "13px",
    "& input, & button, & label": { margin: "2px 6px 2px 0" },
  },
  ".cm-panel.cm-search .cm-textfield": {
    width: "220px",
    height: "28px",
    boxSizing: "border-box",
    padding: "0 10px",
    border: "1px solid var(--border-strong)",
    borderRadius: "6px",
    backgroundColor: "var(--panel)",
    color: "var(--text)",
    fontFamily: "var(--mono)",
    fontSize: "13px",
    "&:focus": { outline: "2px solid var(--accent-soft)", borderColor: "var(--accent)" },
    "&::placeholder": { color: "var(--text-faint)", fontFamily: "var(--sans)" },
  },
  ".cm-panel.cm-search .cm-button": {
    height: "28px",
    padding: "0 12px",
    border: "1px solid var(--border-strong)",
    borderRadius: "6px",
    backgroundColor: "var(--panel)",
    backgroundImage: "none",
    color: "var(--text)",
    fontFamily: "var(--sans)",
    fontSize: "13px",
    cursor: "pointer",
    "&:hover": { backgroundColor: "var(--panel-2)", borderColor: "var(--text-faint)" },
    "&:active": { backgroundImage: "none", backgroundColor: "var(--accent-soft)" },
  },
  ".cm-panel.cm-search label": {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    height: "28px",
    verticalAlign: "middle",
    fontSize: "12.5px",
    color: "var(--text-muted)",
    cursor: "pointer",
    "& input[type=checkbox]": { margin: "0", accentColor: "var(--accent)", cursor: "pointer" },
  },
  ".cm-panel.cm-search [name=close]": {
    top: "7px",
    right: "8px",
    width: "28px",
    height: "28px",
    borderRadius: "6px",
    color: "var(--text-muted)",
    fontSize: "20px",
    lineHeight: "1",
    cursor: "pointer",
    "&:hover": { backgroundColor: "var(--accent-soft)", color: "var(--text)" },
  },
});

/** The Ctrl+F panel's labels, in the app's sentence case. */
const searchPhrases = EditorState.phrases.of({
  next: "Next",
  previous: "Previous",
  all: "Select all",
  "match case": "Match case",
  regexp: "Regex",
  "by word": "Whole word",
  replace: "Replace",
  "replace all": "Replace all",
  close: "Close",
});

export function commonExtensions(): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    drawSelection(),
    highlightActiveLine(),
    bracketMatching(),
    highlightSelectionMatches(),
    search({ top: true }),
    searchPhrases,
    syntaxHighlighting(highlightStyle),
    EditorView.lineWrapping,
    baseTheme,
  ];
}

/**
 * A press inside the selected text starts a new selection there, as a press anywhere else does.
 * CodeMirror would instead start dragging the selected text: the highlight stops following the
 * pointer, and letting go moves the text to wherever the pointer is. Ctrl/Alt/Cmd presses keep
 * CodeMirror's meaning.
 */
const pressStartsSelection = EditorView.domEventHandlers({
  mousedown(event, view) {
    const { selection } = view.state;
    if (event.button !== 0 || event.detail > 1 || event.ctrlKey || event.altKey || event.metaKey || selection.main.empty) return false;
    // Collapsed to the anchor, so Shift+click still extends the selection from it.
    view.dispatch({ selection: selection.replaceRange(EditorSelection.cursor(selection.main.anchor)) });
    return false;
  },
});

export function editingExtensions(): Extension[] {
  return [
    pressStartsSelection,
    history(),
    indentOnInput(),
    // Lets the last line scroll up to the top, so you don't have to type at the bottom of the screen.
    scrollPastEnd(),
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
  ];
}

export function readOnlyExtensions(): Extension[] {
  return [EditorView.editable.of(false), keymap.of([...defaultKeymap, ...searchKeymap])];
}
