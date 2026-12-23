import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { dirExistsInContainer, dockerExecArgs } from "./docker.ts";
import { info, timeStep } from "./log.ts";
import { streamToZstd } from "./pipe.ts";
import type { Settings } from "./config.ts";

export const FILES_ROOT = "/data";

export type Manifest = {
  toolVersion: string;
  tenant: string;
  startedAt: string;
  finishedAt: string;
  files: Record<string, number>;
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

    const filesOut = path.join(runDir, "files.tar.zst");
    const files = await timeStep(`files archive (${tenant})`, async () => {
      if (await dirExistsInContainer(fileContainer, `${FILES_ROOT}/${tenant}`)) {
        // Relative to /data, so the archive unpacks to <uuid>/...
        return streamToZstd({
          command: "docker",
          args: dockerExecArgs(fileContainer, ["tar", "-C", FILES_ROOT, "-cf", "-", tenant]),
          outFile: filesOut,
        });
      }
      // No folder is not a failure: write a valid empty archive.
      info(`No folder for tenant ${tenant} in the file processor, writing an empty archive`);
      return streamToZstd({
        command: "tar",
        args: ["-cf", "-", "-T", "/dev/null"],
        outFile: filesOut,
      });
    });

    const manifest: Manifest = {
      toolVersion: await toolVersion(),
      tenant,
      startedAt: start.toISOString(),
      finishedAt: new Date().toISOString(),
      files: {
        "db.sql.zst": dump.result.bytes,
        "files.tar.zst": files.result.bytes,
      },
      stepsMs: { db: dump.ms, files: files.ms },
    };
    const tmp = path.join(runDir, "manifest.json.tmp");
    await writeFile(tmp, JSON.stringify(manifest, null, 2) + "\n");
    await rename(tmp, path.join(runDir, "manifest.json"));
    info(`Backup done for tenant ${tenant}`);
    return manifest;
  } catch (err) {
    await rm(runDir, { recursive: true, force: true });
    throw err;
  }
}
