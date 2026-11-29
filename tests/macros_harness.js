// Runs the QuickAdd macros against a fake editor and vault. Used by
// tests/test_macros.py; exits non-zero on the first failed assertion.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SCRIPTS = path.join(__dirname, "..", "scripts");
// The macros read the clock; freeze it so the menu's days are known.
const RealDate = Date;
const NOW = new RealDate(2026, 10, 29, 16, 0, 0);
globalThis.Date = class extends RealDate {
  constructor(...args) {
    if (args.length) super(...args);
    else super(NOW.getTime());
  }
};

globalThis.Notice = class {
  constructor(message) {
    globalThis.lastNotice = message;
  }
};

function makeEditor(text, cursorLine) {
  let buffer = text;
  let cursor = { line: cursorLine, ch: 0 };
  const offset = ({ line, ch }) => {
    const lines = buffer.split("\n");
    let at = 0;
    for (let i = 0; i < line; i += 1) at += lines[i].length + 1;
    return at + ch;
  };
  return {
    getValue: () => buffer,
    getLine: (n) => buffer.split("\n")[n],
    lastLine: () => buffer.split("\n").length - 1,
    getCursor: () => cursor,
    setCursor: (pos) => {
      cursor = pos;
    },
    setLine: (n, value) => {
      const lines = buffer.split("\n");
      lines[n] = value;
      buffer = lines.join("\n");
    },
    replaceRange: (value, from, to) => {
      buffer = buffer.slice(0, offset(from)) + value + buffer.slice(offset(to ?? from));
    },
  };
}

// A vault holding gtd.md and the journal; the active file's text lives in the editor.
function makeApp(files, activePath, cursorLine) {
  const editor = makeEditor(files[activePath], cursorLine);
  const handle = (p) => ({ path: p, name: path.basename(p) });
  const app = {
    workspace: { activeEditor: { editor }, getActiveFile: () => handle(activePath) },
    vault: {
      getFiles: () => [handle("_hugin/skript/gtd_lines.js")],
      adapter: { read: async () => fs.readFileSync(path.join(SCRIPTS, "gtd_lines.js"), "utf8") },
      getAbstractFileByPath: (p) => (p in files ? handle(p) : null),
      read: async (file) => files[file.path],
      process: async (file, fn) => {
        files[file.path] = fn(files[file.path]);
      },
    },
  };
  return { app, editor, files };
}

const answers = (...values) => {
  const queue = [...values];
  return { suggester: async (names, vals) => {
    const want = queue.shift();
    if (typeof want === "function") return want(names, vals);
    return want;
  }, inputPrompt: async () => queue.shift() };
};

const GTD = [
  "# GTD",
  "## Inkorg",
  "- [ ] Granska manus [[Boken - nuläge|Boken]]",
  "\t- [ ] Kapitel 1",
  "- [ ] Fråga Kim om budget [[summary-1|möte 19/11]]",
  "## Soon",
  "- [ ] Kontakta Robin",
  "- [ ] Hugin-föredrag `2026-12-03`",
  "## Later",
  "- Lös saker",
  "\t- [ ] Djupt ner",
].join("\n");

const JOURNAL = [
  "# Journal 2026",
  "",
  "## <2026-11-29 Sun>",
  ":-)",
  "",
  "### Agenda",
  "- [x] Bastu",
  "- [ ] Hugin 2.0 (27/11)",
  "\t- [ ] Designa",
  "- [ ] Deo",
  "",
  "## <2026-11-28 Sat>",
  "### Agenda",
  "- [x] Gammalt",
].join("\n");

const moveToSoon = require(path.join(SCRIPTS, "move_to_soon.js"));
const schedule = require(path.join(SCRIPTS, "schedule_line.js"));

