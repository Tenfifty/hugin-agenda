// QuickAdd macro: write `hugin-agenda --week` to a note and open it.
//
// The overview covers seven days: Monday to Sunday when run on a Sunday,
// otherwise today and six days on. The note is overwritten each time and is
// only as fresh as the last run. Desktop only (it runs hugin-agenda).
//
// Install: symlink into the QuickAdd scripts folder, make a Macro choice
// that runs it, and bind a hotkey or run it from the command palette.

const { promisify } = require("util");
const { execFile } = require("child_process");
const execFileAsync = promisify(execFile);

const HUGIN = "hugin-agenda";
const WEEK_NOTE = "_hugin/veckan.md";

module.exports = async ({ app }) => {
  const args = ["--week"];
  if (new Date().getDay() !== 0) args.push("--today");
  let stdout;
  try {
    ({ stdout } = await execFileAsync(HUGIN, args, { timeout: 120000 }));
  } catch (error) {
    const message = error.stderr?.trim() || error.message || String(error);
    new globalThis.Notice(`hugin-agenda --week: ${message}`, 8000);
    return;
  }

  let file = app.vault.getAbstractFileByPath(WEEK_NOTE);
  if (file) await app.vault.modify(file, stdout);
  else file = await app.vault.create(WEEK_NOTE, stdout);

  const open = app.workspace
    .getLeavesOfType("markdown")
    .find((leaf) => leaf.view?.file?.path === WEEK_NOTE);
  if (open) app.workspace.setActiveLeaf(open, { focus: true });
  else await app.workspace.getLeaf("tab").openFile(file);
};
