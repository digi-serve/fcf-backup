import { readdir, stat } from "node:fs/promises";
import path from "node:path";

// One regular file in the container. `path` is relative to /data, so it
// starts with the tenant UUID. `mtimeMs` is the modified time.
export type ListedFile = { path: string; size: number; mtimeMs: number };

// Files to copy into one month folder, files/<month>/.
export type MonthCopy = {
  // YYYY-MM in UTC.
  month: string;
  copy: ListedFile[];
  bytes: number;
};

export type FilesPlan = MonthCopy & {
  // Paths with a newline in them. They cannot be stored safely.
  skipped: string[];
};

export function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

async function readOrEmpty<T>(read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

// Path -> size for every file under a folder, keyed relative to that folder.
async function readFolderSizes(root: string): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  async function walk(dir: string, rel: string): Promise<void> {
    const entries = await readOrEmpty(() => readdir(dir, { withFileTypes: true }));
    for (const entry of entries) {
      const relPath = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), relPath);
      else if (entry.isFile()) sizes.set(relPath, (await stat(path.join(dir, entry.name))).size);
    }
  }
  await walk(root, "");
  return sizes;
}

// Every month folder (YYYY-MM) in files/, any month.
async function readMonthFolders(filesDir: string): Promise<string[]> {
  const entries = await readOrEmpty(() => readdir(filesDir, { withFileTypes: true }));
  return entries.filter((e) => e.isDirectory() && /^\d{4}-\d{2}$/.test(e.name)).map((e) => e.name);
}

// Path -> sizes seen for that path across every month folder. A path can sit
// in more than one month, for example when a wrong-size copy was redone.
async function readBackedUpSizes(filesDir: string): Promise<Map<string, Set<number>>> {
  const sizes = new Map<string, Set<number>>();
  for (const month of await readMonthFolders(filesDir)) {
    for (const [p, size] of await readFolderSizes(path.join(filesDir, month))) {
      const seen = sizes.get(p) ?? new Set<number>();
      seen.add(size);
      sizes.set(p, seen);
    }
  }
  return sizes;
}

// Decides which container files are new and must be copied into the current
// month. A file counts as backed up when any month folder holds the same path
// with the same size. Reads the tenant's files/ folder, writes nothing. Files
// gone from the container are never planned for removal: the backup keeps
// everything.
export async function planNewFiles(options: {
  listing: ListedFile[];
  filesDir: string;
  now: Date;
}): Promise<FilesPlan> {
  const { listing, filesDir, now } = options;
  const month = monthKey(now);
  const backedUp = await readBackedUpSizes(filesDir);

  const copy: ListedFile[] = [];
  const skipped: string[] = [];
  let bytes = 0;
  for (const file of listing) {
    if (file.path.includes("\n")) {
      skipped.push(file.path);
      continue;
    }
    if (backedUp.get(file.path)?.has(file.size)) continue; // wrong size falls through
    copy.push(file);
    bytes += file.size;
  }
  return { month, copy, bytes, skipped };
}

export type BackfillPlan = {
  // Only months with something to copy, oldest first.
  months: MonthCopy[];
  // Total over all months.
  bytes: number;
  // Paths with a newline in them. They cannot be stored safely.
  skipped: string[];
};

// Like planNewFiles, but for the one-time move: groups the files that are not
// backed up yet by the UTC month of their modified time. Files dated in the
// current month or later go in the current month. Uses the same "any month
// folder, same path and size" check, so a rerun plans only what is missing.
// Reads the files/ folder, writes nothing.
export async function planBackfill(options: {
  listing: ListedFile[];
  filesDir: string;
  now: Date;
}): Promise<BackfillPlan> {
  const { listing, filesDir, now } = options;
  const current = monthKey(now);
  const backedUp = await readBackedUpSizes(filesDir);

  const byMonth = new Map<string, MonthCopy>();
  const skipped: string[] = [];
  let bytes = 0;
  for (const file of listing) {
    if (file.path.includes("\n")) {
      skipped.push(file.path);
      continue;
    }
    if (backedUp.get(file.path)?.has(file.size)) continue; // wrong size falls through
    const fileMonth = monthKey(new Date(file.mtimeMs));
    const month = fileMonth < current ? fileMonth : current;
    const entry = byMonth.get(month) ?? { month, copy: [], bytes: 0 };
    entry.copy.push(file);
    entry.bytes += file.size;
    byMonth.set(month, entry);
    bytes += file.size;
  }

  const months = [...byMonth.keys()].sort().map((m) => byMonth.get(m)!);
  return { months, bytes, skipped };
}
