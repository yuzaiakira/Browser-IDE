import assert from "node:assert/strict";
import test from "node:test";
import { EditorState, Transaction } from "@codemirror/state";
import { history, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { restoreEditorSnapshot, serializeEditorSnapshot } from "../src/editor/editor-snapshot.js";

test("editor snapshots restore selection, scroll position, and undo/redo history", () => {
  const extensions = [history()];
  const original = EditorState.create({ doc: "const value = 1;", extensions });
  const changed = original.update({
    changes: { from: original.doc.length, insert: "\nconsole.log(value);" },
    selection: { anchor: original.doc.length + 4 },
    annotations: Transaction.userEvent.of("input.type")
  }).state;
  const snapshot = serializeEditorSnapshot(changed, { scrollTop: 240, scrollLeft: 12 });
  const restored = restoreEditorSnapshot(snapshot, { doc: changed.doc.toString(), extensions });

  assert.equal(restored.restored, true);
  assert.equal(restored.state.selection.main.head, changed.selection.main.head);
  assert.equal(restored.scrollTop, 240);
  assert.equal(restored.scrollLeft, 12);
  assert.equal(undoDepth(restored.state), 1);

  const view = { state: restored.state };
  const dispatch = (transaction) => { view.state = view.state.update(transaction).state; };
  assert.equal(undo({ state: view.state, dispatch }), true);
  assert.equal(view.state.doc.toString(), "const value = 1;");
  assert.equal(redoDepth(view.state), 1);
  assert.equal(redo({ state: view.state, dispatch }), true);
  assert.equal(view.state.doc.toString(), changed.doc.toString());
});

test("stale or malformed snapshots safely fall back to the current file content", () => {
  const extensions = [history()];
  const original = EditorState.create({ doc: "old source", extensions });
  const stale = serializeEditorSnapshot(original, { scrollTop: 100 });
  const recovered = restoreEditorSnapshot(stale, { doc: "new source", extensions });
  assert.equal(recovered.restored, false);
  assert.equal(recovered.state.doc.toString(), "new source");
  assert.equal(recovered.scrollTop, 0);

  const malformed = restoreEditorSnapshot({ version: 1, state: { doc: ["broken"], selection: {} } }, { doc: "valid", extensions });
  assert.equal(malformed.restored, false);
  assert.equal(malformed.state.doc.toString(), "valid");
});
