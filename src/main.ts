import { rm } from "node:fs/promises";
import path from "node:path";
import { backupTenant, runFolderName } from "./backup.ts";
import { planTenantCleanup } from "./cleanup.ts";
import { loadSettingsFromDisk, type Settings } from "./config.ts";
import { dryRun } from "./dryrun.ts";
import { findContainer, requireTools } from "./docker.ts";
import { healthUrlFromEnv, sendPing, type RunReport } from "./healthcheck.ts";
import { error, hideSecret, info, warn } from "./log.ts";
import { withRetries, type Attempt } from "./retry.ts";

// Per-tenant result of the run. Later steps (cleanup, ping) read this list.
export type TenantOutcome =
  | { tenant: string; ok: true; runFolder: string; attempts: Attempt[] }
  | { tenant: string; ok: false; error: string; attempts: Attempt[] };

async function main(): Promise<number> {
  if (process.argv.includes("--dry-run")) return mainDryRun();
  let healthUrl = healthUrlFromEnv(process.env);
  let report: RunReport;
  let code: number;
  try {
    const outcomes = await runBackups((url) => (healthUrl = url));
    report = {
      kind: "tenants",
      results: outcomes.map((o) => (o.ok ? { tenant: o.tenant } : { tenant: o.tenant, error: o.error })),
    };
    code = outcomes.every((o) => o.ok) ? 0 : 1;
  } catch (err) {
    // A setup problem: bad settings, missing tools, container lookup failed.
    const message = err instanceof Error ? err.message : String(err);
    error(message);
    report = { kind: "setup", error: message };
    code = 1;
  }
  await sendPing(healthUrl, report);
  return code;
}

// No ping, no writes. A setup problem is printed and exits 1.
async function mainDryRun(): Promise<number> {
  try {
    await dryRun({ loadSettings: () => loadSettingsFromDisk(process.env) });
    return 0;
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

async function runBackups(onHealthUrl: (url: string | undefined) => void): Promise<TenantOutcome[]> {
  await requireTools();
  const settings = loadSettingsFromDisk(process.env);
  hideSecret(settings.dbPassword);
  onHealthUrl(settings.healthCheckUrl);

  const dbContainer = await findContainer(settings.dbContainerFilter);
  info(`DB container: ${dbContainer}`);
  const fileContainer = await findContainer(settings.fileContainerFilter);
  info(`File processor container: ${fileContainer}`);

  const outcomes: TenantOutcome[] = [];
  for (const tenant of settings.tenantUuids) {
    const result = await withRetries(
      (attempt) => {
        if (attempt > 1) info(`Tenant ${tenant}: try ${attempt} of ${settings.retryCount}`);
        return backupTenant({ settings, dbContainer, fileContainer, tenant });
      },
      { tries: settings.retryCount, delayMs: settings.retryDelaySeconds * 1000 },
    );
    for (const [i, a] of result.attempts.entries()) {
      if (a.error) {
        warn(`Tenant ${tenant}: try ${i + 1} of ${settings.retryCount} failed at ${a.at.toISOString()}: ${a.error.message}`);
      }
    }
    if (result.ok) {
      const runFolder = runFolderName(new Date(result.value.startedAt));
      outcomes.push({ tenant, ok: true, runFolder, attempts: result.attempts });
    } else {
      error(`Tenant ${tenant} failed after ${result.attempts.length} tries: ${result.error.message}`);
      outcomes.push({ tenant, ok: false, error: result.error.message, attempts: result.attempts });
    }
  }

  // Cleanup runs only for tenants that worked. A failed tenant keeps everything.
  for (const outcome of outcomes) {
    if (!outcome.ok) continue;
    await cleanTenant(settings, outcome.tenant, outcome.runFolder);
  }

  return outcomes;
}

// A cleanup problem is logged but never fails the run: the backup itself worked.
async function cleanTenant(settings: Settings, tenant: string, currentRun: string): Promise<void> {
  try {
    const plan = await planTenantCleanup({
      tenantDir: path.join(settings.storagePath, tenant),
      now: new Date(),
      currentRun,
      expirationDays: settings.expirationDays,
      minBackupsToKeep: settings.minBackupsToKeep,
    });
    for (const item of plan) {
      try {
        await rm(item.path, { recursive: true });
        info(`Tenant ${tenant}: deleted ${item.name} (${item.reason})`);
      } catch (err) {
        warn(`Tenant ${tenant}: could not delete ${item.name} (${item.reason}): ${(err as Error).message}`);
      }
    }
  } catch (err) {
    warn(`Tenant ${tenant}: cleanup failed: ${(err as Error).message}`);
  }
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
