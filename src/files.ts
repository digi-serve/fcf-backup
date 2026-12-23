import { spawn } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { dirExistsInContainer, dockerExecArgs } from "./docker.ts";
import type { FilesPlan, ListedFile } from "./files-plan.ts";
import { describe, watch } from "./pipe.ts";

export const FILES_ROOT = "/data";

// Parses `find -printf '%s\t%T@\t%p\0'` output. Paths are made relative to /data.
export function parseListing(output: Buffer | string, root = FILES_ROOT): ListedFile[] {
  const text = typeof output === "string" ? output : output.toString("utf8");
  const files: ListedFile[] = [];
  for (const record of text.split("\0")) {
    if (record === "") continue;
    const a = record.indexOf("\t");
    const b = record.indexOf("\t", a + 1);
    if (a < 0 || b < 0) throw new Error(`Unexpected file listing line: ${record.slice(0, 80)}`);
    const size = Number(record.slice(0, a));
    const mtime = Number(record.slice(a + 1, b));
    let p = record.slice(b + 1);
    if (p.startsWith(`${root}/`)) p = p.slice(root.length + 1);
    if (!Number.isFinite(size) || !Number.isFinite(mtime)) {
      throw new Error(`Unexpected file listing line: ${record.slice(0, 80)}`);
    }
    files.push({ path: p, size, mtimeMs: Math.floor(mtime * 1000) });
  }
  return files;
}

// One `docker exec`: every regular file of a tenant with size and modified
// time. A missing folder gives an empty list.
export async function listTenantFiles(container: string, tenant: string): Promise<ListedFile[]> {
  const dir = `${FILES_ROOT}/${tenant}`;
  if (!(await dirExistsInContainer(container, dir))) return [];
  const args = dockerExecArgs(container, ["find", dir, "-type", "f", "-printf", "%s\\t%T@\\t%p\\0"]);
  const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
  const w = watch(child);
  const chunks: Buffer[] = [];
  child.stdout!.on("data", (c: Buffer) => chunks.push(c));
  const exit = await w.done;
  const problem = describe("docker exec find", exit, w.stderr());
  if (problem) throw new Error(problem);
  return parseListing(Buffer.concat(chunks));
}

// Streams the planned files out of the container with tar (list on stdin,
// NUL-separated) and unpacks them into destDir.
async function tarCopy(container: string, paths: string[], destDir: string): Promise<void> {
  await mkdir(destDir, { recursive: true });
  const producer = spawn(
    "docker",
    ["exec", "-i", container, "tar", "-C", FILES_ROOT, "--null", "-T", "-", "-cf", "-"],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const consumer = spawn("tar", ["-xf", "-", "-C", destDir], { stdio: ["pipe", "ignore", "pipe"] });
  const p = watch(producer);
  const c = watch(consumer);
  producer.stdin!.on("error", () => {});
  consumer.stdin!.on("error", () => {});
  producer.stdout!.pipe(consumer.stdin!);
  producer.stdin!.end(paths.map((x) => x + "\0").join(""));
  void p.done.then((e) => {
    if (e.error) consumer.stdin!.end();
  });
  void c.done.then((e) => {
    if (e.code !== 0) producer.kill();
  });
  const [pe, ce] = await Promise.all([p.done, c.done]);
  const problems = [describe("docker exec tar", pe, p.stderr()), describe("tar", ce, c.stderr())].filter(
    (m): m is string => m !== null,
  );
  if (problems.length > 0) throw new Error(problems.join("; "));
}

export type FilesResult = { filesCopied: number; bytesCopied: number; monthsPacked: number };

// Copies the planned files into files/<month>/ and checks every size against
// the listing. A bad file is removed and fails the step, so the next try
// copies it again.
export async function copyPlannedFiles(options: {
  container: string;
  plan: FilesPlan;
  filesDir: string;
}): Promise<FilesResult> {
  const { container, plan, filesDir } = options;
  if (plan.copy.length === 0) return { filesCopied: 0, bytesCopied: 0, monthsPacked: 0 };
  const dest = path.join(filesDir, plan.month);
  await tarCopy(container, plan.copy.map((f) => f.path), dest);

  const bad: string[] = [];
  for (const file of plan.copy) {
    const target = path.join(dest, file.path);
    let size: number | undefined;
    try {
      size = (await stat(target)).size;
    } catch {
      size = undefined;
    }
    if (size !== file.size) {
      bad.push(`${file.path} (expected ${file.size}, got ${size ?? "missing"})`);
      await rm(target, { force: true });
    }
  }
  if (bad.length > 0) {
    throw new Error(`${bad.length} copied file(s) had the wrong size and were removed: ${bad.slice(0, 5).join(", ")}`);
  }
  return { filesCopied: plan.copy.length, bytesCopied: plan.bytes, monthsPacked: 0 };
}
