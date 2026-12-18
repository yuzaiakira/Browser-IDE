import { EditorState, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { autocompletion } from "@codemirror/autocomplete";
import { EditorView, GutterMarker, drawSelection, gutter, highlightActiveLine, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, defaultHighlightStyle, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { lintGutter, setDiagnostics } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { languageExtension } from "./language-support.js";
import { restoreEditorSnapshot, serializeEditorSnapshot } from "./editor-snapshot.js";
import { normalizeEditorSettings } from "../settings/editor-settings.js";

const editorSetup = [
  history(),
  drawSelection(),
  highlightSpecialChars(),
  highlightActiveLine(),
  highlightSelectionMatches(),
  keymap.of([indentWithTab, ...defaultKeymap, ...searchKeymap, ...historyKeymap]),
  autocompletion({ activateOnTyping: true, defaultKeymap: true }),
  lintGutter()
];

const darkHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.operatorKeyword], color: "#d2b7ff" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "#8bd5ff" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "#9ec5ff" },
  { tag: [tags.propertyName, tags.attributeName], color: "#b5c7ff" },
  { tag: [tags.string, tags.special(tags.string)], color: "#a7e4b7" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "#f2c98b" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: "#a4b0c2" },
  { tag: [tags.regexp, tags.escape, tags.special(tags.variableName)], color: "#f4a6b5" },
  { tag: [tags.meta, tags.processingInstruction, tags.labelName], color: "#c6cddd" },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: "#c5cedf" },
  { tag: [tags.invalid], color: "#ff9aaa", textDecoration: "underline wavy #ff7f91" }
]);

class BreakpointMarker extends GutterMarker {
  toDOM() {
    const marker = document.createElement("span");
    marker.className = "cm-breakpoint-dot";
    marker.setAttribute("aria-label", "Breakpoint");
    return marker;
  }
  eq(other) { return other instanceof BreakpointMarker; }
}
const breakpointMarker = new BreakpointMarker();
class EmptyBreakpointMarker extends GutterMarker {
  toDOM() {
    const marker = document.createElement("span");
    marker.className = "cm-breakpoint-placeholder";
    return marker;
  }
  eq(other) { return other instanceof EmptyBreakpointMarker; }
}
const emptyBreakpointMarker = new EmptyBreakpointMarker();

function breakpointExtension(entryPath, initialLines, onToggle) {
  const lines = new Set((Array.isArray(initialLines) ? initialLines : []).filter((line) => Number.isInteger(line) && line > 0));
  const field = StateEffect.define();
  const markers = (state) => RangeSet.of([...lines].filter((line) => line <= state.doc.lines).sort((a, b) => a - b)
    .map((line) => breakpointMarker.range(state.doc.line(line).from)));
  const stateField = StateField.define({
    create: (state) => markers(state),
    update: (_value, transaction) => {
      for (const effect of transaction.effects) {
        if (!effect.is(field)) continue;
        const line = effect.value;
        lines.has(line) ? lines.delete(line) : lines.add(line);
      }
      return markers(transaction.state);
    }
  });
  return {
    extensions: [
      stateField,
      gutter({
        class: "cm-breakpoint-gutter",
        initialSpacer: () => emptyBreakpointMarker,
        markers: (view) => view.state.field(stateField)
      })
    ],
    toggleFromEvent(view, event) {
      if (!event.target.closest(".cm-breakpoint-gutter")) return false;
      const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (position == null) return false;
      const line = view.state.doc.lineAt(position).number;
      const enabled = !lines.has(line);
      onToggle(entryPath, line, enabled);
      view.dispatch({ effects: field.of(line) });
      return true;
    },
    getLines() { return [...lines].sort((a, b) => a - b); }
  };
}

