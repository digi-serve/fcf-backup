import path from "node:path";
import { loadSettingsFromDisk, type Settings } from "./config.ts";
import { findContainer, requireTools } from "./docker.ts";
import { copyPlannedFiles, FILES_ROOT, listTenantFiles } from "./files.ts";
import { planBackfill, type BackfillMonth, type BackfillPlan } from "./files-plan.ts";
import { error, formatBytes, hideSecret, info, warn } from "./log.ts";
import { archivePasses, buildArchive } from "./pack.ts";
import { streamToZstd } from "./pipe.ts";

// The one-time move to the monthly layout. Run by hand through run.sh:
//   ./run.sh backfill [--dry-run]
// It reads the live container, so it needs no old archives and no plain copy of
// a past month ever lands on disk. Safe to run again after a failure.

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
    plan: { month: plan.month, copy: plan.copy, bytes: plan.bytes, pack: [], skipped: plan.skipped },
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
