// Shared helpers for the QuickAdd macros that move task lines between gtd.md
// and the journal. Pure text functions, no Obsidian or Node APIs, so the
// macros that use them also run on mobile. Each macro loads this file through
// the vault (there is no `require` for a sibling script on mobile), so it has
// to lie in the vault next to them: symlink it in with the macros.

const GTD_PATH = "gtd.md";
const JOURNAL_PATH = "journal/journal.md";
const SOON_HEADINGS = ["Soon"];
const INBOX_HEADINGS = ["Inkorg", "Inbox"];
const OVERLAY_HEADINGS = ["Tillägg", "Additions"];
// Sections whose lines stay put: the inbox is the user's to sort, and the
// overlay sections hold rules for hugin-agenda.
const FIXED_HEADINGS = [...INBOX_HEADINGS, ...OVERLAY_HEADINGS, "Borttagningar", "Removals"];
// Every top-level block with a date somewhere in it, sorted by its earliest date.
const SCHEDULED_HEADINGS = ["Tidssatt", "Scheduled"];
// Dated blocks the user keeps apart, far ahead. The macros never move a block
// from here to Tidssatt; they sort this section on its own.
const LATER_SCHEDULED_HEADINGS = ["Tidssatt senare", "Scheduled later"];
// The agenda templates, as hugin-agenda names them: agenda_<name>.md.
const TEMPLATE_NAME = /^agenda_.+\.md$/;