(async () => {
  // Inbox item with a sub-item goes to the top of Soon; cursor lands on the next inbox line.
  let t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 2);
  await moveToSoon({ app: t.app });
  let lines = t.editor.getValue().split("\n");
  assert.deepStrictEqual(lines.slice(1, 7), [
    "## Inkorg",
    "- [ ] Fråga Kim om budget [[summary-1|möte 19/11]]",
    "## Soon",
    "- [ ] Granska manus [[Boken - nuläge|Boken]]",
    "\t- [ ] Kapitel 1",
    "- [ ] Kontakta Robin",
  ]);
  assert.strictEqual(lines.length, GTD.split("\n").length);
  assert.strictEqual(t.editor.getCursor().line, 2);

  // An indented item at the very end of the file, below Soon, moves up dedented.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 10);
  await moveToSoon({ app: t.app });
  lines = t.editor.getValue().split("\n");
  assert.strictEqual(lines[6], "- [ ] Djupt ner");
  assert.strictEqual(lines[lines.length - 1], "- Lös saker");
  assert.strictEqual(lines.length, GTD.split("\n").length);

  // Not a list item: nothing happens.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 5);
  await moveToSoon({ app: t.app });
  assert.strictEqual(t.editor.getValue(), GTD);

  // Schedule into the agenda: the block leaves gtd.md and lands after the last ticked item.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 2);
  await schedule({ app: t.app, quickAddApi: answers((names, vals) => {
    assert.strictEqual(names[0], "Agendan (sön 29/11)");
    assert.strictEqual(names[1], "måndag 30/11");
    assert.strictEqual(vals[1], "2026-11-30");
    assert.strictEqual(names.length, 1 + 7 + 2 + 1);
    return "agenda";
  }) });
  assert.ok(!t.editor.getValue().includes("Granska manus"));
  assert.ok(!t.editor.getValue().includes("Kapitel 1"));
  let journal = t.files["journal/journal.md"].split("\n");
  assert.deepStrictEqual(journal.slice(6, 10), [
    "- [x] Bastu",
    "- [ ] Granska manus [[Boken - nuläge|Boken]]",
    "\t- [ ] Kapitel 1",
    "- [ ] Hugin 2.0 (27/11)",
  ]);

  // A day from the inbox: dated and moved to the top of Soon.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 4);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-03") });
  lines = t.editor.getValue().split("\n");
  assert.strictEqual(lines[5], "- [ ] Fråga Kim om budget [[summary-1|möte 19/11]] `2026-12-03`");
  assert.strictEqual(lines[4], "## Soon");
  assert.strictEqual(t.files["journal/journal.md"], JOURNAL);

  // A day on a line outside the inbox: it stays, and a new date replaces the old.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 7);
  await schedule({ app: t.app, quickAddApi: answers("custom", "fre") });
  lines = t.editor.getValue().split("\n");
  assert.strictEqual(lines[7], "- [ ] Hugin-föredrag `2026-12-04`");
  assert.strictEqual(lines.length, GTD.split("\n").length);

  // An unreadable typed date changes nothing.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 6);
  await schedule({ app: t.app, quickAddApi: answers("custom", "blä") });
  assert.strictEqual(t.editor.getValue(), GTD);

  // From the journal: put off to a day. The block goes to Soon, dated, without its origin date.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "journal/journal.md", 7);
  await schedule({ app: t.app, quickAddApi: answers((names) => {
    assert.strictEqual(names[0], "Soon, utan datum");
    return "2026-12-02";
  }) });
  assert.ok(!t.editor.getValue().includes("Hugin 2.0"));
  assert.ok(!t.editor.getValue().includes("Designa"));
  lines = t.files["gtd.md"].split("\n");
  assert.deepStrictEqual(lines.slice(5, 8), [
    "## Soon",
    "- [ ] Hugin 2.0 `2026-12-02`",
    "\t- [ ] Designa",
  ]);

  // From the journal back to Soon without a date.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "journal/journal.md", 9);
  await schedule({ app: t.app, quickAddApi: answers("soon") });
  assert.strictEqual(t.files["gtd.md"].split("\n")[6], "- [ ] Deo");

  // Cancelled menu: nothing moves.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 2);
  await schedule({ app: t.app, quickAddApi: answers(undefined) });
  assert.strictEqual(t.editor.getValue(), GTD);
  assert.strictEqual(t.files["journal/journal.md"], JOURNAL);

  console.log("macros ok");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