export function createCodeEditor({ host, entry, snapshot, settings, breakpointLines = [], onBreakpointToggle = () => {}, onDocumentChange = () => {}, onCursorChange = () => {}, onWorkspaceChange = () => {}, onLanguageError = () => {} }) {
  const preferences = normalizeEditorSettings(settings);
  const dark = preferences.theme === "dark";
  const highlighting = syntaxHighlighting(dark ? darkHighlightStyle : defaultHighlightStyle, { fallback: true });
  const theme = EditorView.theme({
    "&": { backgroundColor: dark ? "#0e141f" : "#ffffff", color: dark ? "#d7deed" : "#1c2433" },
    ".cm-content": { padding: "18px 0 42px" },
    ".cm-line": { padding: "0 18px" },
    ".cm-scroller": { fontFamily: preferences.fontFamily, fontSize: `${preferences.fontSize}px` },
    ".cm-gutters": { paddingRight: "7px", backgroundColor: dark ? "#0e141f" : "#f6f7fa", color: dark ? "#a4b0c2" : "#4f5c70", borderRightColor: dark ? "#273144" : "#dce1e8" },
    ".cm-activeLine": { backgroundColor: dark ? "rgba(123, 149, 255, .045)" : "rgba(58, 95, 190, .07)" },
    ".cm-activeLineGutter": { backgroundColor: dark ? "rgba(123, 149, 255, .055)" : "rgba(58, 95, 190, .09)" },
    ".cm-cursor": { borderLeftColor: dark ? "#9aaaff" : "#365dc8" },
    ".cm-selectionBackground": { backgroundColor: dark ? "rgba(123,149,255,.28)" : "rgba(82,121,224,.24)" }
  }, { dark });
  const preferenceExtensions = [
    ...(preferences.lineNumbers ? [lineNumbers()] : []),
    ...(preferences.wordWrap ? [EditorView.lineWrapping] : []),
    EditorState.tabSize.of(preferences.tabSize),
    indentUnit.of(preferences.indentation === "tabs" ? "\t" : " ".repeat(preferences.tabSize))
  ];
  const updateListener = EditorView.updateListener.of((update) => {
    onCursorChange(update.state);
    if (update.docChanged) onDocumentChange(update.state.doc.toString());
  });
  const breakpoint = breakpointExtension(entry.path, breakpointLines, onBreakpointToggle);
  const extensions = [editorSetup, highlighting, EditorView.contentAttributes.of({ "aria-label": `Code editor for ${entry.path}`, spellcheck: "false" }), preferenceExtensions, theme, breakpoint.extensions, updateListener];
  const restored = restoreEditorSnapshot(snapshot, { doc: entry.content || "", extensions });
  const view = new EditorView({ state: restored.state, parent: host });
  view.scrollDOM.tabIndex = 0;
  view.scrollDOM.setAttribute("role", "region");
  view.scrollDOM.setAttribute("aria-label", `Editor document scroll area for ${entry.path}`);
  view.dom.addEventListener("mousedown", (event) => breakpoint.toggleFromEvent(view, event), true);
  view.getBreakpointLines = breakpoint.getLines;
  view.dom.dataset.theme = preferences.theme;
  view.workspaceSnapshot = () => serializeEditorSnapshot(view.state, {
    scrollTop: view.scrollDOM.scrollTop,
    scrollLeft: view.scrollDOM.scrollLeft
  });
  view.scrollDOM.addEventListener("scroll", onWorkspaceChange, { passive: true });
  requestAnimationFrame(() => {
    if (view.destroyed) return;
    view.scrollDOM.scrollTop = restored.scrollTop;
    view.scrollDOM.scrollLeft = restored.scrollLeft;
  });
  languageExtension(entry.path).then((extension) => {
    const hasExtension = Array.isArray(extension) ? extension.length > 0 : Boolean(extension);
    if (hasExtension && !view.destroyed) view.dispatch({ effects: StateEffect.appendConfig.of(extension) });
  }).catch(onLanguageError);
  onCursorChange(view.state);
  return view;
}

export function updateCodeEditorDiagnostics(view, diagnostics) {
  if (!view || view.destroyed) return;
  view.dispatch(setDiagnostics(view.state, diagnostics.map(({ from, to, severity, message }) => ({ from, to, severity, message }))));
}
