/**
 * create-files.mjs — the local-file side of `push:create`: reading the files
 * new content items name, and renaming each one once it has an id.
 *
 * After a create, the file is renamed to the name pull gives that item
 * (contentFileName). Left under its hand-written name, the next pull would
 * write the item again under its own name and keep the old file as an
 * id-less leftover, so the tree would hold the content twice.
 */
import fs from 'fs-extra';
import path from 'path';
import { contentFileName } from '#lib/content/lesson-meta.mjs';

/**
 * Reads each file under `courseDir`. Returns Map file -> contents, without an
 * entry for a file that can't be read, which planning reports as missing.
 */
export async function readFiles(courseDir, files, ops = fs) {
  const htmlByFile = new Map();
  for (const file of new Set(files)) {
    if (typeof file !== 'string' || !file) continue;
    try {
      htmlByFile.set(file, await ops.readFile(path.join(courseDir, file), 'utf8'));
    } catch {
      // Not found, or not a file: left out on purpose.
    }
  }
  return htmlByFile;
}

/**
 * Renames `file` (relative to `courseDir`) to the name pull would give an item
 * with this header and id, in the same directory. Returns the new relative
 * path, or `file` unchanged when it already has that name or another file
 * holds it, in which case `kept` explains why.
 */
export async function renameToPulledName(courseDir, file, header, id, ops = fs) {
  const target = path.posix.join(path.posix.dirname(file), contentFileName(header, id));
  if (target === file) return { file };
  if (await ops.pathExists(path.join(courseDir, target))) {
    return { file, kept: `${target} already exists` };
  }
  await ops.rename(path.join(courseDir, file), path.join(courseDir, target));
  return { file: target };
}
