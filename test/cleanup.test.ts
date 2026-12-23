import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { planCleanup, planTenantCleanup } from "../src/cleanup.ts";
import { runFolderName } from "../src/backup.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-22T02:00:00.000Z");
const CURRENT = runFolderName(NOW);

let root: string;
let counter = 0;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "cleanup-test-"));
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

// A fresh db/ folder (inside a fresh tenant folder) for each test.
async function tenantDir(): Promise<string> {
  const dir = path.join(root, `tenant-${counter++}`, "db");
  await mkdir(dir, { recursive: true });
  return dir;
}

function nameDaysAgo(days: number): string {
  return runFolderName(new Date(NOW.getTime() - days * DAY));
}

async function finished(dir: string, name: string): Promise<string> {
  await mkdir(path.join(dir, name));
  await writeFile(path.join(dir, name, "manifest.json"), "{}");
  return name;
}

async function broken(dir: string, name: string): Promise<string> {
  await mkdir(path.join(dir, name));
  await writeFile(path.join(dir, name, "db.sql.zst"), "partial");
  return name;
}

function plan(dir: string, expirationDays = 30, minBackupsToKeep = 3) {
  return planCleanup({
    tenantDir: dir,
    now: NOW,
    currentRun: CURRENT,
    expirationDays,
    minBackupsToKeep,
  });
}

function names(items: { name: string }[]): string[] {
  return items.map((i) => i.name).sort();
}

test("nothing expired: nothing to delete", async () => {
  const dir = await tenantDir();
  await finished(dir, nameDaysAgo(1));
  await finished(dir, nameDaysAgo(10));
  await finished(dir, nameDaysAgo(29));
  assert.deepEqual(await plan(dir), []);
});

test("expired backups are listed with reason expired and the full path", async () => {
  const dir = await tenantDir();
  await finished(dir, nameDaysAgo(1));
  await finished(dir, nameDaysAgo(2));
  await finished(dir, nameDaysAgo(3));
  const old = await finished(dir, nameDaysAgo(40));
  assert.deepEqual(await plan(dir), [
    { name: old, path: path.join(dir, old), reason: "expired" },
  ]);
});

test("some expired but protected by keep-newest", async () => {
  const dir = await tenantDir();
  const a = await finished(dir, nameDaysAgo(1));
  const b = await finished(dir, nameDaysAgo(40));
  const c = await finished(dir, nameDaysAgo(50));
  const d = await finished(dir, nameDaysAgo(60));
  // Keep 3: a, b, c stay (b and c are expired but protected). Only d goes.
  const result = await plan(dir, 30, 3);
  assert.deepEqual(names(result), [d]);
  assert.ok(![a, b, c].some((n) => names(result).includes(n)));
});

test("more finished backups than the keep number, all expired: only the newest N stay", async () => {
  const dir = await tenantDir();
  const kept = [
    await finished(dir, nameDaysAgo(100)),
    await finished(dir, nameDaysAgo(101)),
  ];
  const gone = [
    await finished(dir, nameDaysAgo(102)),
    await finished(dir, nameDaysAgo(103)),
    await finished(dir, nameDaysAgo(104)),
  ];
  const result = await plan(dir, 30, 2);
  assert.deepEqual(names(result), gone.sort());
  assert.ok(result.every((r) => r.reason === "expired"));
  assert.ok(kept.every((k) => !names(result).includes(k)));
});

test("fewer finished backups than the keep number: all kept, however old", async () => {
  const dir = await tenantDir();
  await finished(dir, nameDaysAgo(200));
  await finished(dir, nameDaysAgo(300));
  assert.deepEqual(await plan(dir, 30, 3), []);
});

test("broken folder younger than a day is left alone", async () => {
  const dir = await tenantDir();
  await broken(dir, runFolderName(new Date(NOW.getTime() - 23 * 60 * 60 * 1000)));
  assert.deepEqual(await plan(dir), []);
});

test("broken folder older than a day is listed with reason broken", async () => {
  const dir = await tenantDir();
  const old = await broken(dir, runFolderName(new Date(NOW.getTime() - 25 * 60 * 60 * 1000)));
  assert.deepEqual(await plan(dir), [
    { name: old, path: path.join(dir, old), reason: "broken" },
  ]);
});

test("broken folders are deleted even when they are newer than the keep-newest backups", async () => {
  const dir = await tenantDir();
  await finished(dir, nameDaysAgo(100));
  await finished(dir, nameDaysAgo(101));
  const old = await broken(dir, nameDaysAgo(2));
  assert.deepEqual(names(await plan(dir, 30, 3)), [old]);
});

test("broken folders do not count toward the keep-newest number", async () => {
  const dir = await tenantDir();
  await broken(dir, nameDaysAgo(2));
  const f1 = await finished(dir, nameDaysAgo(90));
  const f2 = await finished(dir, nameDaysAgo(91));
  const result = await plan(dir, 30, 2);
  assert.ok(!names(result).includes(f1));
  assert.ok(!names(result).includes(f2));
});

