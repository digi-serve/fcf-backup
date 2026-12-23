import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

// One regular file in the container. `path` is relative to /data, so it
// starts with the tenant UUID. `mtimeMs` is the modified time.
export type ListedFile = { path: string; size: number; mtimeMs: number };

export type FilesPlan = {
  // YYYY-MM in UTC. New files go into files/<month>/.
  month: string;
  copy: ListedFile[];
  bytes: number;
  // Past months (YYYY-MM) that still have a plain folder to pack, oldest first.
  pack: string[];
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

// Every path listed in the YYYY-MM.index.txt files of a files/ folder.
async function readIndexedPaths(filesDir: string): Promise<Set<string>> {
  const names = await readOrEmpty(() => readdir(filesDir));
  const paths = new Set<string>();
  for (const name of names) {
    if (!/^\d{4}-\d{2}\.index\.txt$/.test(name)) continue;
    const text = await readFile(path.join(filesDir, name), "utf8");
    for (const line of text.split("\n")) if (line !== "") paths.add(line);
  }
  return paths;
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

// Past month folders (before `month`) still sitting in files/.
async function readPastMonthFolders(filesDir: string, month: string): Promise<string[]> {
  const entries = await readOrEmpty(() => readdir(filesDir, { withFileTypes: true }));
  return entries
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}$/.test(e.name) && e.name < month)
    .map((e) => e.name)
    .sort();
}

// Decides which container files are new and must be copied into the current
// month. Reads the tenant's files/ folder, writes nothing. Files gone from the
// container are never planned for removal: the backup keeps everything.
export async function planNewFiles(options: {
  listing: ListedFile[];
  filesDir: string;
  now: Date;
}): Promise<FilesPlan> {
  const { listing, filesDir, now } = options;
  const month = monthKey(now);
  const indexed = await readIndexedPaths(filesDir);
  const current = await readFolderSizes(path.join(filesDir, month));
  // Files in a past month folder that is not packed yet (for example a pack
  // failed last night) are backed up too, so they are not copied twice.
  const pack = await readPastMonthFolders(filesDir, month);
  const unpacked = new Map<string, number>();
  for (const m of pack) {
    for (const [p, size] of await readFolderSizes(path.join(filesDir, m))) unpacked.set(p, size);
  }

  const copy: ListedFile[] = [];
  const skipped: string[] = [];
  let bytes = 0;
  for (const file of listing) {
    if (file.path.includes("\n")) {
      skipped.push(file.path);
      continue;
    }
    if (indexed.has(file.path)) continue;
    if (current.get(file.path) === file.size) continue; // wrong size falls through
    if (unpacked.get(file.path) === file.size) continue;
    copy.push(file);
    bytes += file.size;
  }
  return { month, copy, bytes, pack, skipped };
}

export type BackfillMonth = {
  month: string;
  files: ListedFile[];
  bytes: number;
  // The archive and its index are already there. The backfill still tests the
  // archive before it trusts this.
  archived: boolean;
};

export type BackfillPlan = {
  // Current month (UTC). Its files go in the plain folder files/<month>/.
  month: string;
  copy: ListedFile[];
  bytes: number;
  // Past months, oldest first.
  months: BackfillMonth[];
  skipped: string[];
};

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

// Like planNewFiles, but for the one-time move: groups the container's files
// by the UTC month of their modified time. Past months become archives, the
// current month (and anything dated later) the plain folder. Reads the files/
// folder, writes nothing.
export async function planBackfill(options: {
  listing: ListedFile[];
  filesDir: string;
  now: Date;
}): Promise<BackfillPlan> {
  const { listing, filesDir, now } = options;
  const month = monthKey(now);
  const indexed = await readIndexedPaths(filesDir);
  const current = await readFolderSizes(path.join(filesDir, month));

  const byMonth = new Map<string, ListedFile[]>();
  const copy: ListedFile[] = [];
  const skipped: string[] = [];
  let bytes = 0;
  for (const file of listing) {
    if (file.path.includes("\n")) {
      skipped.push(file.path);
      continue;
    }
    const m = monthKey(new Date(file.mtimeMs));
    if (m >= month) {
      if (indexed.has(file.path) || current.get(file.path) === file.size) continue;
      copy.push(file);
      bytes += file.size;
    } else {
      const list = byMonth.get(m) ?? [];
      list.push(file);
      byMonth.set(m, list);
    }
  }

  const months: BackfillMonth[] = [];
  for (const m of [...byMonth.keys()].sort()) {
    const files = byMonth.get(m)!;
    const archived =
      (await exists(path.join(filesDir, `${m}.tar.zst`))) && (await exists(path.join(filesDir, `${m}.index.txt`)));
    months.push({ month: m, files, bytes: files.reduce((n, f) => n + f.size, 0), archived });
  }
  return { month, copy, bytes, months, skipped };
}
