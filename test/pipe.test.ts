import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { streamToZstd } from "../src/pipe.ts";
import { dockerExecArgs } from "../src/docker.ts";
import { runFolderName } from "../src/backup.ts";

async function tmp(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "fcf-pipe-"));
}

test("streams a command into a zstd file and reports bytes", async () => {
  const out = path.join(await tmp(), "out.zst");
  const result = await streamToZstd({
    command: "node",
    args: ["-e", "process.stdout.write('hello '.repeat(1000))"],
    outFile: out,
  });
  assert.ok(result.bytes > 0);
  const text = execFileSync("zstd", ["-dc", out]).toString();
  assert.equal(text, "hello ".repeat(1000));
});

test("fails with stderr text when the command fails", async () => {
  const out = path.join(await tmp(), "out.zst");
  await assert.rejects(
    streamToZstd({
      command: "node",
      args: ["-e", "console.error('boom'); process.exit(3)"],
      outFile: out,
    }),
    /code 3: boom/,
  );
});

test("fails when the command does not exist", async () => {
  const out = path.join(await tmp(), "out.zst");
  await assert.rejects(
    streamToZstd({ command: "no-such-tool-xyz", args: [], outFile: out }),
    /could not start/,
  );
});

test("docker exec passes env by name only", () => {
  const args = dockerExecArgs("abc", ["mysqldump", "db"], ["MYSQL_PWD"]);
  assert.deepEqual(args, ["exec", "-e", "MYSQL_PWD", "abc", "mysqldump", "db"]);
});

test("run folder name is UTC ISO with dots instead of colons", () => {
  assert.equal(
    runFolderName(new Date("2026-12-22T02:00:00.000Z")),
    "2026-12-22T02.00.00.000Z",
  );
});

test("an empty tar stream gives a valid, empty archive", async () => {
  const dir = await tmp();
  const out = path.join(dir, "files.tar.zst");
  await streamToZstd({ command: "tar", args: ["-cf", "-", "-T", "/dev/null"], outFile: out });
  const tar = execFileSync("zstd", ["-dc", out]);
  const listing = execFileSync("tar", ["-tf", "-"], { input: tar }).toString();
  assert.equal(listing, "");
});

test("a tar stream round-trips through zstd and tar", async () => {
  const src = await tmp();
  await mkdir(path.join(src, "uuid-1"));
  await writeFile(path.join(src, "uuid-1", "a.txt"), "hi");
  const out = path.join(await tmp(), "files.tar.zst");
  await streamToZstd({ command: "tar", args: ["-C", src, "-cf", "-", "uuid-1"], outFile: out });
  const dest = await tmp();
  execFileSync("tar", ["-x", "-C", dest], { input: execFileSync("zstd", ["-dc", out]) });
  assert.equal(await readFile(path.join(dest, "uuid-1", "a.txt"), "utf8"), "hi");
});

test("a failing tar fails the stream", async () => {
  const out = path.join(await tmp(), "files.tar.zst");
  await assert.rejects(
    streamToZstd({ command: "tar", args: ["-C", "/nonexistent-xyz", "-cf", "-", "x"], outFile: out }),
    /tar .*code/,
  );
});