test("foreign files and folders are never listed", async () => {
  const dir = await tenantDir();
  await writeFile(path.join(dir, "notes.txt"), "hi");
  await writeFile(path.join(dir, "old-backup.tar.gz"), "x");
  await mkdir(path.join(dir, "lost+found"));
  await mkdir(path.join(dir, "2020-01-01"));
  await mkdir(path.join(dir, "2020-01-01T00:00:00.000Z")); // colons: not our naming
  await mkdir(path.join(dir, "2020-13-45T99.99.99.000Z")); // right shape, not a real date
  await mkdir(path.join(dir, "2020-01-01T00.00.00.000Z.bak"));
  // Right name but a file, not a folder.
  await writeFile(path.join(dir, "2020-02-01T00.00.00.000Z"), "x");
  assert.deepEqual(await plan(dir), []);
});

test("the current run folder is never listed, even when broken or old-looking", async () => {
  const dir = await tenantDir();
  await broken(dir, CURRENT);
  assert.deepEqual(await plan(dir), []);

  const dir2 = await tenantDir();
  await finished(dir2, CURRENT);
  await finished(dir2, nameDaysAgo(100));
  await finished(dir2, nameDaysAgo(101));
  await finished(dir2, nameDaysAgo(102));
  // Keep 1: the current run is the newest finished backup, so all old ones go.
  const result = await plan(dir2, 30, 1);
  assert.ok(!names(result).includes(CURRENT));
  assert.equal(result.length, 3);
});

test("a folder dated in the future is left alone", async () => {
  const dir = await tenantDir();
  await broken(dir, runFolderName(new Date(NOW.getTime() + 5 * DAY)));
  assert.deepEqual(await plan(dir), []);
});

test("empty tenant folder gives an empty list", async () => {
  const dir = await tenantDir();
  assert.deepEqual(await plan(dir), []);
});

test("missing tenant folder gives an empty list", async () => {
  assert.deepEqual(await plan(path.join(root, "does-not-exist")), []);
});

test("planning deletes nothing", async () => {
  const dir = await tenantDir();
  const old = await finished(dir, nameDaysAgo(500));
  await finished(dir, nameDaysAgo(1));
  await finished(dir, nameDaysAgo(2));
  await finished(dir, nameDaysAgo(3));
  assert.equal((await plan(dir)).length, 1);
  const { stat } = await import("node:fs/promises");
  assert.ok((await stat(path.join(dir, old, "manifest.json"))).isFile());
});

test("pending current run counts as a kept backup (dry run)", async () => {
  const dir = await tenantDir();
  const a = await finished(dir, nameDaysAgo(100));
  const b = await finished(dir, nameDaysAgo(90));
  const c = await finished(dir, nameDaysAgo(80));
  // Without the new run, the 3 old ones are kept. With it, only 2 can stay.
  const withoutPending = await plan(dir);
  assert.deepEqual(names(withoutPending), []);
  const withPending = await planCleanup({
    tenantDir: dir,
    now: NOW,
    currentRun: CURRENT,
    currentRunPending: true,
    expirationDays: 30,
    minBackupsToKeep: 3,
  });
  assert.deepEqual(names(withPending), [a]);
  assert.ok(b && c);
});

function planTenant(tenant: string, minBackupsToKeep = 3) {
  return planTenantCleanup({
    tenantDir: tenant,
    now: NOW,
    currentRun: CURRENT,
    expirationDays: 30,
    minBackupsToKeep,
  });
}

test("old-layout run folders right under the tenant folder still expire", async () => {
  const db = await tenantDir();
  const tenant = path.dirname(db);
  await finished(tenant, nameDaysAgo(1));
  await finished(tenant, nameDaysAgo(2));
  await finished(tenant, nameDaysAgo(3));
  const old = await finished(tenant, nameDaysAgo(40));
  const result = await planTenant(tenant);
  assert.deepEqual(result, [{ name: old, path: path.join(tenant, old), reason: "expired" }]);
});

test("old-layout folders keep the newest few, however old", async () => {
  const db = await tenantDir();
  const tenant = path.dirname(db);
  await finished(tenant, nameDaysAgo(100));
  await finished(tenant, nameDaysAgo(101));
  const gone = await finished(tenant, nameDaysAgo(102));
  assert.deepEqual(names(await planTenant(tenant, 2)), [gone]);
});

test("both places are planned and db/ and files/ are never listed", async () => {
  const db = await tenantDir();
  const tenant = path.dirname(db);
  await mkdir(path.join(tenant, "files", "2020-01"), { recursive: true });
  await finished(db, nameDaysAgo(1));
  await finished(db, nameDaysAgo(2));
  await finished(db, nameDaysAgo(3));
  const newGone = await finished(db, nameDaysAgo(60));
  await finished(tenant, nameDaysAgo(1));
  await finished(tenant, nameDaysAgo(2));
  await finished(tenant, nameDaysAgo(3));
  const oldGone = await finished(tenant, nameDaysAgo(70));
  const result = await planTenant(tenant);
  assert.deepEqual(names(result), [newGone, oldGone].sort());
  assert.ok(result.every((r) => path.basename(r.path) !== "db" && path.basename(r.path) !== "files"));
});

test("a tenant folder with no db/ folder yet plans only the old layout", async () => {
  const tenant = path.join(root, `tenant-${counter++}`);
  await mkdir(tenant);
  const old = await broken(tenant, nameDaysAgo(5));
  assert.deepEqual(names(await planTenant(tenant)), [old]);
});
