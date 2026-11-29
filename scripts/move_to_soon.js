// QuickAdd macro: move the list item under the cursor, with its sub-items, to
// the top of "## Soon" in gtd.md. Meant for accepting a line from the inbox,
// but works from any section. Pure Obsidian API, so it also runs on mobile.
//
// Install: symlink this file and gtd_lines.js into the QuickAdd scripts
// folder, make a Macro choice that runs it, and bind a hotkey.

// Load the shared helpers from gtd_lines.js, which lies next to this script.
async function loadHelpers(app) {
  const file = app.vault.getFiles().find((f) => f.name === "gtd_lines.js");
  if (!file) throw new Error("gtd_lines.js is not in the vault; symlink it in next to this script");
  const module = { exports: {} };
  new Function("module", "exports", await app.vault.adapter.read(file.path))(module, module.exports);
  return module.exports;
}

function notify(message) {
  if (globalThis.Notice) new globalThis.Notice(message, 5000);
  else console.warn(message);
}

// Replace lines [start, end) of the editor with `replacement` lines in one undo step.
function replaceLines(editor, start, end, replacement) {
  const last = editor.lastLine();
  if (end <= last) {
    const text = replacement.length ? replacement.join("\n") + "\n" : "";
    editor.replaceRange(text, { line: start, ch: 0 }, { line: end, ch: 0 });
  } else if (start === 0) {
    editor.replaceRange(replacement.join("\n"), { line: 0, ch: 0 }, { line: last, ch: editor.getLine(last).length });
  } else {
    const text = replacement.length ? "\n" + replacement.join("\n") : "";
    editor.replaceRange(
      text,
      { line: start - 1, ch: editor.getLine(start - 1).length },
      { line: last, ch: editor.getLine(last).length }
    );
  }
}

module.exports = async ({ app }) => {
  const h = await loadHelpers(app);
  const editor = app.workspace.activeEditor?.editor;
  const file = app.workspace.getActiveFile();
  if (!editor || !file) throw new Error("No active editor");
  const lines = editor.getValue().split("\n");
  const labels = h.LABELS[h.language(lines.join("\n"))];
  if (file.path !== h.GTD_PATH) return notify(labels.wrongFile);

  const cursor = editor.getCursor();
  const block = h.blockAt(lines, cursor.line);
  if (!block) return notify(labels.noLine);
  const soonAt = h.headingIndex(lines, h.SOON_HEADINGS);
  if (soonAt < 0) return notify(labels.noSoon);

  const moved = h.dedent(lines.slice(block.start, block.end));
  const rest = [...lines.slice(0, block.start), ...lines.slice(block.end)];
  const target = h.headingIndex(rest, h.SOON_HEADINGS);
  const result = [...rest.slice(0, target + 1), ...moved, ...rest.slice(target + 1)];

  // Rewrite only the span between the heading and the block, so the rest of
  // the buffer and the undo history stay as they are.
  const first = Math.min(block.start, soonAt + 1);
  const lastExclusive = Math.max(block.end, soonAt + 1);
  replaceLines(editor, first, lastExclusive, result.slice(first, lastExclusive));
  // Leave the cursor on the line that followed the block, to walk the inbox.
  const next = soonAt < block.start ? block.end : block.start;
  editor.setCursor({ line: Math.min(next, editor.lastLine()), ch: 0 });
  notify(labels.toSoon);
};
