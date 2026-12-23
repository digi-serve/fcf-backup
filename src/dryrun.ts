import path from "node:path";
import { FILES_ROOT, runFolderName, tenantDbName } from "./backup.ts";
import { planTenantCleanup } from "./cleanup.ts";
import type { Settings } from "./config.ts";
import { dirExistsInContainer, findContainer, requireTools } from "./docker.ts";
import { hideSecret, info } from "./log.ts";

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
    const hasFiles = await dirExistsInContainer(fileContainer, filesDir);

    info(`Tenant ${tenant}:`);
    info(`  DB name: ${tenantDbName(settings, tenant)}`);
    info(`  File folder: ${filesDir}${hasFiles ? "" : " (not found, an empty archive would be written)"}`);
    info(`  Run folder: ${path.join(tenantDir, "db", currentRun)}`);

    const plan = await planTenantCleanup({
      tenantDir,
      now,
      currentRun,
      currentRunPending: true,
      expirationDays: settings.expirationDays,
      minBackupsToKeep: settings.minBackupsToKeep,
    });
    if (plan.length === 0) {
      info("  Cleanup would delete: nothing");
    } else {
      info("  Cleanup would delete:");
      for (const item of plan) info(`    ${item.path} (${item.reason})`);
    }
  }
  info("Dry run done: everything checks out");
}
