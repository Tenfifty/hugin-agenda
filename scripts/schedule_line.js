// QuickAdd macro: schedule the list item under the cursor, with its sub-items.
//
// In gtd.md the menu offers:
//   - the agenda: the block moves into the latest day's "### Agenda" in the
//     journal, above the first unticked item that is not a routine. From
//     there it rolls to the next day until it is ticked.
//   - a day: the line gets that date, and the top-level block it is in moves
//     to "## Tidssatt", which is kept sorted by each block's earliest date
//     (see settle in gtd_lines.js). A line in the inbox leaves its parents
//     there. hugin-agenda shows a dated line from its date until it is ticked.
// In the journal the block moves back to gtd.md, with a date or without one,
// which is how a line is put off: under its parents if gtd.md has them,
// otherwise to Tidssatt with a date or the top of Soon without.
//
// A sub-item takes its parents along as structure. They stay where they are,
// and the block goes under the same parents in the agenda if they are there
// already, or arrives with copies of them.
//
// The days start after the latest agenda's date, since that agenda is already
// written. Type to filter: "to" and Enter picks Thursday. A date is worked out
// when the key is pressed, never later. Pure Obsidian API, runs on mobile.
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

// The routine lines: the agenda templates in the vault and the rules in gtd.md.
async function loadRoutines(app, h, gtdText) {
  const templates = app.vault.getFiles().filter((f) => h.TEMPLATE_NAME.test(f.name));
  const texts = await Promise.all(templates.map((f) => app.vault.read(f)));
  return h.routineTexts(gtdText, texts);
}

async function pickDate(h, labels, quickAddApi, from, extra) {
  const names = [];
  const values = [];
  for (const [label, value] of extra) {
    names.push(label);
    values.push(value);
  }
  for (let n = 1; n <= 7; n += 1) {
    const day = h.addDays(from, n);
    names.push(`${labels.days[day.getDay()]} ${day.getDate()}/${day.getMonth() + 1}`);
    values.push(h.toIso(day));
  }
  for (const [label, day] of [
    [labels.twoWeeks, h.addDays(from, 14)],
    [labels.month, new Date(from.getFullYear(), from.getMonth() + 1, from.getDate())],
  ]) {
    names.push(`${label} (${h.shortLabel(day, labels)})`);
    values.push(h.toIso(day));
  }
  names.push(labels.custom);
  values.push("custom");

  const choice = await quickAddApi.suggester(names, values);
  if (choice !== "custom") return choice;
  const typed = await quickAddApi.inputPrompt(labels.customPrompt);
  if (!typed) return undefined;
  const iso = h.resolveDate(typed, from);
  if (!iso) notify(labels.badDate + typed);
  return iso || undefined;
}

module.exports = async ({ app, quickAddApi }) => {
  const h = await loadHelpers(app);
  const editor = app.workspace.activeEditor?.editor;
  const file = app.workspace.getActiveFile();
  if (!editor || !file) throw new Error("No active editor");
  const gtdFile = app.vault.getAbstractFileByPath(h.GTD_PATH);
  const journalFile = app.vault.getAbstractFileByPath(h.JOURNAL_PATH);
  if (!gtdFile || !journalFile) throw new Error(`Missing ${h.GTD_PATH} or ${h.JOURNAL_PATH}`);

  const inGtd = file.path === h.GTD_PATH;
  const inJournal = file.path === h.JOURNAL_PATH;
  const gtdText = inGtd ? editor.getValue() : await app.vault.read(gtdFile);
  const labels = h.LABELS[h.language(gtdText)];
  if (!inGtd && !inJournal) return notify(labels.wrongFile);

  const lines = editor.getValue().split("\n");
  const cursor = editor.getCursor();
  const block = h.blockAt(lines, cursor.line);
  if (!block) return notify(labels.noLine);
  const moved = h.dedent(lines.slice(block.start, block.end));
  // The parents of an indented line come along as structure.
  const path = h.ancestorsOf(lines, block.start).map((i) => h.structureLine(lines[i]));

  const journalText = inJournal ? editor.getValue() : await app.vault.read(journalFile);
  const agendaIso = h.latestAgendaDate(journalText);
  const today = new Date();
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let from = agendaIso ? h.parseIso(agendaIso) : todayStart;
  if (from < todayStart) from = todayStart;

  if (inJournal) {
    const choice = await pickDate(h, labels, quickAddApi, from, [[labels.soon, "soon"]]);
    if (!choice) return;
    moved[0] = h.withoutOrigin(moved[0]);
    if (choice !== "soon") moved[0] = h.withDate(moved[0], choice);
    if (h.headingIndex(gtdText.split("\n"), h.SOON_HEADINGS) < 0) return notify(labels.noSoon);
    const underParent = path.length > 0 && h.insertUnder(gtdText.split("\n"), 0, gtdText.split("\n").length, path, moved) !== null;
    await app.vault.process(gtdFile, (text) => h.addToGtdUnder(text, path, moved) ?? text);
    replaceLines(editor, block.start, block.end, []);
    editor.setCursor({ line: Math.min(block.start, editor.lastLine()), ch: 0 });
    const where = underParent
      ? labels.toParent + path[path.length - 1].replace(/^-\s+\[ \]\s+/, "")
      : choice === "soon" ? labels.toSoon : labels.toScheduled;
    return notify(choice === "soon" ? where : `${where}, ${labels.dated.toLowerCase()}${choice}`);
  }

  const extra = agendaIso
    ? [[`${labels.agenda} (${h.shortLabel(h.parseIso(agendaIso), labels)})`, "agenda"]]
    : [];
  const choice = await pickDate(h, labels, quickAddApi, from, extra);
  if (!choice) return;

  if (choice === "agenda") {
    moved[0] = h.withoutDate(moved[0]);
    if (h.addToAgendaUnder(journalText, path, moved) === null) return notify(labels.noAgenda);
    const routines = await loadRoutines(app, h, gtdText);
    await app.vault.process(
      journalFile,
      (text) => h.addToAgendaUnder(text, path, moved, routines) ?? text
    );
    // The parents stay; with their last date gone they may move back to Soon.
    const rest = [...lines.slice(0, block.start), ...lines.slice(block.end)];
    const settled = h.settle(rest, path.length ? h.ancestorsOf(lines, block.start)[0] : -1);
    applyLines(h, editor, lines, settled.lines);
    placeCursor(h, editor, settled, block.start);
    return notify(labels.toAgenda + h.shortLabel(h.parseIso(agendaIso), labels));
  }

  let result;
  let top;
  let next;
  const soonAt = h.headingIndex(lines, h.SOON_HEADINGS);
  if (h.INBOX_HEADINGS.includes(h.sectionOf(lines, block.start)) && soonAt >= 0) {
    // Out of the inbox on its own, by way of the top of Soon.
    moved[0] = h.withDate(moved[0], choice);
    const rest = [...lines.slice(0, block.start), ...lines.slice(block.end)];
    const target = h.headingIndex(rest, h.SOON_HEADINGS);
    result = [...rest.slice(0, target + 1), ...moved, ...rest.slice(target + 1)];
    top = target + 1;
    next = soonAt < block.start ? block.end : block.start;
  } else {
    result = [...lines];
    result[block.start] = h.withDate(lines[block.start], choice);
    top = block.start;
    next = block.end;
  }
  const settled = h.settle(result, top);
  applyLines(h, editor, lines, settled.lines);
  placeCursor(h, editor, settled, next);
  notify(labels.dated + choice);
};
