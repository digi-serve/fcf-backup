import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSettings } from "../src/config.ts";

const A = "11111111-2222-3333-4444-555555555555";
const B = "66666666-7777-8888-9999-000000000000";

const env = {
  AB_PATH: "/ab",
  STORAGE_PATH: "/backups",
  TENANT_UUIDS: `${A},${B}`,
  DB_EXPIRATION_IN_DAYS: "30",
};
const ab = { datastores: { appbuilder: { user: "u", password: "p", database: "db" } } };

function problems(e: Record<string, string | undefined>, a: object = ab): string {
  try {
    loadSettings(e, a);
  } catch (err) {
    return (err as Error).message;
  }
  assert.fail("expected loadSettings to throw");
}

test("all valid values give typed settings", () => {
  const s = loadSettings(
    {
      ...env,
      MIN_BACKUPS_TO_KEEP: "5",
      HEALTH_CHECK_URL: "https://hc-ping.com/x",
      DB_CONTAINER_FILTER: "mydb",
      FILES_CONTAINER_FILTER: "myfiles",
      RETRY_COUNT: "2",
      RETRY_DELAY_SECONDS: "10",
    },
    ab,
  );
  assert.deepEqual(s, {
    abPath: "/ab",
    storagePath: "/backups",
    tenantUuids: [A, B],
    expirationDays: 30,
    minBackupsToKeep: 5,
    healthCheckUrl: "https://hc-ping.com/x",
    retryCount: 2,
    retryDelaySeconds: 10,
    dbContainerFilter: "mydb",
    fileContainerFilter: "myfiles",
    dbUser: "u",
    dbPassword: "p",
    dbName: "db",
  });
});

test("defaults are applied to optional settings", () => {
  const s = loadSettings(env, ab);
  assert.equal(s.minBackupsToKeep, 3);
  assert.equal(s.retryCount, 3);
  assert.equal(s.retryDelaySeconds, 30);
  assert.equal(s.dbContainerFilter, "_db");
  assert.equal(s.fileContainerFilter, "_file_processor");
  assert.equal(s.healthCheckUrl, undefined);
});

test("missing required values are all named", () => {
  const msg = problems({}, ab);
  for (const name of ["AB_PATH", "STORAGE_PATH", "TENANT_UUIDS", "DB_EXPIRATION_IN_DAYS"]) {
    assert.match(msg, new RegExp(`${name} is required`));
  }
});

test("a bad UUID is named in the error", () => {
  const msg = problems({ ...env, TENANT_UUIDS: `${A},not-a-uuid` });
  assert.match(msg, /"not-a-uuid"/);
});

test("spaces and empty entries in the tenant list are ignored", () => {
  const s = loadSettings({ ...env, TENANT_UUIDS: ` ${A} , ,${B},, ` }, ab);
  assert.deepEqual(s.tenantUuids, [A, B]);
});

test("a duplicate tenant is an error", () => {
  assert.match(problems({ ...env, TENANT_UUIDS: `${A},${A}` }), /more than once/);
});

test("a list with only commas is an error", () => {
  assert.match(problems({ ...env, TENANT_UUIDS: " , ," }), /TENANT_UUIDS is required|no entries/);
});

test("non-numeric and non-sensible numbers are rejected", () => {
  const msg = problems({
    ...env,
    DB_EXPIRATION_IN_DAYS: "abc",
    MIN_BACKUPS_TO_KEEP: "0",
    RETRY_COUNT: "-1",
    RETRY_DELAY_SECONDS: "1.5",
  });
  assert.match(msg, /DB_EXPIRATION_IN_DAYS must be a whole number, got "abc"/);
  assert.match(msg, /MIN_BACKUPS_TO_KEEP must be at least 1/);
  assert.match(msg, /RETRY_COUNT must be at least 1/);
  assert.match(msg, /RETRY_DELAY_SECONDS must be a whole number/);
});

test("a bad health check URL is rejected", () => {
  assert.match(problems({ ...env, HEALTH_CHECK_URL: "hc-ping.com/x" }), /HEALTH_CHECK_URL/);
});

test("missing DB user, password or name is named", () => {
  const msg = problems(env, { datastores: { appbuilder: {} } });
  assert.match(msg, /datastores\.appbuilder\.user/);
  assert.match(msg, /datastores\.appbuilder\.password/);
  assert.match(msg, /datastores\.appbuilder\.database/);
  assert.match(problems(env, {}), /datastores\.appbuilder\.user/);
});

test("several problems are reported together in one error", () => {
  const msg = problems({ ...env, TENANT_UUIDS: "bad", DB_EXPIRATION_IN_DAYS: "x", STORAGE_PATH: "" }, {});
  assert.match(msg, /STORAGE_PATH is required/);
  assert.match(msg, /"bad"/);
  assert.match(msg, /DB_EXPIRATION_IN_DAYS/);
  assert.match(msg, /datastores\.appbuilder\.password/);
});

test("DB_EXPIRATION_IN_DAYS wins over FILE_EXPIRATION_IN_DAYS", () => {
  const s = loadSettings({ ...env, DB_EXPIRATION_IN_DAYS: "10", FILE_EXPIRATION_IN_DAYS: "99" }, ab);
  assert.equal(s.expirationDays, 10);
});

test("FILE_EXPIRATION_IN_DAYS alone still works and logs a note", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { DB_EXPIRATION_IN_DAYS: _unused, ...rest } = env;
  const s = loadSettings({ ...rest, FILE_EXPIRATION_IN_DAYS: "14" }, ab);
  assert.equal(s.expirationDays, 14);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0]!.arguments[0]), /FILE_EXPIRATION_IN_DAYS is the old name/);
});

test("neither expiration name set is a settings error", () => {
  const { DB_EXPIRATION_IN_DAYS: _unused, ...rest } = env;
  assert.match(problems(rest), /DB_EXPIRATION_IN_DAYS is required/);
});
