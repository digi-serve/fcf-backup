import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadSettingsFromDisk, type Settings } from "./config.ts";
import { findContainer, requireTools } from "./docker.ts";
import { copyPlannedFiles, FILES_ROOT, listTenantFiles } from "./files.ts";
import { planBackfill, type BackfillMonth, type BackfillPlan } from "./files-plan.ts";
import { error, formatBytes, hideSecret, info, warn } from "./log.ts";
import { describe, streamToZstd, watch } from "./pipe.ts";

// The one-time move to the monthly layout. Run by hand through run.sh:
//   ./run.sh backfill [--dry-run]
// It reads the live container, so it needs no old archives and no plain copy of
// a past month ever lands on disk. Safe to run again after a failure.

// The archive helpers below are only kept for this script, until it is changed
// to copy past months into plain month folders.

// Runs a command and returns its stdout. Fails with the command's stderr.
function capture(command: string, args: string[]): Promise<string> {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  const w = watch(child);
  const chunks: Buffer[] = [];
  child.stdout!.on("data", (c: Buffer) => chunks.push(c));
  return w.done.then((exit) => {
    const problem = describe(command, exit, w.stderr());
    if (problem) throw new Error(problem);
    return Buffer.concat(chunks).toString("utf8");
  });
}

// The file paths inside a .tar.zst, sorted. Runs `zstd -t` first.
async function listArchive(archive: string): Promise<string[]> {
  await capture("zstd", ["-t", "-q", archive]);
  const tar = spawn("tar", ["-tf", "-"], { stdio: ["pipe", "pipe", "pipe"] });
  const zstd = spawn("zstd", ["-dc", "-q", archive], { stdio: ["ignore", "pipe", "pipe"] });
  const t = watch(tar);
  const z = watch(zstd);
  tar.stdin!.on("error", () => {});
  zstd.stdout!.pipe(tar.stdin!);
  const chunks: Buffer[] = [];
  tar.stdout!.on("data", (c: Buffer) => chunks.push(c));
  const [te, ze] = await Promise.all([t.done, z.done]);
  const problems = [describe("zstd", ze, z.stderr()), describe("tar", te, t.stderr())].filter(
    (m): m is string => m !== null,
  );
  if (problems.length > 0) throw new Error(problems.join("; "));
  return Buffer.concat(chunks)
    .toString("utf8")
    .split("\n")
    .filter((l) => l !== "" && !l.endsWith("/"))
    .sort();
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

// Writes files/<month>.tar.zst and files/<month>.index.txt for a sorted file
// list. `fill` must write the archive to the temp path it is given (the temp
// index is already there). The archive is tested and its file list compared to
// the list before the renames. Any failure removes the temp files and throws.
async function buildArchive(options: {
  filesDir: string;
  month: string;
  files: string[];
  fill: (tmpArchive: string, tmpIndex: string) => Promise<void>;
}): Promise<void> {
  const { filesDir, month, files } = options;
  const archive = path.join(filesDir, `${month}.tar.zst`);
  const index = path.join(filesDir, `${month}.index.txt`);
  const tmpArchive = `${archive}.tmp`;
  const tmpIndex = `${index}.tmp`;
  await mkdir(filesDir, { recursive: true });
  try {
    await writeFile(tmpIndex, files.map((f) => f + "\n").join(""));
    await options.fill(tmpArchive, tmpIndex);
    const inArchive = await listArchive(tmpArchive);
    if (!sameList(inArchive, files)) throw new Error(`${month}: archive file list does not match the index`);
    // Archive first: a crash after this leaves an archive with no index, which
    // counts as not done, and the next run builds again. An index with no
    // archive would make the nightly job think files are backed up.
    await rename(tmpArchive, archive);
    await rename(tmpIndex, index);
  } catch (err) {
    await rm(tmpArchive, { force: true });
    await rm(tmpIndex, { force: true });
    throw err;
  }
}

// True if files/<month>.tar.zst and its index both exist and the archive tests
// fine and lists exactly the files in the index.
async function archivePasses(filesDir: string, month: string): Promise<boolean> {
  const archive = path.join(filesDir, `${month}.tar.zst`);
  const index = path.join(filesDir, `${month}.index.txt`);
  try {
    const wanted = (await readFile(index, "utf8")).split("\n").filter((l) => l !== "").sort();
    return sameList(await listArchive(archive), wanted);
  } catch {
    return false;
  }
}

// Streams one past month's files from the container straight into its archive.
async function writeMonth(container: string, filesDir: string, m: BackfillMonth): Promise<void> {
  const files = m.files.map((f) => f.path).sort();
  await buildArchive({
    filesDir,
    month: m.month,
    files,
    fill: (tmpArchive) =>
      streamToZstd({
        command: "docker",
        args: ["exec", "-i", container, "tar", "-C", FILES_ROOT, "--null", "-T", "-", "-cf", "-"],
        input: files.map((p) => p + "\0").join(""),
        outFile: tmpArchive,
      }).then(() => {}),
  });
}

async function printPlan(tenant: string, filesDir: string, plan: BackfillPlan): Promise<void> {
  info(`Tenant ${tenant}:`);
  for (const m of plan.months) {
    const skip = m.archived && (await archivePasses(filesDir, m.month));
    const what = skip ? "would skip (archive passes its checks)" : m.archived ? "would rewrite (archive fails its checks)" : "would write";
    info(`  ${m.month}.tar.zst: ${what}, ${m.files.length} files, ${formatBytes(m.bytes)}`);
  }
  if (plan.months.length === 0) info("  No past months to write");
  info(`  files/${plan.month}/: would copy ${plan.copy.length} files, ${formatBytes(plan.bytes)}`);
  for (const p of plan.skipped) warn(`  Would skip path with a newline: ${JSON.stringify(p)}`);
}

// Throws on the first failure. Months already finished stay, so a rerun
// carries on from there.
async function backfillTenant(options: {
  settings: Settings;
  container: string;
  tenant: string;
  dryRun: boolean;
  now: Date;
}): Promise<void> {
  const { settings, container, tenant, dryRun, now } = options;
  const filesDir = path.join(settings.storagePath, tenant, "files");
  const listing = await listTenantFiles(container, tenant);
  const plan = await planBackfill({ listing, filesDir, now });

  if (dryRun) {
    await printPlan(tenant, filesDir, plan);
    return;
  }

  info(`Tenant ${tenant}: ${listing.length} files in the container`);
  for (const p of plan.skipped) warn(`Tenant ${tenant}: skipping path with a newline: ${JSON.stringify(p)}`);

  let written = 0;
  for (const m of plan.months) {
    if (m.archived && (await archivePasses(filesDir, m.month))) {
      info(`Tenant ${tenant}: ${m.month} already archived, skipping`);
      continue;
    }
    const started = Date.now();
    await writeMonth(container, filesDir, m);
    written++;
    info(`Tenant ${tenant}: wrote ${m.month}.tar.zst, ${m.files.length} files, ${m.bytes} bytes, ${Date.now() - started} ms`);
  }

  const copied = await copyPlannedFiles({
    container,
    plan: { month: plan.month, copy: plan.copy, bytes: plan.bytes, skipped: plan.skipped },
    filesDir,
  });
  info(
    `Tenant ${tenant}: backfill done, ${written} months written, ${copied.filesCopied} files (${copied.bytesCopied} bytes) in files/${plan.month}/`,
  );
}

async function main(): Promise<number> {
  const dryRun = process.argv.includes("--dry-run");
  let settings: Settings;
  let container: string;
  try {
    await requireTools();
    settings = loadSettingsFromDisk(process.env);
    hideSecret(settings.dbPassword);
    container = await findContainer(settings.fileContainerFilter);
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    return 1;
  }
  info(dryRun ? "Backfill dry run: nothing will be written" : "Backfill: moving files to the monthly layout");
  info(`File processor container: ${container}`);

  const now = new Date();
  let failed = 0;
  for (const tenant of settings.tenantUuids) {
    try {
      await backfillTenant({ settings, container, tenant, dryRun, now });
    } catch (err) {
      failed++;
      error(`Tenant ${tenant} failed: ${(err as Error).message}. Run the backfill again to finish it.`);
    }
  }
  if (failed > 0) {
    error(`Backfill finished with ${failed} failed tenant(s)`);
    return 1;
  }
  info(dryRun ? "Backfill dry run done" : "Backfill done. The nightly job can carry on from here.");
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  },
);
