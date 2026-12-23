import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { archivePasses, buildArchive, packMonth } from "../src/pack.ts";
import { streamToZstd } from "../src/pipe.ts";

const T = "11111111-1111-1111-1111-111111111111";

async function setup(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "fcf-pack-"));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, "2026-11", T, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return dir;
}
const ls = (dir: string) => readdir(dir).then((n) => n.sort());
const archiveList = (file: string) =>
  execFileSync("tar", ["-tf", "-"], { input: execFileSync("zstd", ["-dc", file]) })
    .toString()
    .split("\n")
    .filter(Boolean)
    .sort();

test("a good pack leaves a matching archive and index, and removes the folder", async () => {
  const dir = await setup({ b: "2", "sub/a": "1" });
  assert.equal(await packMonth({ filesDir: dir, month: "2026-11" }), "packed");
  assert.deepEqual(await ls(dir), ["2026-11.index.txt", "2026-11.tar.zst"]);
  const index = await readFile(path.join(dir, "2026-11.index.txt"), "utf8");
  assert.equal(index, `${T}/b\n${T}/sub/a\n`);
  assert.deepEqual(archiveList(path.join(dir, "2026-11.tar.zst")), index.trim().split("\n"));
});

test("the archive unpacks to <uuid>/...", async () => {
  const dir = await setup({ a: "hello" });
  await packMonth({ filesDir: dir, month: "2026-11" });
  const dest = await mkdtemp(path.join(tmpdir(), "fcf-unpack-"));
  execFileSync("tar", ["-x", "-C", dest], { input: execFileSync("zstd", ["-dc", path.join(dir, "2026-11.tar.zst")]) });
  assert.equal(await readFile(path.join(dest, T, "a"), "utf8"), "hello");
});

test("a failed pack keeps the folder and leaves no .tmp file", async () => {
  const dir = await setup({ a: "1", b: "2" });
  const locked = path.join(dir, "2026-11", T, "b");
  await chmod(locked, 0o000);
  try {
    await assert.rejects(packMonth({ filesDir: dir, month: "2026-11" }));
  } finally {
    await chmod(locked, 0o644);
  }
  assert.deepEqual(await ls(dir), ["2026-11"]);
  assert.equal(await readFile(locked, "utf8"), "2");
});

test("archive plus a matching leftover folder: the folder is removed", async () => {
  const dir = await setup({ a: "1" });
  await packMonth({ filesDir: dir, month: "2026-11" });
  await mkdir(path.join(dir, "2026-11", T), { recursive: true });
  await writeFile(path.join(dir, "2026-11", T, "a"), "1");
  assert.equal(await packMonth({ filesDir: dir, month: "2026-11" }), "removed-leftover");
  assert.deepEqual(await ls(dir), ["2026-11.index.txt", "2026-11.tar.zst"]);
});

test("archive plus a leftover folder that does not match: both are kept", async () => {
  const dir = await setup({ a: "1" });
  await packMonth({ filesDir: dir, month: "2026-11" });
  await mkdir(path.join(dir, "2026-11", T), { recursive: true });
  await writeFile(path.join(dir, "2026-11", T, "other"), "x");
  await assert.rejects(packMonth({ filesDir: dir, month: "2026-11" }), /differ/);
  assert.deepEqual(await ls(dir), ["2026-11", "2026-11.index.txt", "2026-11.tar.zst"]);
});

test("an empty folder is removed with no archive", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fcf-pack-"));
  await mkdir(path.join(dir, "2026-11", T), { recursive: true });
  assert.equal(await packMonth({ filesDir: dir, month: "2026-11" }), "removed-empty");
  assert.deepEqual(await ls(dir), []);
});

test("buildArchive writes an archive and index that pass, and archivePasses agrees", async () => {
  const src = await mkdtemp(path.join(tmpdir(), "fcf-bsrc-"));
  const dir = await mkdtemp(path.join(tmpdir(), "fcf-bdst-"));
  await mkdir(path.join(src, "u"), { recursive: true });
  await writeFile(path.join(src, "u", "a"), "hello");
  await buildArchive({
    filesDir: dir,
    month: "2026-10",
    files: ["u/a"],
    fill: (tmp) => streamToZstd({ command: "tar", args: ["-C", src, "-cf", "-", "u/a"], outFile: tmp }).then(() => {}),
  });
  assert.equal(await archivePasses(dir, "2026-10"), true);
  assert.deepEqual((await readdir(dir)).sort(), ["2026-10.index.txt", "2026-10.tar.zst"]);
  assert.equal(await readFile(path.join(dir, "2026-10.index.txt"), "utf8"), "u/a\n");
});

test("buildArchive leaves no .tmp file when the stream or the check fails", async () => {
  const src = await mkdtemp(path.join(tmpdir(), "fcf-bsrc-"));
  const dir = await mkdtemp(path.join(tmpdir(), "fcf-bdst-"));
  await mkdir(path.join(src, "u"), { recursive: true });
  await writeFile(path.join(src, "u", "a"), "hello");
  // the archive holds u/a but the index says u/b
  await assert.rejects(
    buildArchive({
      filesDir: dir,
      month: "2026-10",
      files: ["u/b"],
      fill: (tmp) => streamToZstd({ command: "tar", args: ["-C", src, "-cf", "-", "u/a"], outFile: tmp }).then(() => {}),
    }),
  );
  await assert.rejects(
    buildArchive({
      filesDir: dir,
      month: "2026-11",
      files: ["u/a"],
      fill: (tmp) => streamToZstd({ command: "tar", args: ["-C", src, "-cf", "-", "u/nope"], outFile: tmp }).then(() => {}),
    }),
  );
  assert.deepEqual(await readdir(dir), []);
  assert.equal(await archivePasses(dir, "2026-10"), false);
});

test("archivePasses is false for an archive with no index or a different index", async () => {
  const src = await mkdtemp(path.join(tmpdir(), "fcf-bsrc-"));
  const dir = await mkdtemp(path.join(tmpdir(), "fcf-bdst-"));
  await mkdir(path.join(src, "u"), { recursive: true });
  await writeFile(path.join(src, "u", "a"), "hello");
  await streamToZstd({ command: "tar", args: ["-C", src, "-cf", "-", "u/a"], outFile: path.join(dir, "2026-10.tar.zst") });
  assert.equal(await archivePasses(dir, "2026-10"), false);
  await writeFile(path.join(dir, "2026-10.index.txt"), "u/other\n");
  assert.equal(await archivePasses(dir, "2026-10"), false);
});

test("buildArchive creates the files folder when it is missing", async () => {
  const src = await mkdtemp(path.join(tmpdir(), "fcf-bsrc-"));
  const dir = path.join(await mkdtemp(path.join(tmpdir(), "fcf-bdst-")), "files");
  await mkdir(path.join(src, "u"), { recursive: true });
  await writeFile(path.join(src, "u", "a"), "hello");
  await buildArchive({
    filesDir: dir,
    month: "2026-10",
    files: ["u/a"],
    fill: (tmp) => streamToZstd({ command: "tar", args: ["-C", src, "-cf", "-", "u/a"], outFile: tmp }).then(() => {}),
  });
  assert.equal(await archivePasses(dir, "2026-10"), true);
});