const DATE_TOKEN = /\s*`\d{4}-\d{2}-\d{2}`/g;
const ORIGIN = /\s*\(\d{1,2}\/\d{1,2}\)/g;
// A research link and its status marker must stay last on the line.
const RESEARCH_TAIL = /(\s*\[\[[^\]]+\|Research\]\](?:\s*[🔄❓✅🛑]️?)?)\s*$/u;
const BACKTICK_TOKEN = /\s*`[^`]*`/g;
const ISO_TOKEN = /`\d{4}-\d{2}-\d{2}`/;
const RULE_TOKEN = /`\{[^`]*\}`/;
const CHECKBOX = /^[ \t]*-\s+\[[ xX]\]\s+\S/;
const OPEN_TOP_ITEM = /^-\s+\[ \]\s+\S/;
// What gets appended to a routine line to note how it went: "+23m", "2", "(kort)".
const ANNOTATION = /^[+\d(]/;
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
    toScheduled: "Flyttad till Tidssatt",
    toParent: "Flyttad tillbaka under ",
    dated: "Datum satt: ",
    scheduledHeading: "Tidssatt",
    calendarNone: "Agendan har redan kalenderns bokningar",
    calendarAdded: "Från kalendern: ",
    calendarMoved: "Ny tid: ",
    calendarOld: "Senaste agendan gäller ",
    calendarNoAgenda: "Hittar ingen ### Agenda i journalens senaste dag.",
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
    toScheduled: "Moved to Scheduled",
    toParent: "Moved back under ",
    dated: "Date set: ",
    scheduledHeading: "Scheduled",
    calendarNone: "The agenda already has the calendar's events",
    calendarAdded: "From the calendar: ",
    calendarMoved: "New time: ",
    calendarOld: "The latest agenda is for ",
    calendarNoAgenda: "Found no ### Agenda in the journal's latest day.",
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

function widthOf(line) {
  return indentOf(line).replace(/\t/g, "    ").length;
}

// Indexes of the list items that the line at `index` stands under, outermost first.
function ancestorsOf(lines, index) {
  const out = [];
  let width = widthOf(lines[index]);
  for (let i = index - 1; i >= 0 && width > 0; i -= 1) {
    const line = lines[i];
    if (!line.trim() || /^#/.test(line)) break;
    if (!LIST_ITEM.test(line)) continue;
    const w = widthOf(line);
    if (w < width) {
      out.unshift(i);
      width = w;
    }
  }
  return out;
}

// A parent line carried along as structure: no indent, date, origin date or
// time, and unticked, since something under it is still to do.
function structureLine(line) {
  return withoutOrigin(withoutDate(line))
    .replace(/\s*\*\s*~\{[^}]*\}\s*\*/g, "")
    .replace(/^[ \t]*(-\s+)\[[xX]\]/, "$1[ ]")
    .replace(/^[ \t]+/, "")
    .replace(/\s+$/, "");
}

function untick(line) {
  return line.replace(/^([ \t]*-\s+)\[[xX]\]/, "$1[ ]");
}

// `block` (dedented lines) put under the chain `path` (structure lines,
// outermost first) within lines [from, to). The chain is followed from a
// top-level item with the same text as far as it matches; the rest of it is
// written out. The parents it goes under are unticked. Returns the new lines,
// or null when no top-level item matches the top of the chain.
function insertUnder(lines, from, to, path, block) {
  const same = (i, text) => LIST_ITEM.test(lines[i]) && normalize(lines[i]) === normalize(text);
  let at = -1;
  for (let i = from; i < to; i += 1) {
    if (widthOf(lines[i]) === 0 && same(i, path[0])) {
      at = i;
      break;
    }
  }
  if (at < 0) return null;
  const chain = [at];
  let k = 1;
  for (; k < path.length; k += 1) {
    const { end } = blockAt(lines, at);
    let next = -1;
    for (let i = at + 1; i < end; i += 1) {
      const above = ancestorsOf(lines, i);
      if (above[above.length - 1] === at && same(i, path[k])) {
        next = i;
        break;
      }
    }
    if (next < 0) break;
    at = next;
    chain.push(at);
  }
  const prefix = indentOf(lines[at]);
  const rest = path.slice(k).map((line, n) => prefix + "\t".repeat(n + 1) + line);
  const deeper = prefix + "\t".repeat(path.length - k + 1);
  const added = [...rest, ...block.map((line) => deeper + line)];
  const out = [...lines];
  for (const i of chain) out[i] = untick(out[i]);
  const end = blockAt(out, at).end;
  return [...out.slice(0, end), ...added, ...out.slice(end)];
}

// The chain written out as a new block: the parents, then the block under them.
function nested(path, block) {
  return [
    ...path.map((line, n) => "\t".repeat(n) + line),
    ...block.map((line) => "\t".repeat(path.length) + line),
  ];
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

// The text of a line for comparing an agenda line with its source: no
// checkbox, no backtick token (date or rule), no origin date.
function normalize(line) {
  return line
    .replace(/^[ \t]*-\s+(\[[ xX]\]\s+)?/, "")
    .replace(BACKTICK_TOKEN, "")
    .replace(ORIGIN, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Normalized texts of the routine lines: every checkbox line in the agenda
// templates, and the rule-driven lines under ## Tillägg in gtd.md. A line
// there with only a date is a task of its own, not a routine.
function routineTexts(gtdText, templateTexts) {
  const out = new Set();
  for (const text of templateTexts) {
    for (const line of text.split("\n")) if (CHECKBOX.test(line)) out.add(normalize(line));
  }
  const lines = gtdText.split("\n");
  const start = headingIndex(lines, OVERLAY_HEADINGS);
  if (start < 0) return out;
  let named = false;
  for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i += 1) {
    if (/^###\s/.test(lines[i])) named = true;
    else if (CHECKBOX.test(lines[i])) {
      const datedOnly = ISO_TOKEN.test(lines[i]) && !RULE_TOKEN.test(lines[i]);
      if (named || !datedOnly) out.add(normalize(lines[i]));
    }
  }
  return out;
}

// A routine still counts when a note was appended to it ("Städa, 30m +23m").
function isRoutine(line, routines) {
  const text = normalize(line);
  if (routines.has(text)) return true;
  for (const routine of routines) {
    if (text.startsWith(routine + " ") && ANNOTATION.test(text.slice(routine.length + 1))) return true;
  }
  return false;
}

// Journal text with the block in the latest day's agenda, or null when that
// day has no agenda. The block goes above the first unticked item that is not
// a routine (`routines` from routineTexts), so it is the next thing of the
// user's own to do. When everything left is routines, it goes right after the
// last ticked item, which is where the day has got to, or first in an agenda
// with nothing ticked.
function addToAgenda(journalText, blockLines, routines = new Set()) {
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

  let insertAt = -1;
  for (let i = agendaAt + 1; i < end; i += 1) {
    if (OPEN_TOP_ITEM.test(lines[i]) && !isRoutine(lines[i], routines)) {
      insertAt = i;
      break;
    }
  }
  if (insertAt < 0) {
    insertAt = agendaAt + 1;
    for (let i = end - 1; i > agendaAt; i -= 1) {
      if (/^-\s+\[[xX]\]\s/.test(lines[i])) {
        insertAt = blockAt(lines, i).end;
        break;
      }
    }
  }
  return [...lines.slice(0, insertAt), ...blockLines, ...lines.slice(insertAt)].join("\n");
}

// The latest day's agenda as [first line, end) in `lines`, or null.
function agendaRange(lines) {
  const entryAt = lines.findIndex((line) => ENTRY.test(line));
  if (entryAt < 0) return null;
  for (let i = entryAt + 1; i < lines.length && !/^##\s/.test(lines[i]); i += 1) {
    if (/^###\s+Agenda\b/.test(lines[i])) {
      let end = i + 1;
      while (end < lines.length && !/^#{1,6}\s/.test(lines[end])) end += 1;
      return { start: i + 1, end };
    }
  }
  return null;
}

// Journal text with the block in the latest day's agenda under its parents
// (`path`, structure lines): under the same parents if the agenda has them,
// otherwise as a new block with them, placed as addToAgenda places one.
// Null when that day has no agenda.
function addToAgendaUnder(journalText, path, blockLines, routines = new Set()) {
  if (!path.length) return addToAgenda(journalText, blockLines, routines);
  const lines = journalText.split("\n");
  const range = agendaRange(lines);
  if (!range) return null;
  const merged = insertUnder(lines, range.start, range.end, path, blockLines);
  if (merged) return merged.join("\n");
  return addToAgenda(journalText, nested(path, blockLines), routines);
}

// gtd.md text with the block back under its parents if gtd.md has the top
// one, otherwise first under ## Soon, and then settled (see settle). Null when
// there is no Soon either.
function addToGtdUnder(text, path, blockLines) {
  let lines = text.split("\n");
  let top = -1;
  if (path.length) {
    const merged = insertUnder(lines, 0, lines.length, path, blockLines);
    if (merged) {
      lines = merged;
      top = lines.findIndex((line) => widthOf(line) === 0 && LIST_ITEM.test(line) && normalize(line) === normalize(path[0]));
    }
  }
  if (top < 0) {
    const soon = addToSoon(lines.join("\n"), blockLines);
    if (soon === null) return null;
    lines = soon.split("\n");
    top = headingIndex(lines, SOON_HEADINGS) + 1;
  }
  return settle(lines, top).lines.join("\n");
}

// The `##` heading line the line at `index` stands under, or -1.
function sectionStart(lines, index) {
  for (let i = index; i >= 0; i -= 1) if (/^##\s/.test(lines[i])) return i;
  return -1;
}

// The end (exclusive) of the section whose heading is at `start`: the next
// heading of level 1 or 2.
function sectionEnd(lines, start) {
  let end = start + 1;
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end += 1;
  return end;
}

// The block of a top-level item: everything up to the next top-level item or
// heading, so text and blank lines between items go with the item above.
function topBlockEnd(lines, start, limit) {
  let end = start + 1;
  while (end < limit && !(widthOf(lines[end]) === 0 && LIST_ITEM.test(lines[end])) && !/^#/.test(lines[end])) end += 1;
  return end;
}

// The dates on the block's checkbox lines, sorted: { open, all }.
function blockDates(blockLines) {
  const open = [];
  const all = [];
  for (const line of blockLines) {
    if (!CHECKBOX.test(line)) continue;
    const dates = (line.match(/`\d{4}-\d{2}-\d{2}`/g) || []).map((d) => d.slice(1, -1));
    all.push(...dates);
    if (/^[ \t]*-\s+\[ \]/.test(line)) open.push(...dates);
  }
  return { open: open.sort(), all: all.sort() };
}

// The sort key of a block: its earliest date on an unticked line, else on any
// line, else none ("~", after every date).
function blockKey(blockLines) {
  const { open, all } = blockDates(blockLines);
  return open[0] ?? all[0] ?? "~";
}

// Whether the block has something left to do on a date: an unticked dated line.
function isDated(blockLines) {
  return blockDates(blockLines).open.length > 0;
}

// Rearranges gtd.md lines around the top-level block that the line at `at`
// belongs to, so that the dated blocks live in ## Tidssatt (## Scheduled),
// sorted by their earliest date:
//   - a block with a date outside that section moves there; the section is
//     created directly above ## Soon when it is missing;
//   - a block in that section with no date left on an unticked line moves to
//     the top of Soon;
//   - a dated block in ## Tidssatt senare (## Scheduled later) stays there,
//     and that section is the one sorted;
//   - the section is sorted, stable, so blocks on the same day keep their
//     order and the block that was moved or re-dated comes last of its day.
// Blocks in the inbox and in the overlay sections are left alone. Returns
// { lines, from }, where from[i] is the index in `lines` of new line i, or -1
// for a line that was added (the heading).
function settle(lines, at) {
  const identity = { lines, from: lines.map((_, i) => i) };
  if (at < 0 || at >= lines.length || !LIST_ITEM.test(lines[at])) return identity;
  const top = widthOf(lines[at]) === 0 ? at : ancestorsOf(lines, at)[0];
  if (top === undefined || widthOf(lines[top]) !== 0) return identity;
  const section = sectionOf(lines, top);
  if (FIXED_HEADINGS.includes(section)) return identity;

  // Work on indexes, so the caller can follow a line to where it went.
  const text = (i) => (i < 0 ? `## ${LABELS[language(lines.join("\n"))].scheduledHeading}` : lines[i]);
  let order = lines.map((_, i) => i);
  const view = () => order.map(text);

  const startSec = sectionStart(lines, top);
  // Blank lines after the block stay where they are.
  let end = topBlockEnd(lines, top, startSec < 0 ? lines.length : sectionEnd(lines, startSec));
  while (end > top + 1 && !lines[end - 1].trim()) end -= 1;
  const block = order.slice(top, end);
  const dated = isDated(block.map(text));
  const inLater = LATER_SCHEDULED_HEADINGS.includes(section);
  const inScheduled = inLater || SCHEDULED_HEADINGS.includes(section);
  // The section the block lives in when dated: the one it is in, if dated.
  const home = inLater ? LATER_SCHEDULED_HEADINGS : SCHEDULED_HEADINGS;
  const scheduledAt = () => headingIndex(view(), home);

  if (!dated && !inScheduled) return identity;
  if (!dated && headingIndex(lines, SOON_HEADINGS) < 0) return identity;
  order = [...order.slice(0, top), ...order.slice(end)];
  if (dated) {
    // Last in the section, so the sort puts it after the blocks of its day.
    let heading = scheduledAt();
    if (heading < 0) {
      const soon = headingIndex(view(), SOON_HEADINGS);
      heading = soon >= 0 ? soon : order.length;
      order.splice(heading, 0, -1);
    }
    const current = view();
    let at = sectionEnd(current, heading);
    while (at > heading + 1 && !current[at - 1].trim()) at -= 1;
    order.splice(at, 0, ...block);
  } else {
    order.splice(headingIndex(view(), SOON_HEADINGS) + 1, 0, ...block);
  }

  const heading = scheduledAt();
  const lines2 = view();
  const limit = sectionEnd(lines2, heading);
  let first = heading + 1;
  while (first < limit && !(widthOf(lines2[first]) === 0 && LIST_ITEM.test(lines2[first]))) first += 1;
  // Blank lines at the end of the section stay at its end.
  let last = limit;
  while (last > first && !lines2[last - 1].trim()) last -= 1;
  const blocks = [];
  for (let i = first; i < last; ) {
    const stop = topBlockEnd(lines2, i, last);
    blocks.push({ key: blockKey(lines2.slice(i, stop)), part: order.slice(i, stop) });
    i = stop;
  }
  blocks.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  order = [...order.slice(0, first), ...blocks.flatMap((b) => b.part), ...order.slice(last)];
  return { lines: view(), from: order };
}

// A time in an agenda line, as the agenda writes it: *{09:00 - 09:30}* for a
// calendar event, *~{14:20}* for a time set by hand or by a template.
const TIME_MARKER = /\*\s*~?\{\s*(\d{1,2}):(\d{2})(?:\s*-\s*\d{1,2}:\d{2})?\s*\}\s*\*/;

function minutesOf(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

// The start of a line's time marker in minutes after midnight, or null.
function lineStart(line) {
  const match = line.match(TIME_MARKER);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

// The title of an agenda line: the text before its time marker.
function lineTitle(line) {
  const at = line.search(TIME_MARKER);
  return (at < 0 ? line : line.slice(0, at))
    .replace(/^[ \t]*-\s+(\[[ xX]\]\s+)?/, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Journal text with the calendar events (from `hugin-agenda --events`) that
// the latest day's agenda lacks, or null when that day has no agenda.
// `nowMinutes` leaves out the events that start before it; null takes them
// all. All-day events are left out.
//   - An event is there when a line in the agenda has its title and start.
//   - An event whose title is on one unticked line with another time, and on
//     no other event that day, has been moved: that line, with what is under
//     it, gets the new time and moves.
//   - A new or moved event goes before the first top-level line with a time
//     marker that starts later, or after the last one with a time if none
//     does, or first in an agenda with no times.
// Returns { text, added, moved } with the titles.
function addEvents(journalText, events, nowMinutes = null) {
  let lines = journalText.split("\n");
  if (!agendaRange(lines)) return null;
  const added = [];
  const moved = [];
  const titles = events.map((e) => e.title.replace(/\s+/g, " ").trim());
  const wanted = events
    .map((e, i) => ({ ...e, title: titles[i], at: minutesOf(e.start) }))
    .filter((e) => !e.all_day && (nowMinutes === null || e.at >= nowMinutes))
    .sort((a, b) => a.at - b.at);

  for (const event of wanted) {
    const range = agendaRange(lines);
    const same = [];
    for (let i = range.start; i < range.end; i += 1) {
      if (LIST_ITEM.test(lines[i]) && lineTitle(lines[i]) === event.title) same.push(i);
    }
    if (same.some((i) => lineStart(lines[i]) === event.at)) continue;

    let block = [event.line];
    const unique = titles.filter((t) => t === event.title).length === 1;
    const old = same.filter((i) => lineStart(lines[i]) !== null);
    if (unique && old.length === 1 && /^[ \t]*-\s+\[ \]/.test(lines[old[0]])) {
      const { start, end } = blockAt(lines, old[0]);
      block = [event.line, ...dedent(lines.slice(start, end)).slice(1)];
      lines = [...lines.slice(0, start), ...lines.slice(end)];
      moved.push(event.title);
    } else {
      added.push(event.title);
    }

    const { start, end } = agendaRange(lines);
    let insertAt = -1;
    let lastTimed = -1;
    for (let i = start; i < end; i += 1) {
      if (widthOf(lines[i]) !== 0 || !LIST_ITEM.test(lines[i])) continue;
      const at = lineStart(lines[i]);
      if (at === null) continue;
      if (at > event.at) {
        insertAt = i;
        break;
      }
      lastTimed = i;
    }
    if (insertAt < 0) insertAt = lastTimed >= 0 ? blockAt(lines, lastTimed).end : start;
    lines = [...lines.slice(0, insertAt), ...block, ...lines.slice(insertAt)];
  }
  return { text: lines.join("\n"), added, moved };
}

// The span that differs between two versions of a file's lines:
// { start, oldEnd, newEnd }, so that old[start, oldEnd) became new[start, newEnd).
function changedRange(oldLines, newLines) {
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start += 1;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return { start, oldEnd, newEnd };
}

// Where old line `old` is in a settled result, or -1.
function followLine(from, old) {
  return from.indexOf(old);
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
  SCHEDULED_HEADINGS,
  LATER_SCHEDULED_HEADINGS,
  TEMPLATE_NAME,
  LABELS,
  language,
  blockAt,
  ancestorsOf,
  structureLine,
  insertUnder,
  addToAgendaUnder,
  addToGtdUnder,
  settle,
  followLine,
  changedRange,
  addEvents,
  isDated,
  dedent,
  headingIndex,
  sectionOf,
  withDate,
  withoutDate,
  withoutOrigin,
  addToSoon,
  latestAgendaDate,
  normalize,
  routineTexts,
  isRoutine,
  addToAgenda,
  parseIso,
  toIso,
  addDays,
  shortLabel,
  resolveDate,
};
