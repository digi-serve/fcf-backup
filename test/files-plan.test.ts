import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { planNewFiles, type ListedFile } from "../src/files-plan.ts";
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

test("files in an index or the current folder are skipped", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-10.index.txt"), `${T}/old\n`);
  await put(path.join(dir, "2026-12", T, "cur"), "abc");
  const plan = await planNewFiles({ listing: [f("old"), f("cur"), f("new")], filesDir: dir, now: NOW });
  assert.deepEqual(plan.copy.map((x) => x.path), [`${T}/new`]);
});

test("a wrong-size file in the current folder is planned again", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-12", T, "half"), "ab");
  const plan = await planNewFiles({ listing: [f("half", 3)], filesDir: dir, now: NOW });
  assert.deepEqual(plan.copy.map((x) => x.path), [`${T}/half`]);
});

test("the month rolls over at UTC midnight on the 1st", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-12", T, "a"), "abc");
  const before = await planNewFiles({ listing: [f("a")], filesDir: dir, now: new Date("2026-12-31T23:59:59.999Z") });
  assert.equal(before.copy.length, 0);
  const after = await planNewFiles({ listing: [f("a")], filesDir: dir, now: new Date("2027-01-01T00:00:00.000Z") });
  assert.equal(after.month, "2027-01");
  assert.equal(after.copy.length, 0); // December's folder is now a past month
  assert.deepEqual(after.pack, ["2026-12"]);
});

test("files deleted from the container are never planned for removal", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-12", T, "gone"), "abc");
  const plan = await planNewFiles({ listing: [], filesDir: dir, now: NOW });
  assert.deepEqual(plan, { month: "2026-12", copy: [], bytes: 0, pack: [], skipped: [] });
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

test("a past-month folder is planned for packing, and its files are not copied again", async () => {
  const dir = await filesDir();
  await put(path.join(dir, "2026-11", T, "old"), "abc");
  await mkdir(path.join(dir, "2026-12", T), { recursive: true });
  const plan = await planNewFiles({ listing: [f("old"), f("new")], filesDir: dir, now: NOW });
  assert.deepEqual(plan.pack, ["2026-11"]);
  assert.deepEqual(plan.copy.map((x) => x.path), [`${T}/new`]);
});
