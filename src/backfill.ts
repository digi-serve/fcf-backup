import path from "node:path";
import { loadSettingsFromDisk, type Settings } from "./config.ts";
import { findContainer, requireTools } from "./docker.ts";
import { copyPlannedFiles, listTenantFiles } from "./files.ts";
import { planBackfill, type BackfillPlan } from "./files-plan.ts";
import { error, formatBytes, hideSecret, info, warn } from "./log.ts";

// The one-time move to the monthly layout. Run by hand through run.sh:
//   ./run.sh backfill [--dry-run]
// It reads the live container and copies each file into the plain month folder
// of its modified time, files/<YYYY-MM>/. Files already backed up are left
// out, so a rerun after a failure carries on where it stopped.

function printPlan(tenant: string, plan: BackfillPlan): void {
  info(`Tenant ${tenant}:`);
  for (const m of plan.months) {
    info(`  files/${m.month}/: would copy ${m.copy.length} files, ${formatBytes(m.bytes)}`);
  }
  if (plan.months.length === 0) info("  Nothing to copy");
  const files = plan.months.reduce((n, m) => n + m.copy.length, 0);
  info(`  Total: ${files} files, ${formatBytes(plan.bytes)}`);
  for (const p of plan.skipped) warn(`  Would skip path with a newline: ${JSON.stringify(p)}`);
}

// Throws on the first failure. What is already copied stays, so a rerun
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
    printPlan(tenant, plan);
    return;
  }

  info(`Tenant ${tenant}: ${listing.length} files in the container`);
  for (const p of plan.skipped) warn(`Tenant ${tenant}: skipping path with a newline: ${JSON.stringify(p)}`);

  let files = 0;
  let bytes = 0;
  for (const m of plan.months) {
    const started = Date.now();
    const copied = await copyPlannedFiles({ container, plan: m, filesDir });
    files += copied.filesCopied;
    bytes += copied.bytesCopied;
    info(
      `Tenant ${tenant}: copied ${copied.filesCopied} files (${formatBytes(copied.bytesCopied)}) into files/${m.month}/, ${Date.now() - started} ms`,
    );
  }
  info(`Tenant ${tenant}: backfill done, ${plan.months.length} months, ${files} files, ${formatBytes(bytes)}`);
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
