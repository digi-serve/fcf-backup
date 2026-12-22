import { readdir, stat } from "node:fs/promises";
import path from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;

export type CleanupItem = {
  name: string;
  path: string;
  reason: "expired" | "broken";
};

// Run folders are named like 2026-12-22T02.00.00.000Z (an ISO time, colons
// replaced by dots). Returns the time, or undefined for any other name.
export function parseRunFolderName(name: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}\.\d{2}\.\d{2}\.\d{3}Z$/.test(name)) return undefined;
  const date = new Date(name.replace(/T(\d{2})\.(\d{2})\.(\d{2})/, "T$1:$2:$3"));
  if (Number.isNaN(date.getTime())) return undefined;
  // Reject dates that JS quietly rolls over, like month 13.
  if (date.toISOString().replace(/:/g, ".") !== name) return undefined;
  return date;
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

// Decides which run folders of one tenant to delete. Deletes nothing.
// Age comes from the folder name, not from file times.
export async function planCleanup(options: {
  tenantDir: string;
  now: Date;
  currentRun: string;
  // True when the current run folder is not on disk yet (a dry run). It is
  // then counted as the newest finished backup, as a real run would see it.
  currentRunPending?: boolean;
  expirationDays: number;
  minBackupsToKeep: number;
}): Promise<CleanupItem[]> {
  const { tenantDir, now, currentRun, expirationDays, minBackupsToKeep } = options;

  let entries;
  try {
    entries = await readdir(tenantDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }

  const finished: { name: string; time: Date }[] = [];
  const broken: { name: string; time: Date }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const time = parseRunFolderName(entry.name);
    if (!time) continue;
    const hasManifest = await isFile(path.join(tenantDir, entry.name, "manifest.json"));
    (hasManifest ? finished : broken).push({ name: entry.name, time });
  }

  const plan: CleanupItem[] = [];
  const item = (name: string, reason: CleanupItem["reason"]): CleanupItem => ({
    name,
    path: path.join(tenantDir, name),
    reason,
  });

  if (options.currentRunPending) finished.push({ name: currentRun, time: now });

  // The newest N finished backups are always kept, however old.
  finished.sort((a, b) => b.time.getTime() - a.time.getTime());
  for (const { name, time } of finished.slice(minBackupsToKeep)) {
    if (name === currentRun) continue;
    if (now.getTime() - time.getTime() > expirationDays * DAY_MS) {
      plan.push(item(name, "expired"));
    }
  }

  // No manifest means a failed run. Younger ones may still be writing.
  for (const { name, time } of broken) {
    if (name === currentRun) continue;
    if (now.getTime() - time.getTime() > DAY_MS) plan.push(item(name, "broken"));
  }

  return plan;
}
