// Shared helpers for the QuickAdd macros that move task lines between gtd.md
// and the journal. Pure text functions, no Obsidian or Node APIs, so the
// macros that use them also run on mobile. Each macro loads this file through
// the vault (there is no `require` for a sibling script on mobile), so it has
// to lie in the vault next to them: symlink it in with the macros.

const GTD_PATH = "gtd.md";
const JOURNAL_PATH = "journal/journal.md";
const SOON_HEADINGS = ["Soon"];
const INBOX_HEADINGS = ["Inkorg", "Inbox"];

const DATE_TOKEN = /\s*`\d{4}-\d{2}-\d{2}`/g;
const ORIGIN = /\s*\(\d{1,2}\/\d{1,2}\)/g;
// A research link and its status marker must stay last on the line.
const RESEARCH_TAIL = /(\s*\[\[[^\]]+\|Research\]\](?:\s*[🔄❓✅🛑]️?)?)\s*$/u;
const LIST_ITEM = /^[ \t]*-\s+\S/;
const ENTRY = /^##\s+<(\d{4}-\d{2}-\d{2})/;

const LABELS = {
  sv: {
    days: ["söndag", "måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag"],
    short: ["sön", "mån", "tis", "ons", "tor", "fre", "lör"],
    agenda: "Agendan",
    soon: "Soon, utan datum",
    twoWeeks: "Om två veckor",
    month: "Om en månad",
    custom: "Eget datum…",
    customPrompt: "Datum: 2026-12-24, 24/12, +10d, +3v, +2m eller fre",
    noLine: "Ställ markören på en punkt i listan.",
    wrongFile: "Fungerar i gtd.md och i journalen.",
    noSoon: "Hittar ingen rubrik ## Soon i gtd.md.",
    noAgenda: "Hittar ingen ### Agenda i journalens senaste dag.",
    badDate: "Förstod inte datumet: ",
    toAgenda: "Flyttad till agendan ",
    toSoon: "Flyttad överst i Soon",
    dated: "Datum satt: ",
  },
  en: {
    days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
    short: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    agenda: "The agenda",
    soon: "Soon, no date",
    twoWeeks: "In two weeks",
    month: "In a month",
    custom: "Other date…",
    customPrompt: "Date: 2026-12-24, 24/12, +10d, +3w, +2m or fri",
    noLine: "Put the cursor on a list item.",
    wrongFile: "Works in gtd.md and in the journal.",
    noSoon: "Found no ## Soon heading in gtd.md.",
    noAgenda: "Found no ### Agenda in the journal's latest day.",
    badDate: "Could not read the date: ",
    toAgenda: "Moved to the agenda ",
    toSoon: "Moved to the top of Soon",
    dated: "Date set: ",
  },
};

function language(gtdText) {
  return /^##\s+(Inkorg|Tillägg)\s*$/m.test(gtdText) ? "sv" : "en";
}

function indentOf(line) {
  return line.match(/^[ \t]*/)[0];
}

// The list item at `index` with everything indented deeper under it.
// Returns { start, end } with `end` exclusive, or null when it is no list item.
function blockAt(lines, index) {
  if (index < 0 || index >= lines.length || !LIST_ITEM.test(lines[index])) return null;
  const depth = indentOf(lines[index]).length;
  let end = index + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (!line.trim() || indentOf(line).length <= depth) break;
    end += 1;
  }
  return { start: index, end };
}

// The block's lines moved out to the top level.
function dedent(blockLines) {
  const prefix = indentOf(blockLines[0]);
  return blockLines.map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : line.trimStart()));
}

