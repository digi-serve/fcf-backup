import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { dockerExecArgs } from "./docker.ts";
import { copyPlannedFiles, FILES_ROOT, listTenantFiles, type FilesResult } from "./files.ts";
import { packMonth } from "./pack.ts";
import { planNewFiles } from "./files-plan.ts";
import { info, timeStep, warn } from "./log.ts";
import { streamToZstd } from "./pipe.ts";
import type { Settings } from "./config.ts";

export { FILES_ROOT };

export type Manifest = {
  toolVersion: string;
  tenant: string;
  startedAt: string;
  finishedAt: string;
  files: Record<string, number>;
  filesStep: FilesResult;
  stepsMs: Record<string, number>;
};

export function runFolderName(start: Date): string {
  return start.toISOString().replace(/:/g, ".");
}

export function tenantDbName(settings: Settings, tenant: string): string {
  return `${settings.dbName}-${tenant}`;
}

async function toolVersion(): Promise<string> {
  const file = new URL("../package.json", import.meta.url);
  return (JSON.parse(await readFile(file, "utf8")) as { version: string }).version;
}

// Backs up one tenant into a new run folder. The manifest is written last.
// On failure only this run's folder is removed.
export async function backupTenant(options: {
  settings: Settings;
  dbContainer: string;
  fileContainer: string;
  tenant: string;
  start?: Date;
}): Promise<Manifest> {
  const { settings, dbContainer, fileContainer, tenant } = options;
  const start = options.start ?? new Date();
  const runDir = path.join(settings.storagePath, tenant, "db", runFolderName(start));

  info(`Backing up tenant ${tenant} into ${runDir}`);
  await mkdir(path.dirname(runDir), { recursive: true });
  await mkdir(runDir); // not recursive: fails if the folder already exists

  try {
    const dbName = tenantDbName(settings, tenant);
    const dump = await timeStep(`db dump (${dbName})`, () =>
      streamToZstd({
        command: "docker",
        args: dockerExecArgs(
          dbContainer,
          [
            "mysqldump",
            "--single-transaction",
            "--quick",
            "--max_allowed_packet=512M",
            "-u",
            settings.dbUser,
            dbName,
          ],
          ["MYSQL_PWD"],
        ),
        outFile: path.join(runDir, "db.sql.zst"),
        env: { ...process.env, MYSQL_PWD: settings.dbPassword },
      }),
    );

    const filesDir = path.join(settings.storagePath, tenant, "files");
    const files = await timeStep(`files copy (${tenant})`, async () => {
      const listing = await listTenantFiles(fileContainer, tenant);
      const plan = await planNewFiles({ listing, filesDir, now: start });
      for (const p of plan.skipped) warn(`Tenant ${tenant}: skipping path with a newline: ${JSON.stringify(p)}`);
      // A pack problem is a warning only: the folder stays and we try tomorrow.
      let monthsPacked = 0;
      for (const month of plan.pack) {
        try {
          const outcome = await packMonth({ filesDir, month });
          if (outcome === "packed") monthsPacked++;
        } catch (err) {
          warn(`Tenant ${tenant}: could not pack ${month}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const copied = await copyPlannedFiles({ container: fileContainer, plan, filesDir });
      return { ...copied, monthsPacked };
    });

    const manifest: Manifest = {
      toolVersion: await toolVersion(),
      tenant,
      startedAt: start.toISOString(),
      finishedAt: new Date().toISOString(),
      files: {
        "db.sql.zst": dump.result.bytes,
      },
      filesStep: files.result,
      stepsMs: { db: dump.ms, files: files.ms },
    };
    const tmp = path.join(runDir, "manifest.json.tmp");
    await writeFile(tmp, JSON.stringify(manifest, null, 2) + "\n");
    await rename(tmp, path.join(runDir, "manifest.json"));
    info(
      `Backup done for tenant ${tenant}: ${files.result.filesCopied} files copied, ${files.result.bytesCopied} bytes, ${files.result.monthsPacked} months packed`,
    );
    return manifest;
  } catch (err) {
    await rm(runDir, { recursive: true, force: true });
    throw err;
  }
}
