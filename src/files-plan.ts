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

// Every path listed in the YYYY-MM.index.txt files of a files/ folder. Only the
// backfill still reads these, until it copies into plain month folders.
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
