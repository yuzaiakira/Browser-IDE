import { EditorState } from "@codemirror/state";
import { historyField } from "@codemirror/commands";

const VERSION = 1;

export function serializeEditorSnapshot(editorState, scroll = {}) {
  return {
    version: VERSION,
    state: editorState.toJSON({ history: historyField }),
    scrollTop: finitePosition(scroll.scrollTop),
    scrollLeft: finitePosition(scroll.scrollLeft)
  };
}

export function restoreEditorSnapshot(snapshot, { doc, extensions }) {
  if (snapshot?.version === VERSION && snapshot.state) {
    try {
      const state = EditorState.fromJSON(snapshot.state, { extensions }, { history: historyField });
      if (state.doc.toString() === doc) {
        return {
          state,
          scrollTop: finitePosition(snapshot.scrollTop),
          scrollLeft: finitePosition(snapshot.scrollLeft),
          restored: true
        };
      }
    } catch {
      // An incomplete history record must never prevent opening the source file.
    }
  }
  return {
    state: EditorState.create({ doc, extensions }),
    scrollTop: 0,
    scrollLeft: 0,
    restored: false
  };
}

function finitePosition(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.min(number, 10_000_000) : 0;
}
