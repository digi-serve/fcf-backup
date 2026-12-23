import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { warn } from "./log.ts";

export type Settings = {
  abPath: string;
  storagePath: string;
  tenantUuids: string[];
  expirationDays: number;
  minBackupsToKeep: number;
  healthCheckUrl: string | undefined;
  retryCount: number;
  retryDelaySeconds: number;
  dbContainerFilter: string;
  fileContainerFilter: string;
  dbUser: string;
  dbPassword: string;
  dbName: string;
};

// The part of the AppBuilder config file we use.
export type AbConfig = {
  datastores?: {
    appbuilder?: { user?: unknown; password?: unknown; database?: unknown };
  };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Env = Record<string, string | undefined>;

// Pure: env values and the AppBuilder config in, checked settings out.
// Throws one error that lists every problem.
export function loadSettings(env: Env, abConfig: AbConfig): Settings {
  const problems: string[] = [];
  const need = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) problems.push(`${name} is required`);
    return value ?? "";
  };

  const abPath = need("AB_PATH");
  const storagePath = need("STORAGE_PATH");

  const tenantUuids: string[] = [];
  const rawTenants = need("TENANT_UUIDS");
  for (const entry of rawTenants.split(",").map((s) => s.trim())) {
    if (entry === "") continue;
    if (!UUID.test(entry)) {
      problems.push(`TENANT_UUIDS has an entry that is not a valid UUID: "${entry}"`);
    } else if (tenantUuids.includes(entry)) {
      problems.push(`TENANT_UUIDS lists "${entry}" more than once`);
    } else {
      tenantUuids.push(entry);
    }
  }
  if (rawTenants !== "" && tenantUuids.length === 0 && problems.every((p) => !p.startsWith("TENANT_UUIDS"))) {
    problems.push("TENANT_UUIDS has no entries");
  }

  // A number setting. Empty means "use the default" (or "missing" if none).
  const number = (
    name: string,
    opts: { default?: number; min: number; label: string },
  ): number => {
    const raw = env[name]?.trim();
    if (!raw) {
      if (opts.default === undefined) problems.push(`${name} is required`);
      return opts.default ?? 0;
    }
    const value = Number(raw);
    if (!Number.isInteger(value)) {
      problems.push(`${name} must be a whole number, got "${raw}"`);
      return opts.default ?? 0;
    }
    if (value < opts.min) {
      problems.push(`${name} must be ${opts.label}, got ${value}`);
    }
    return value;
  };

  // DB_EXPIRATION_IN_DAYS wins. FILE_EXPIRATION_IN_DAYS is the old name.
  let expirationDays = 0;
  if (env["DB_EXPIRATION_IN_DAYS"]?.trim()) {
    expirationDays = number("DB_EXPIRATION_IN_DAYS", { min: 1, label: "at least 1" });
  } else if (env["FILE_EXPIRATION_IN_DAYS"]?.trim()) {
    warn("FILE_EXPIRATION_IN_DAYS is the old name. Please rename it to DB_EXPIRATION_IN_DAYS.");
    expirationDays = number("FILE_EXPIRATION_IN_DAYS", { min: 1, label: "at least 1" });
  } else {
    problems.push("DB_EXPIRATION_IN_DAYS is required (the old name FILE_EXPIRATION_IN_DAYS also works)");
  }
  const minBackupsToKeep = number("MIN_BACKUPS_TO_KEEP", { default: 3, min: 1, label: "at least 1" });
  const retryCount = number("RETRY_COUNT", { default: 3, min: 1, label: "at least 1" });
  const retryDelaySeconds = number("RETRY_DELAY_SECONDS", { default: 30, min: 0, label: "0 or more" });

  const healthCheckUrl = env["HEALTH_CHECK_URL"]?.trim() || undefined;
  if (healthCheckUrl !== undefined && !/^https?:\/\/\S+$/.test(healthCheckUrl)) {
    problems.push(`HEALTH_CHECK_URL must start with http:// or https://, got "${healthCheckUrl}"`);
  }

  const db = abConfig.datastores?.appbuilder;
  const dbField = (key: "user" | "password" | "database"): string => {
    const value = db?.[key];
    if (typeof value !== "string" || value === "") {
      problems.push(`AppBuilder config is missing datastores.appbuilder.${key}`);
      return "";
    }
    return value;
  };

  const settings: Settings = {
    abPath,
    storagePath,
    tenantUuids,
    expirationDays,
    minBackupsToKeep,
    healthCheckUrl,
    retryCount,
    retryDelaySeconds,
    dbContainerFilter: env["DB_CONTAINER_FILTER"]?.trim() || "_db",
    fileContainerFilter: env["FILES_CONTAINER_FILTER"]?.trim() || "_file_processor",
    dbUser: dbField("user"),
    dbPassword: dbField("password"),
    dbName: dbField("database"),
  };

  if (problems.length > 0) {
    throw new Error(`Bad settings:\n- ${problems.join("\n- ")}`);
  }
  return settings;
}

// Thin wrapper: loads the CommonJS config file, then calls loadSettings.
export function loadSettingsFromDisk(env: Env): Settings {
  const abPath = env["AB_PATH"]?.trim();
  let abConfig: AbConfig = {};
  if (abPath) {
    const file = path.join(abPath, "config", "local.js");
    if (!existsSync(file)) {
      throw new Error(`AppBuilder config file not found: ${file} (check AB_PATH)`);
    }
    try {
      abConfig = createRequire(import.meta.url)(file) as AbConfig;
    } catch (err) {
      throw new Error(
        `Cannot load AppBuilder config ${file}: ${(err as Error).message}`,
      );
    }
  }
  return loadSettings(env, abConfig);
}
