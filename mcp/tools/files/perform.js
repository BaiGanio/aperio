import fs from "fs/promises";
import { basename, dirname, join, resolve } from "path";
import { expandTilde, gatedRead, gatedWrite, isWritePathAllowed, realpathSafe } from "../../../lib/routes/paths.js";
import { errText } from "../../../lib/handlers/toolText.js";
import { textOut } from "./helpers.js";

const kb = (bytes) => (bytes / 1024).toFixed(1);

export async function performWrite({ path: resolved, content, create_dirs = true, existedAtProposal = false }) {
  const mode = existedAtProposal ? "overwrite" : "create";
  const written = await gatedWrite(resolved, content, { mode, createDirs: create_dirs });
  if (!written.ok) return errText(`write_file failed: ${written.message}`);
  return textOut(written.created
    ? `✅ Created ${resolved} (${kb(written.bytes)} KB)`
    : `✅ Overwrote ${resolved} (${kb(written.bytes)} KB, was ${kb(written.sizeBefore)} KB)`);
}

export async function performAppend({ path: resolved, content }) {
  const before = await gatedRead(resolved);
  if (!before.ok) return errText(`append_file failed: ${before.message}`);
  const appended = await gatedWrite(resolved, content, { mode: "append" });
  if (!appended.ok) return errText(`append_file failed: ${appended.message}`);
  const was   = before.text.split("\n").length;
  const after = (before.text + content).split("\n");
  return textOut(`✅ Appended to ${resolved}\nWas ${was} lines → now ${after.length} lines\n\nLast 5 lines:\n${after.slice(-5).join("\n")}`);
}

export async function performEdit({ path: filePath, old_string, new_string, replace_all }) {
  const current = await gatedRead(filePath);
  if (!current.ok) return errText(`edit_file failed: ${current.message}`);
  const original = current.text;
  const occurrences = original.split(old_string).length - 1;
  if (occurrences === 0)
    return errText(`old_string not found in ${filePath} — the file changed since this edit was proposed. Re-read it and retry.`);
  if (!replace_all && occurrences > 1)
    return errText(`old_string matches ${occurrences} times in ${filePath} now — the file changed since this edit was proposed. Re-read it and retry with more context, or set replace_all: true.`);

  const updated = replace_all
    ? original.split(old_string).join(new_string)
    : original.replace(old_string, () => new_string);
  const written = await gatedWrite(filePath, updated, { mode: "overwrite" });
  if (!written.ok) return errText(`edit_file failed: ${written.message}`);
  const replaced = replace_all ? occurrences : 1;
  return textOut(`✅ Edited ${filePath} (replaced ${replaced} occurrence${replaced > 1 ? "s" : ""}, ${original.split("\n").length} → ${updated.split("\n").length} lines)`);
}

export async function deleteTarget(filePath) {
  const full = resolve(expandTilde(filePath));
  const parent = await realpathSafe(dirname(full));
  if (!await isWritePathAllowed(parent)) throw new Error(`outside the allowed folders: ${filePath}`);
  const target = join(parent, basename(full));
  if ((await fs.lstat(target)).isDirectory()) throw new Error(`this is a folder, and delete_file deletes only one file: ${filePath}`);
  return target;
}

export async function performDelete({ path: filePath }) {
  try {
    await fs.unlink(await deleteTarget(filePath));
    return textOut(`✅ Deleted ${filePath}`);
  } catch (err) {
    return errText(`delete_file failed: ${err.message}`);
  }
}
