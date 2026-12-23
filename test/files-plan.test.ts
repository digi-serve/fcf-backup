import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { planBackfill, planNewFiles, type ListedFile } from "../src/files-plan.ts";
import { parseListing } from "../src/files.ts";

const T = "11111111-1111-1111-1111-111111111111";
const f = (name: string, size = 3): ListedFile => ({ path: `${T}/${name}`, size, mtimeMs: 0 });
const NOW = new Date("2026-12-23T02:00:00.000Z");

async function filesDir(): Promise<string> {
  return path.join(await mkdtemp(path.join(tmpdir(), "fcf-plan-")), "files");
}
async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

test("empty storage puts every file in the current month", async () => {
  const plan = await planNewFiles({ listing: [f("a"), f("b/c", 5)], filesDir: await filesDir(), now: NOW });
  assert.equal(plan.month, "2026-12");
  assert.deepEqual(plan.copy.map((x) => x.path), [`${T}/a`, `${T}/b/c`]);
  assert.equal(plan.bytes, 8);
});

test("a file in the current month folder with the same size is skipped", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-12", T, "cur"), "abc");
  const plan = await planNewFiles({ listing: [f("cur"), f("new")], filesDir: dir, now: NOW });
  assert.deepEqual(plan.copy.map((x) => x.path), [`${T}/new`]);
});

test("a file in a past month folder with the same size is skipped", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2025-03", T, "old"), "abc");
  await put(path.join(dir, "2026-11", T, "deep/older"), "abcde");
  const plan = await planNewFiles({ listing: [f("old"), f("deep/older", 5), f("new")], filesDir: dir, now: NOW });
  assert.deepEqual(plan.copy.map((x) => x.path), [`${T}/new`]);
});

test("a file in any month folder with the wrong size is planned again", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-12", T, "half"), "ab");
  await put(path.join(dir, "2026-10", T, "grew"), "ab");
  const plan = await planNewFiles({ listing: [f("half"), f("grew")], filesDir: dir, now: NOW });
  assert.deepEqual(plan.copy.map((x) => x.path), [`${T}/half`, `${T}/grew`]);
  assert.equal(plan.month, "2026-12");
});

test("a file with the right size in one month and the wrong size in another is skipped", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-10", T, "a"), "ab");
  await put(path.join(dir, "2026-11", T, "a"), "abc");
  const plan = await planNewFiles({ listing: [f("a")], filesDir: dir, now: NOW });
  assert.equal(plan.copy.length, 0);
});

test("the month rolls over at UTC midnight on the 1st", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-12", T, "a"), "abc");
  const before = await planNewFiles({ listing: [f("a")], filesDir: dir, now: new Date("2026-12-31T23:59:59.999Z") });
  assert.equal(before.copy.length, 0);
  const after = await planNewFiles({ listing: [f("a")], filesDir: dir, now: new Date("2027-01-01T00:00:00.000Z") });
  assert.equal(after.month, "2027-01");
  assert.equal(after.copy.length, 0); // December's folder is now a past month
});

test("files deleted from the container are never planned for removal", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-12", T, "gone"), "abc");
  const plan = await planNewFiles({ listing: [], filesDir: dir, now: NOW });
  assert.deepEqual(plan, { month: "2026-12", copy: [], bytes: 0, skipped: [] });
});

test("a path with a newline is skipped", async () => {
  const plan = await planNewFiles({ listing: [f("bad\nname"), f("ok")], filesDir: await filesDir(), now: NOW });
  assert.deepEqual(plan.copy.map((x) => x.path), [`${T}/ok`]);
  assert.deepEqual(plan.skipped, [`${T}/bad\nname`]);
});

test("parses a NUL-separated listing, even with tabs and newlines in names", () => {
  const out = `5\t1700000000.5\t/data/${T}/a\tb\n\0 7\t1.0\t/data/${T}/c\0`.replace(" 7", "7");
  assert.deepEqual(parseListing(out), [
    { path: `${T}/a\tb\n`, size: 5, mtimeMs: 1700000000500 },
    { path: `${T}/c`, size: 7, mtimeMs: 1000 },
  ]);
});

const at = (name: string, iso: string, size = 3): ListedFile => ({
  path: `${T}/${name}`,
  size,
  mtimeMs: Date.parse(iso),
});

test("backfill groups by modified time and puts the current month and later in the current month", async () => {
  const plan = await planBackfill({
    listing: [
      at("e", "2026-12-22T00:00:00.000Z"),
      at("a", "2026-10-31T23:59:59.000Z"),
      at("b", "2026-11-01T00:00:00.000Z", 5),
      at("c", "2026-11-15T00:00:00.000Z", 7),
      at("d", "2026-12-01T00:00:00.000Z"),
      at("f", "2027-03-01T00:00:00.000Z", 2),
    ],
    filesDir: await filesDir(),
    now: NOW,
  });
  assert.deepEqual(
    plan.months.map((m) => [m.month, m.copy.map((x) => x.path), m.bytes]),
    [
      ["2026-10", [`${T}/a`], 3],
      ["2026-11", [`${T}/b`, `${T}/c`], 12],
      ["2026-12", [`${T}/e`, `${T}/d`, `${T}/f`], 8],
    ],
  );
  assert.equal(plan.bytes, 23);
});

test("backfill leaves out files already in any month folder with the right size", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-10", T, "a"), "abc");
  await put(path.join(dir, "2026-12", T, "b"), "abc"); // in a different month than its mtime
  const plan = await planBackfill({
    listing: [
      at("a", "2026-10-05T00:00:00.000Z"),
      at("b", "2026-11-05T00:00:00.000Z"),
      at("c", "2026-11-06T00:00:00.000Z"),
      at("d", "2026-12-02T00:00:00.000Z"),
    ],
    filesDir: dir,
    now: NOW,
  });
  assert.deepEqual(
    plan.months.map((m) => [m.month, m.copy.map((x) => x.path)]),
    [
      ["2026-11", [`${T}/c`]],
      ["2026-12", [`${T}/d`]],
    ],
  );
  assert.equal(plan.bytes, 6);
});

test("backfill after a full run plans nothing", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-10", T, "a"), "abc");
  await put(path.join(dir, "2026-12", T, "b"), "abc");
  const plan = await planBackfill({
    listing: [at("a", "2026-10-05T00:00:00.000Z"), at("b", "2026-12-05T00:00:00.000Z")],
    filesDir: dir,
    now: NOW,
  });
  assert.deepEqual(plan, { months: [], bytes: 0, skipped: [] });
});

test("backfill plans a wrong-size file again, in its modified-time month", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-10", T, "half"), "a");
  const plan = await planBackfill({ listing: [at("half", "2026-10-05T00:00:00.000Z")], filesDir: dir, now: NOW });
  assert.deepEqual(plan.months.map((m) => [m.month, m.copy.map((x) => x.path)]), [["2026-10", [`${T}/half`]]]);
});

test("backfill skips newline paths", async () => {
  const plan = await planBackfill({
    listing: [at("bad\nx", "2026-10-03T00:00:00.000Z"), at("ok", "2026-10-03T00:00:00.000Z")],
    filesDir: await filesDir(),
    now: NOW,
  });
  assert.deepEqual(plan.months.map((m) => [m.month, m.copy.map((x) => x.path)]), [["2026-10", [`${T}/ok`]]]);
  assert.deepEqual(plan.skipped, [`${T}/bad\nx`]);
});
