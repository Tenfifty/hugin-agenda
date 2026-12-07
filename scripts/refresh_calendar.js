// QuickAdd macro: bring bookings made during the day into the agenda that is
// already written. Runs `hugin-agenda --events` for the latest agenda's day
// and puts the events that agenda lacks where their time says, from now on
// (any time, for an agenda of a later day). A meeting that has moved gets its
// new time and place. See addEvents in gtd_lines.js. The removal rules apply
// as when the agenda was written; nothing is taken out of the agenda.
//
// Desktop only (it runs hugin-agenda). Install: symlink this file and
// gtd_lines.js into the QuickAdd scripts folder, make a Macro choice that
// runs it, and bind a hotkey.

const { promisify } = require("util");
const { execFile } = require("child_process");
const execFileAsync = promisify(execFile);

const HUGIN = "hugin-agenda";

// Load the shared helpers from gtd_lines.js, which lies next to this script.
async function loadHelpers(app) {
  const file = app.vault.getFiles().find((f) => f.name === "gtd_lines.js");
  if (!file) throw new Error("gtd_lines.js is not in the vault; symlink it in next to this script");
  const module = { exports: {} };
  new Function("module", "exports", await app.vault.adapter.read(file.path))(module, module.exports);
  return module.exports;
}

function notify(message) {
  if (globalThis.Notice) new globalThis.Notice(message, 8000);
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
  const gtdFile = app.vault.getAbstractFileByPath(h.GTD_PATH);
  const journalFile = app.vault.getAbstractFileByPath(h.JOURNAL_PATH);
  if (!journalFile) throw new Error(`Missing ${h.JOURNAL_PATH}`);
  const labels = h.LABELS[h.language(gtdFile ? await app.vault.read(gtdFile) : "")];

  // Edit through the editor when the journal is the active note, so the
  // change is one undo step there; otherwise through the vault.
  const editor = app.workspace.getActiveFile()?.path === h.JOURNAL_PATH ? app.workspace.activeEditor?.editor : null;
  const journalText = editor ? editor.getValue() : await app.vault.read(journalFile);
  const day = h.latestAgendaDate(journalText);
  if (!day || h.addEvents(journalText, []) === null) return notify(labels.calendarNoAgenda);

  const now = new Date();
  const today = h.toIso(now);
  if (day < today) return notify(labels.calendarOld + day);
  const nowMinutes = day === today ? now.getHours() * 60 + now.getMinutes() : null;

  let events;
  try {
    const { stdout } = await execFileAsync(HUGIN, ["--events", "--date", day], { timeout: 120000 });
    events = JSON.parse(stdout);
  } catch (error) {
    return notify(`hugin-agenda --events: ${error.stderr?.trim() || error.message || String(error)}`);
  }

  let result;
  if (editor) {
    const before = editor.getValue();
    result = h.addEvents(before, events, nowMinutes);
    if (!result) return notify(labels.calendarNoAgenda);
    const oldLines = before.split("\n");
    const newLines = result.text.split("\n");
    const { start, oldEnd, newEnd } = h.changedRange(oldLines, newLines);
    if (start !== oldEnd || start !== newEnd) replaceLines(editor, start, oldEnd, newLines.slice(start, newEnd));
  } else {
    await app.vault.process(journalFile, (text) => {
      result = h.addEvents(text, events, nowMinutes);
      return result ? result.text : text;
    });
    if (!result) return notify(labels.calendarNoAgenda);
  }

  const parts = [];
  if (result.added.length) parts.push(labels.calendarAdded + result.added.join(", "));
  if (result.moved.length) parts.push(labels.calendarMoved + result.moved.join(", "));
  notify(parts.length ? parts.join("\n") : labels.calendarNone);
};
