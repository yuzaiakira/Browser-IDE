import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, highlightSpecialChars, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { languageExtension } from "./language-support.js";

const editorTheme = EditorView.theme({
  "&": { backgroundColor: "#0e141f", color: "#d7deed" },
  ".cm-content": { padding: "18px 0 42px" },
  ".cm-line": { padding: "0 18px" },
  ".cm-gutters": { paddingRight: "7px" },
  ".cm-activeLine": { backgroundColor: "rgba(123, 149, 255, .045)" }
}, { dark: true });

const editorSetup = [
  history(),
  drawSelection(),
  highlightSpecialChars(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  highlightActiveLine(),
  highlightSelectionMatches(),
  keymap.of([indentWithTab, ...defaultKeymap, ...searchKeymap, ...historyKeymap])
];

export function createCodeEditor({ host, entry, onDocumentChange = () => {}, onCursorChange = () => {}, onLanguageError = () => {} }) {
  const updateListener = EditorView.updateListener.of((update) => {
    onCursorChange(update.state);
    if (update.docChanged) onDocumentChange(update.state.doc.toString());
  });
  const state = EditorState.create({
    doc: entry.content || "",
    extensions: [editorSetup, editorTheme, updateListener]
  });
  const view = new EditorView({ state, parent: host });
  languageExtension(entry.path).then((extension) => {
    const hasExtension = Array.isArray(extension) ? extension.length > 0 : Boolean(extension);
    if (hasExtension && !view.destroyed) view.dispatch({ effects: StateEffect.appendConfig.of(extension) });
  }).catch(onLanguageError);
  onCursorChange(view.state);
  return view;
}