function headingIndex(lines, names) {
  return lines.findIndex((line) => {
    const match = line.match(/^##\s+(.+?)\s*$/);
    return match && names.includes(match[1]);
  });
}

// The `##` heading the line at `index` stands under, or "".
function sectionOf(lines, index) {
  for (let i = index; i >= 0; i -= 1) {
    const match = lines[i].match(/^##\s+(.+?)\s*$/);
    if (match) return match[1];
  }
  return "";
}

function withoutDate(line) {
  return line.replace(DATE_TOKEN, "");
}

function withoutOrigin(line) {
  return line.replace(ORIGIN, "");
}

// The line with `iso` as its only date, before a research link if it has one.
function withDate(line, iso) {
  const bare = withoutDate(line).replace(/\s+$/, "");
  const tail = bare.match(RESEARCH_TAIL);
  if (tail) return `${bare.slice(0, tail.index).replace(/\s+$/, "")} \`${iso}\`${tail[1]}`;
  return `${bare} \`${iso}\``;
}

function insertAfterHeading(lines, headingAt, blockLines) {
  return [...lines.slice(0, headingAt + 1), ...blockLines, ...lines.slice(headingAt + 1)];
}

// gtd.md text with the block first under ## Soon, or null when there is no such heading.
function addToSoon(text, blockLines) {
  const lines = text.split("\n");
  const at = headingIndex(lines, SOON_HEADINGS);
  if (at < 0) return null;
  return insertAfterHeading(lines, at, blockLines).join("\n");
}

function latestAgendaDate(journalText) {
  for (const line of journalText.split("\n")) {
    const match = line.match(ENTRY);
    if (match) return match[1];
  }
  return null;
}

// Journal text with the block in the latest day's agenda, or null when that
// day has no agenda. On a day that is under way the block goes right after
// the last ticked item, which is where the day has got to. On a day with
// nothing ticked it goes last, so several scheduled lines keep their order.
function addToAgenda(journalText, blockLines) {
  const lines = journalText.split("\n");
  const entryAt = lines.findIndex((line) => ENTRY.test(line));
  if (entryAt < 0) return null;
  let agendaAt = -1;
  for (let i = entryAt + 1; i < lines.length && !/^##\s/.test(lines[i]); i += 1) {
    if (/^###\s+Agenda\b/.test(lines[i])) {
      agendaAt = i;
      break;
    }
  }
  if (agendaAt < 0) return null;
  let end = agendaAt + 1;
  while (end < lines.length && !/^#{1,6}\s/.test(lines[end])) end += 1;
  let last = end - 1;
  while (last > agendaAt && !lines[last].trim()) last -= 1;

  let insertAt = last + 1;
  for (let i = last; i > agendaAt; i -= 1) {
    if (/^-\s+\[[xX]\]\s/.test(lines[i])) {
      insertAt = blockAt(lines, i).end;
      break;
    }
  }
  return [...lines.slice(0, insertAt), ...blockLines, ...lines.slice(insertAt)].join("\n");
}

function parseIso(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function toIso(day) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

function addDays(day, n) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + n);
}

function shortLabel(day, labels) {
  return `${labels.short[day.getDay()]} ${day.getDate()}/${day.getMonth() + 1}`;
}

// A typed date resolved against `from` (a Date): ISO, D/M (next time it comes),
// +Nd / +Nw (or v) / +Nm, or the start of a weekday name in either language
// (the next such day after `from`). Returns an ISO string or null.
function resolveDate(input, from) {
  const text = input.trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const day = parseIso(text);
    return toIso(day) === text ? text : null;
  }
  let match = text.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (match) {
    const [d, m] = [Number(match[1]), Number(match[2])];
    let day = new Date(from.getFullYear(), m - 1, d);
    if (day.getMonth() !== m - 1) return null;
    if (day <= from) day = new Date(from.getFullYear() + 1, m - 1, d);
    return toIso(day);
  }
  match = text.match(/^\+\s*(\d+)\s*([dvwm])$/);
  if (match) {
    const n = Number(match[1]);
    if (match[2] === "d") return toIso(addDays(from, n));
    if (match[2] === "m") return toIso(new Date(from.getFullYear(), from.getMonth() + n, from.getDate()));
    return toIso(addDays(from, 7 * n));
  }
  if (text.length >= 2) {
    for (const lang of Object.values(LABELS)) {
      const index = lang.days.findIndex((name) => name.toLowerCase().startsWith(text));
      if (index >= 0) {
        const ahead = (index - from.getDay() + 7) % 7 || 7;
        return toIso(addDays(from, ahead));
      }
    }
  }
  return null;
}

module.exports = {
  GTD_PATH,
  JOURNAL_PATH,
  SOON_HEADINGS,
  INBOX_HEADINGS,
  LABELS,
  language,
  blockAt,
  dedent,
  headingIndex,
  sectionOf,
  withDate,
  withoutDate,
  withoutOrigin,
  addToSoon,
  latestAgendaDate,
  addToAgenda,
  parseIso,
  toIso,
  addDays,
  shortLabel,
  resolveDate,
};
