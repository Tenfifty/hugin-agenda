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
      getFiles: () => [handle("_hugin/skript/gtd_lines.js"), ...Object.keys(files).map(handle)],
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

// A day under way: routines from the template and from a rule in gtd.md are
// passed over, a dated line from gtd.md is a task like any other.
const TEMPLATE = ["### Agenda", "- [ ] Stretch", "", "- [ ] Städa, 30m", "- [ ] Balans"].join("\n");
const GTD_RULES = [
  "## Tillägg",
  "- [ ] Ring VVS `2026-11-29`",
  "- [ ] Kleer `{every_n_days_from: [2026-05-29, 7]}`",
  "### Söndagar `{weekdays: [sun]}`",
  "- [ ] Hämtmat",
  GTD,
].join("\n");
const dayUnderWay = (...agenda) =>
  ["## <2026-11-29 Sun>", "### Agenda", ...agenda, "", "## <2026-11-28 Sat>", "### Agenda", "- [ ] Äldre"].join("\n");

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

  // Schedule into the agenda: the block leaves gtd.md and lands above the first unticked item.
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

  // Routines are passed over, also one with a note on it; the first own line is the anchor.
  const at = GTD_RULES.split("\n").indexOf("- [ ] Fråga Kim om budget [[summary-1|möte 19/11]]");
  const vault = (journalText) => ({
    "gtd.md": GTD_RULES,
    "journal/journal.md": journalText,
    "_hugin/mallar/agenda_base.md": TEMPLATE,
  });
  t = makeApp(
    vault(dayUnderWay(
      "- [x] Bastu",
      "- [ ] Stretch",
      "- [ ] Städa, 30m (+5m)",
      "\t- [ ] Diska",
      "- [ ] Kleer",
      "- [x] Hämtmat",
      "- [ ] Kontakta Alex",
      "- [ ] Balans"
    )),
    "gtd.md",
    at
  );
  await schedule({ app: t.app, quickAddApi: answers("agenda") });
  journal = t.files["journal/journal.md"].split("\n");
  assert.deepStrictEqual(journal.slice(7, 10), [
    "- [x] Hämtmat",
    "- [ ] Fråga Kim om budget [[summary-1|möte 19/11]]",
    "- [ ] Kontakta Alex",
  ]);

  // A dated line from gtd.md is no routine: the block goes above it.
  t = makeApp(vault(dayUnderWay("- [ ] Stretch", "- [ ] Ring VVS (27/11)", "- [ ] Balans")), "gtd.md", at);
  await schedule({ app: t.app, quickAddApi: answers("agenda") });
  journal = t.files["journal/journal.md"].split("\n");
  assert.deepStrictEqual(journal.slice(2, 5), [
    "- [ ] Stretch",
    "- [ ] Fråga Kim om budget [[summary-1|möte 19/11]]",
    "- [ ] Ring VVS (27/11)",
  ]);

  // Only routines left: right after the last ticked item.
  t = makeApp(vault(dayUnderWay("- [x] Stretch", "- [x] Eget", "\t- [x] Del", "- [ ] Hämtmat", "- [ ] Balans")), "gtd.md", at);
  await schedule({ app: t.app, quickAddApi: answers("agenda") });
  journal = t.files["journal/journal.md"].split("\n");
  assert.deepStrictEqual(journal.slice(4, 7), [
    "\t- [x] Del",
    "- [ ] Fråga Kim om budget [[summary-1|möte 19/11]]",
    "- [ ] Hämtmat",
  ]);

  // Only routines and nothing ticked: first in the agenda.
  t = makeApp(vault(dayUnderWay("- [ ] Stretch", "- [ ] Balans")), "gtd.md", at);
  await schedule({ app: t.app, quickAddApi: answers("agenda") });
  journal = t.files["journal/journal.md"].split("\n");
  assert.deepStrictEqual(journal.slice(1, 4), [
    "### Agenda",
    "- [ ] Fråga Kim om budget [[summary-1|möte 19/11]]",
    "- [ ] Stretch",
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

  // A sub-item goes to the agenda with its parents as structure; they stay in gtd.md.
  const NESTED = [
    "## Soon",
    "- [ ] Hugin 2.0",
    "\t- [ ] Testa Claude Work",
    "\t- [ ] Föredrag `2026-12-03`",
    "\t\t- [ ] Skriv utkast `2026-12-01`",
    "\t\t\t- [ ] Disposition",
    "- [ ] Annat",
  ].join("\n");
  t = makeApp({ "gtd.md": NESTED, "journal/journal.md": JOURNAL }, "gtd.md", 4);
  await schedule({ app: t.app, quickAddApi: answers("agenda") });
  assert.deepStrictEqual(t.editor.getValue().split("\n"), [
    "## Soon",
    "- [ ] Hugin 2.0",
    "\t- [ ] Testa Claude Work",
    "\t- [ ] Föredrag `2026-12-03`",
    "- [ ] Annat",
  ]);
  journal = t.files["journal/journal.md"].split("\n");
  assert.deepStrictEqual(journal.slice(6, 12), [
    "- [x] Bastu",
    "- [ ] Hugin 2.0 (27/11)",
    "\t- [ ] Designa",
    "\t- [ ] Föredrag",
    "\t\t- [ ] Skriv utkast",
    "\t\t\t- [ ] Disposition",
  ]);

  // Parents the agenda lacks come as a new block; a ticked parent there is unticked.
  const AGENDA_TICKED = JOURNAL.replace("- [ ] Hugin 2.0 (27/11)", "- [x] Hugin 2.0");
  t = makeApp({ "gtd.md": NESTED, "journal/journal.md": AGENDA_TICKED }, "gtd.md", 2);
  await schedule({ app: t.app, quickAddApi: answers("agenda") });
  journal = t.files["journal/journal.md"].split("\n");
  assert.deepStrictEqual(journal.slice(7, 10), [
    "- [ ] Hugin 2.0",
    "\t- [ ] Designa",
    "\t- [ ] Testa Claude Work",
  ]);
  t = makeApp({ "gtd.md": NESTED.replace("Hugin 2.0", "Annat projekt"), "journal/journal.md": JOURNAL }, "gtd.md", 2);
  await schedule({ app: t.app, quickAddApi: answers("agenda") });
  journal = t.files["journal/journal.md"].split("\n");
  assert.deepStrictEqual(journal.slice(6, 10), [
    "- [x] Bastu",
    "- [ ] Annat projekt",
    "\t- [ ] Testa Claude Work",
    "- [ ] Hugin 2.0 (27/11)",
  ]);

  // From the journal a sub-item goes back under its parent in gtd.md, dated.
  t = makeApp({ "gtd.md": NESTED, "journal/journal.md": JOURNAL }, "journal/journal.md", 8);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-02") });
  assert.ok(!t.editor.getValue().includes("Designa"));
  assert.ok(t.editor.getValue().includes("- [ ] Hugin 2.0 (27/11)"));
  assert.deepStrictEqual(t.files["gtd.md"].split("\n").slice(1, 8), [
    "- [ ] Hugin 2.0",
    "\t- [ ] Testa Claude Work",
    "\t- [ ] Föredrag `2026-12-03`",
    "\t\t- [ ] Skriv utkast `2026-12-01`",
    "\t\t\t- [ ] Disposition",
    "\t- [ ] Designa `2026-12-02`",
    "- [ ] Annat",
  ]);
  assert.ok(globalThis.lastNotice.startsWith("Moved back under Hugin 2.0"), globalThis.lastNotice);

  // Without its parent in gtd.md it goes to the top of Soon, as a line of its own.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "journal/journal.md", 8);
  await schedule({ app: t.app, quickAddApi: answers("soon") });
  assert.strictEqual(t.files["gtd.md"].split("\n")[6], "- [ ] Designa");

  console.log("macros ok");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
