import { spawn } from "node:child_process";
import { readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, streamToZstd, watch } from "./pipe.ts";

export type PackResult = "packed" | "removed-empty" | "removed-leftover";

// Runs a command and returns its stdout. Fails with the command's stderr.
function capture(command: string, args: string[]): Promise<string> {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  const w = watch(child);
  const chunks: Buffer[] = [];
  child.stdout!.on("data", (c: Buffer) => chunks.push(c));
  return w.done.then((exit) => {
    const problem = describe(command, exit, w.stderr());
    if (problem) throw new Error(problem);
    return Buffer.concat(chunks).toString("utf8");
  });
}

// Every regular file under a month folder, relative to it, sorted.
export async function listFolderFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(abs: string, rel: string): Promise<void> {
    for (const entry of await readdir(abs, { withFileTypes: true })) {
      const relPath = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) await walk(path.join(abs, entry.name), relPath);
      else if (entry.isFile()) out.push(relPath);
    }
  }
  await walk(dir, "");
  return out.sort();
}

// The file paths inside a .tar.zst, sorted. Runs `zstd -t` first.
export async function listArchive(archive: string): Promise<string[]> {
  await capture("zstd", ["-t", "-q", archive]);
  const tar = spawn("tar", ["-tf", "-"], { stdio: ["pipe", "pipe", "pipe"] });
  const zstd = spawn("zstd", ["-dc", "-q", archive], { stdio: ["ignore", "pipe", "pipe"] });
  const t = watch(tar);
  const z = watch(zstd);
  tar.stdin!.on("error", () => {});
  zstd.stdout!.pipe(tar.stdin!);
  const chunks: Buffer[] = [];
  tar.stdout!.on("data", (c: Buffer) => chunks.push(c));
  const [te, ze] = await Promise.all([t.done, z.done]);
  const problems = [describe("zstd", ze, z.stderr()), describe("tar", te, t.stderr())].filter(
    (m): m is string => m !== null,
  );
  if (problems.length > 0) throw new Error(problems.join("; "));
  return Buffer.concat(chunks)
    .toString("utf8")
    .split("\n")
    .filter((l) => l !== "" && !l.endsWith("/"))
    .sort();
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

// Packs files/<month>/ into files/<month>.tar.zst with files/<month>.index.txt.
// The folder is deleted only after the archive tests fine and its file list
// matches the index. Any failure removes the temp files, leaves the folder
// alone and throws.
export async function packMonth(options: { filesDir: string; month: string }): Promise<PackResult> {
  const { filesDir, month } = options;
  const folder = path.join(filesDir, month);
  const archive = path.join(filesDir, `${month}.tar.zst`);
  const index = path.join(filesDir, `${month}.index.txt`);
  const tmpArchive = `${archive}.tmp`;
  const tmpIndex = `${index}.tmp`;

  const files = await listFolderFiles(folder);

  if (await exists(archive)) {
    // Left over from a crash between rename and delete. Delete the folder only
    // if the archive holds exactly the same files.
    const inArchive = await listArchive(archive);
    if (!sameList(inArchive, files)) {
      throw new Error(`${month}: archive and folder differ, keeping both`);
    }
    if (!(await exists(index))) await writeFile(index, files.map((f) => f + "\n").join(""));
    await rm(folder, { recursive: true, force: true });
    return "removed-leftover";
  }

  if (files.length === 0) {
    await rm(folder, { recursive: true, force: true });
    return "removed-empty";
  }

  try {
    await writeFile(tmpIndex, files.map((f) => f + "\n").join(""));
    await streamToZstd({
      command: "tar",
      args: ["-C", folder, "-cf", "-", "-T", tmpIndex],
      outFile: tmpArchive,
    });
    const inArchive = await listArchive(tmpArchive);
    if (!sameList(inArchive, files)) throw new Error(`${month}: archive file list does not match the index`);
    // Index first: a crash after this leaves the folder and the index, and the
    // next night packs again.
    await rename(tmpIndex, index);
    await rename(tmpArchive, archive);
  } catch (err) {
    await rm(tmpArchive, { force: true });
    await rm(tmpIndex, { force: true });
    throw err;
  }
  await rm(folder, { recursive: true, force: true });
  return "packed";
}
