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

  // A day from the inbox: dated, and into a new ## Tidssatt right above Soon.
  // The cursor stays in the inbox, on the line that followed.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 4);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-03") });
  lines = t.editor.getValue().split("\n");
  assert.deepStrictEqual(lines.slice(3, 8), [
    "\t- [ ] Kapitel 1",
    "## Tidssatt",
    "- [ ] Fråga Kim om budget [[summary-1|möte 19/11]] `2026-12-03`",
    "## Soon",
    "- [ ] Kontakta Robin",
  ]);
  assert.strictEqual(t.files["journal/journal.md"], JOURNAL);
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 2);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-03") });
  lines = t.editor.getValue().split("\n");
  assert.strictEqual(lines[t.editor.getCursor().line], "- [ ] Fråga Kim om budget [[summary-1|möte 19/11]]");
  assert.strictEqual(lines[t.editor.getCursor().line - 1], "## Inkorg");

  // A day on a line in Soon: the line moves to Tidssatt and the cursor to the
  // line that followed it. Lines dated by hand elsewhere stay where they are.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 6);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-05") });
  lines = t.editor.getValue().split("\n");
  assert.deepStrictEqual(lines.slice(5, 10), [
    "## Tidssatt",
    "- [ ] Kontakta Robin `2026-12-05`",
    "## Soon",
    "- [ ] Hugin-föredrag `2026-12-03`",
    "## Later",
  ]);
  assert.strictEqual(lines[t.editor.getCursor().line], "- [ ] Hugin-föredrag `2026-12-03`");

  // A new date replaces the old.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 7);
  await schedule({ app: t.app, quickAddApi: answers("custom", "fre") });
  lines = t.editor.getValue().split("\n");
  assert.strictEqual(lines[6], "- [ ] Hugin-föredrag `2026-12-04`");
  assert.strictEqual(lines.length, GTD.split("\n").length + 1);

  // Into an existing Tidssatt at its place by date; a new date re-sorts.
  const SCHEDULED = [
    "## Inkorg",
    "- [ ] Förslag `2026-12-04` [[summary-2|möte]]",
    "## Tidssatt",
    "- [ ] Ett `2026-12-02`",
    "- [ ] Bok",
    "\t- [x] Läst `2026-11-30`",
    "\t- [ ] Recension `2026-12-06`",
    "- [ ] Tre `2026-12-08`",
    "",
    "## Soon",
    "- [ ] Kontakta Robin",
    "- [ ] Projekt",
    "\t- [ ] Steg ett",
    "\t\t- [ ] Detalj",
    "## Tillägg",
    "- [ ] Ring VVS `2026-11-29`",
  ].join("\n");
  t = makeApp({ "gtd.md": SCHEDULED, "journal/journal.md": JOURNAL }, "gtd.md", 10);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-07") });
  assert.deepStrictEqual(t.editor.getValue().split("\n").slice(2, 12), [
    "## Tidssatt",
    "- [ ] Ett `2026-12-02`",
    "- [ ] Bok",
    "\t- [x] Läst `2026-11-30`",
    "\t- [ ] Recension `2026-12-06`",
    "- [ ] Kontakta Robin `2026-12-07`",
    "- [ ] Tre `2026-12-08`",
    "",
    "## Soon",
    "- [ ] Projekt",
  ]);
  // Re-dating a line in Tidssatt moves it; a ticked date does not count while an open one is left.
  t = makeApp({ "gtd.md": SCHEDULED, "journal/journal.md": JOURNAL }, "gtd.md", 3);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-09") });
  assert.deepStrictEqual(t.editor.getValue().split("\n").slice(2, 9), [
    "## Tidssatt",
    "- [ ] Bok",
    "\t- [x] Läst `2026-11-30`",
    "\t- [ ] Recension `2026-12-06`",
    "- [ ] Tre `2026-12-08`",
    "- [ ] Ett `2026-12-09`",
    "",
  ]);
  // A date deep in a block takes the whole block along, sorted by that date.
  t = makeApp({ "gtd.md": SCHEDULED, "journal/journal.md": JOURNAL }, "gtd.md", 13);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-01") });
  assert.deepStrictEqual(t.editor.getValue().split("\n").slice(2, 7), [
    "## Tidssatt",
    "- [ ] Projekt",
    "\t- [ ] Steg ett",
    "\t\t- [ ] Detalj `2026-12-01`",
    "- [ ] Ett `2026-12-02`",
  ]);
  // A line in the overlay sections keeps its place: the rules there are hugin-agenda's.
  t = makeApp({ "gtd.md": SCHEDULED, "journal/journal.md": JOURNAL }, "gtd.md", 15);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-10") });
  lines = t.editor.getValue().split("\n");
  assert.strictEqual(lines[15], "- [ ] Ring VVS `2026-12-10`");
  assert.strictEqual(lines.length, SCHEDULED.split("\n").length);
  // The last open date in a block goes to the agenda: the rest of the block
  // moves to the top of Soon.
  t = makeApp({ "gtd.md": SCHEDULED, "journal/journal.md": JOURNAL }, "gtd.md", 6);
  await schedule({ app: t.app, quickAddApi: answers("agenda") });
  assert.deepStrictEqual(t.editor.getValue().split("\n").slice(2, 10), [
    "## Tidssatt",
    "- [ ] Ett `2026-12-02`",
    "- [ ] Tre `2026-12-08`",
    "",
    "## Soon",
    "- [ ] Bok",
    "\t- [x] Läst `2026-11-30`",
    "- [ ] Kontakta Robin",
  ]);
  // Alt+O on a dated inbox line: into Tidssatt, not Soon.
  t = makeApp({ "gtd.md": SCHEDULED, "journal/journal.md": JOURNAL }, "gtd.md", 1);
  await moveToSoon({ app: t.app });
  assert.deepStrictEqual(t.editor.getValue().split("\n").slice(0, 6), [
    "## Inkorg",
    "## Tidssatt",
    "- [ ] Ett `2026-12-02`",
    "- [ ] Förslag `2026-12-04` [[summary-2|möte]]",
    "- [ ] Bok",
    "\t- [x] Läst `2026-11-30`",
  ]);
  assert.strictEqual(globalThis.lastNotice, "Flyttad till Tidssatt");
  // From the journal with a date and no parents in gtd.md: into Tidssatt by date.
  t = makeApp({ "gtd.md": SCHEDULED, "journal/journal.md": JOURNAL }, "journal/journal.md", 9);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-03") });
  assert.deepStrictEqual(t.files["gtd.md"].split("\n").slice(3, 6), [
    "- [ ] Ett `2026-12-02`",
    "- [ ] Deo `2026-12-03`",
    "- [ ] Bok",
  ]);
  assert.strictEqual(globalThis.lastNotice, "Flyttad till Tidssatt, datum satt: 2026-12-03");

  // An unreadable typed date changes nothing.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "gtd.md", 6);
  await schedule({ app: t.app, quickAddApi: answers("custom", "blä") });
  assert.strictEqual(t.editor.getValue(), GTD);

  // From the journal: put off to a day. The block goes to Tidssatt, dated, without its origin date.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "journal/journal.md", 7);
  await schedule({ app: t.app, quickAddApi: answers((names) => {
    assert.strictEqual(names[0], "Soon, utan datum");
    return "2026-12-02";
  }) });
  assert.ok(!t.editor.getValue().includes("Hugin 2.0"));
  assert.ok(!t.editor.getValue().includes("Designa"));
  lines = t.files["gtd.md"].split("\n");
  assert.deepStrictEqual(lines.slice(5, 9), [
    "## Tidssatt",
    "- [ ] Hugin 2.0 `2026-12-02`",
    "\t- [ ] Designa",
    "## Soon",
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
  // A block with a date left that Alt+S touches settles in Scheduled (English: no Inkorg/Tillägg).
  assert.deepStrictEqual(t.editor.getValue().split("\n"), [
    "## Scheduled",
    "- [ ] Hugin 2.0",
    "\t- [ ] Testa Claude Work",
    "\t- [ ] Föredrag `2026-12-03`",
    "## Soon",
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
  assert.deepStrictEqual(t.files["gtd.md"].split("\n").slice(0, 9), [
    "## Scheduled",
    "- [ ] Hugin 2.0",
    "\t- [ ] Testa Claude Work",
    "\t- [ ] Föredrag `2026-12-03`",
    "\t\t- [ ] Skriv utkast `2026-12-01`",
    "\t\t\t- [ ] Disposition",
    "\t- [ ] Designa `2026-12-02`",
    "## Soon",
    "- [ ] Annat",
  ]);
  assert.ok(globalThis.lastNotice.startsWith("Moved back under Hugin 2.0"), globalThis.lastNotice);

  // Without its parent in gtd.md it goes to the top of Soon, as a line of its own.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": JOURNAL }, "journal/journal.md", 8);
  await schedule({ app: t.app, quickAddApi: answers("soon") });
  assert.strictEqual(t.files["gtd.md"].split("\n")[6], "- [ ] Designa");

  // Tidssatt senare: a block dated there stays and that section is sorted on its own.
  const LATER = [
    "## Tidssatt",
    "- [ ] Snart `2026-12-08`",
    "## Soon",
    "- [ ] Robin",
    "## Tidssatt senare",
    "- [ ] Resa `2027-01-02`",
    "- [ ] Skatt `2027-01-07`",
    "- [ ] Torrboll",
    "\t- [ ] Kolla `2027-02-20`",
    "## Later",
  ].join("\n");
  t = makeApp({ "gtd.md": LATER, "journal/journal.md": JOURNAL }, "gtd.md", 5);
  await schedule({ app: t.app, quickAddApi: answers("custom", "2027-03-01") });
  assert.deepStrictEqual(t.editor.getValue().split("\n").slice(4, 10), [
    "## Tidssatt senare",
    "- [ ] Skatt `2027-01-07`",
    "- [ ] Torrboll",
    "\t- [ ] Kolla `2027-02-20`",
    "- [ ] Resa `2027-03-01`",
    "## Later",
  ]);
  // Even a near date stays there; only an undated block leaves, for Soon.
  t = makeApp({ "gtd.md": LATER, "journal/journal.md": JOURNAL }, "gtd.md", 8);
  await schedule({ app: t.app, quickAddApi: answers("2026-12-01") });
  assert.deepStrictEqual(t.editor.getValue().split("\n").slice(4, 9), [
    "## Tidssatt senare",
    "- [ ] Torrboll",
    "\t- [ ] Kolla `2026-12-01`",
    "- [ ] Resa `2027-01-02`",
    "- [ ] Skatt `2027-01-07`",
  ]);
  t = makeApp({ "gtd.md": LATER, "journal/journal.md": JOURNAL }, "gtd.md", 8);
  await schedule({ app: t.app, quickAddApi: answers("agenda") });
  assert.deepStrictEqual(t.editor.getValue().split("\n").slice(2, 6), [
    "## Soon",
    "- [ ] Torrboll",
    "- [ ] Robin",
    "## Tidssatt senare",
  ]);
  // A dated line from elsewhere goes to plain Tidssatt, whatever its date.
  t = makeApp({ "gtd.md": LATER, "journal/journal.md": JOURNAL }, "gtd.md", 3);
  await schedule({ app: t.app, quickAddApi: answers("custom", "2027-06-01") });
  assert.deepStrictEqual(t.editor.getValue().split("\n").slice(0, 4), [
    "## Tidssatt",
    "- [ ] Snart `2026-12-08`",
    "- [ ] Robin `2027-06-01`",
    "## Soon",
  ]);

  // Calendar refresh: what the agenda lacks goes where its time says.
  const h = require(path.join(SCRIPTS, "gtd_lines.js"));
  const DAY = [
    "## <2026-11-29 Sun>",
    "### Agenda",
    "- [x] Rakning",
    "- [x] Veckomöte *{09:00 - 09:30}*",
    "- [ ] Kleer",
    "\t- [ ] Attestera",
    "- [ ] AKA *{12:15 - 13:00}*",
    "- [ ] Workshop *{13:00 - 16:00}*",
    "- [ ] Gå till tåg *~{14:20}*",
    "- [ ] Granska",
    "\t- [ ] Skriv outline",
    "- [ ] Flyttat möte *{15:00 - 15:30}*",
    "\t- [ ] Förbered",
    "- [ ] Läs",
    "",
    "## <2026-11-28 Sat>",
    "### Agenda",
    "- [ ] Äldre *{10:00 - 11:00}*",
  ].join("\n");
  const ev = (title, start, end, allDay = false) => ({
    title, start, end, all_day: allDay, line: `- [ ] ${title} *{${start} - ${end}}*`,
  });
  const EVENTS = [
    ev("Veckomöte", "09:00", "09:30"),
    ev("Tidigt", "08:00", "08:30"),
    ev("AKA", "12:15", "13:00"),
    ev("Utvecklingsmöte", "14:00", "15:00"),
    ev("Flyttat möte", "16:30", "17:00"),
    ev("Kväll", "19:00", "20:00"),
    ev("Ledig", "00:00", "23:59", true),
  ];
  let r = h.addEvents(DAY, EVENTS, 12 * 60);
  assert.deepStrictEqual(r.added, ["Utvecklingsmöte", "Kväll"]);
  assert.deepStrictEqual(r.moved, ["Flyttat möte"]);
  assert.deepStrictEqual(r.text.split("\n").slice(6, 17), [
    "- [ ] AKA *{12:15 - 13:00}*",
    "- [ ] Workshop *{13:00 - 16:00}*",
    "- [ ] Utvecklingsmöte *{14:00 - 15:00}*",
    "- [ ] Gå till tåg *~{14:20}*",
    "- [ ] Flyttat möte *{16:30 - 17:00}*",
    "\t- [ ] Förbered",
    "- [ ] Kväll *{19:00 - 20:00}*",
    "- [ ] Granska",
    "\t- [ ] Skriv outline",
    "- [ ] Läs",
    "",
  ]);
  assert.ok(r.text.endsWith("- [ ] Äldre *{10:00 - 11:00}*"));
  // Without a time of day (a later day's agenda) the early one comes too, first among the times.
  r = h.addEvents(DAY, [ev("Tidigt", "08:00", "08:30")]);
  assert.deepStrictEqual(r.text.split("\n").slice(2, 5), [
    "- [x] Rakning",
    "- [ ] Tidigt *{08:00 - 08:30}*",
    "- [x] Veckomöte *{09:00 - 09:30}*",
  ]);
  // Run twice, nothing more happens; a ticked line with an old time is left and the event added.
  r = h.addEvents(h.addEvents(DAY, EVENTS, 0).text, EVENTS, 0);
  assert.deepStrictEqual([r.added, r.moved], [[], []]);
  r = h.addEvents(DAY.replace("- [ ] Flyttat möte", "- [x] Flyttat möte"), [ev("Flyttat möte", "16:30", "17:00")], 0);
  assert.deepStrictEqual(r.added, ["Flyttat möte"]);
  // A title shared by two events is never taken as moved.
  r = h.addEvents(DAY, [ev("Flyttat möte", "16:30", "17:00"), ev("Flyttat möte", "18:00", "18:30")], 0);
  assert.deepStrictEqual(r.added, ["Flyttat möte", "Flyttat möte"]);
  // An agenda with no times: first in the agenda.
  r = h.addEvents("## <2026-11-29 Sun>\n### Agenda\n- [ ] Läs", [ev("Möte", "10:00", "11:00")], 0);
  assert.strictEqual(r.text, "## <2026-11-29 Sun>\n### Agenda\n- [ ] Möte *{10:00 - 11:00}*\n- [ ] Läs");
  assert.strictEqual(h.addEvents("## <2026-11-29 Sun>\nInget", [], 0), null);

  // The macro asks hugin-agenda for the latest agenda's day and edits the open journal.
  const childProcess = require("child_process");
  let called;
  childProcess.execFile = (cmd, args, opts, cb) => {
    called = [cmd, ...args];
    cb(null, { stdout: JSON.stringify([ev("Nytt", "18:00", "18:30")]), stderr: "" });
  };
  const refresh = require(path.join(SCRIPTS, "refresh_calendar.js"));
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": DAY }, "journal/journal.md", 0);
  await refresh({ app: t.app });
  assert.deepStrictEqual(called, ["hugin-agenda", "--events", "--date", "2026-11-29"]);
  assert.ok(t.editor.getValue().includes("- [ ] Flyttat möte *{15:00 - 15:30}*\n\t- [ ] Förbered\n- [ ] Nytt *{18:00 - 18:30}*"), t.editor.getValue());
  assert.strictEqual(globalThis.lastNotice, "Från kalendern: Nytt");
  // From another note it goes through the vault; an old agenda is left alone.
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": DAY }, "gtd.md", 0);
  await refresh({ app: t.app });
  assert.ok(t.files["journal/journal.md"].includes("Nytt *{18:00 - 18:30}*"));
  t = makeApp({ "gtd.md": GTD, "journal/journal.md": DAY.replace("2026-11-29", "2026-11-27") }, "gtd.md", 0);
  await refresh({ app: t.app });
  assert.strictEqual(globalThis.lastNotice, "Senaste agendan gäller 2026-11-27");

  console.log("macros ok");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
