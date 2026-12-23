import path from "node:path";
import { FILES_ROOT, runFolderName, tenantDbName } from "./backup.ts";
import { planTenantCleanup } from "./cleanup.ts";
import type { Settings } from "./config.ts";
import { findContainer, requireTools } from "./docker.ts";
import { listTenantFiles } from "./files.ts";
import { planNewFiles } from "./files-plan.ts";
import { formatBytes, hideSecret, info, warn } from "./log.ts";

// Does the same start-up work as a real run, then prints what a real run would
// do. Writes, deletes and pings nothing. Throws on any setup problem.
export async function dryRun(options: {
  loadSettings: () => Settings;
  now?: Date;
}): Promise<void> {
  const now = options.now ?? new Date();
  info("Dry run: nothing will be written, deleted or sent");

  await requireTools();
  const settings = options.loadSettings();
  hideSecret(settings.dbPassword);

  const dbContainer = await findContainer(settings.dbContainerFilter);
  info(`DB container: ${dbContainer}`);
  const fileContainer = await findContainer(settings.fileContainerFilter);
  info(`File processor container: ${fileContainer}`);

  const currentRun = runFolderName(now);
  for (const tenant of settings.tenantUuids) {
    const tenantDir = path.join(settings.storagePath, tenant);
    const filesDir = `${FILES_ROOT}/${tenant}`;
    const listing = await listTenantFiles(fileContainer, tenant);
    const plan = await planNewFiles({ listing, filesDir: path.join(tenantDir, "files"), now });

    info(`Tenant ${tenant}:`);
    info(`  DB name: ${tenantDbName(settings, tenant)}`);
    info(`  File folder: ${filesDir}${listing.length === 0 ? " (no files found)" : ""}`);
    info(`  Files: would copy ${plan.copy.length} new files (${formatBytes(plan.bytes)}) into files/${plan.month}/`);
    if (plan.pack.length > 0) info(`  Files: would pack ${plan.pack.length} months: ${plan.pack.join(", ")}`);
    else info("  Files: would pack no months");
    for (const p of plan.skipped) warn(`  Would skip path with a newline: ${JSON.stringify(p)}`);
    info(`  Run folder: ${path.join(tenantDir, "db", currentRun)}`);

    const cleanup = await planTenantCleanup({
      tenantDir,
      now,
      currentRun,
      currentRunPending: true,
      expirationDays: settings.expirationDays,
      minBackupsToKeep: settings.minBackupsToKeep,
    });
    if (cleanup.length === 0) {
      info("  Cleanup would delete: nothing");
    } else {
      info("  Cleanup would delete:");
      for (const item of cleanup) info(`    ${item.path} (${item.reason})`);
    }
  }
  info("Dry run done: everything checks out");
}
