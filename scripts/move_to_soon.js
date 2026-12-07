// QuickAdd macro: move the list item under the cursor, with its sub-items, to
// the top of "## Soon" in gtd.md. Meant for accepting a line from the inbox,
// but works from any section. A block with a date in it goes to "## Tidssatt"
// instead, in date order (see settle in gtd_lines.js). Pure Obsidian API, so
// it also runs on mobile.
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

// Make the editor hold `newLines`, rewriting only the lines that changed, so
// the rest of the buffer and the undo history stay as they are.
function applyLines(h, editor, oldLines, newLines) {
  const { start, oldEnd, newEnd } = h.changedRange(oldLines, newLines);
  if (start === oldEnd && start === newEnd) return;
  replaceLines(editor, start, oldEnd, newLines.slice(start, newEnd));
}

// Put the cursor on what was line `old` before a settle, or near it.
function placeCursor(h, editor, settled, old) {
  const at = h.followLine(settled.from, old);
  editor.setCursor({ line: Math.max(0, Math.min(at < 0 ? old : at, editor.lastLine())), ch: 0 });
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

  const settled = h.settle(result, target + 1);
  applyLines(h, editor, lines, settled.lines);
  // Leave the cursor on the line that followed the block, to walk the inbox.
  placeCursor(h, editor, settled, soonAt < block.start ? block.end : block.start);
  notify(h.isDated(moved) ? labels.toScheduled : labels.toSoon);
};
