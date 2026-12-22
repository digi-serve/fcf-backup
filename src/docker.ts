import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Stops early with a clear error if a tool we shell out to is not on the PATH.
export async function requireTools(tools: string[] = ["docker", "zstd"]): Promise<void> {
  const missing: string[] = [];
  for (const tool of tools) {
    try {
      await execFileAsync(tool, ["--version"]);
    } catch (err) {
      if ((err as { code?: unknown }).code === "ENOENT") missing.push(tool);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Required tool not found on the PATH: ${missing.join(", ")}`);
  }
}

// Finds one container by name filter. Zero or several matches is an error.
export async function findContainer(filter: string): Promise<string> {
  const { stdout } = await execFileAsync("docker", [
    "ps",
    "--filter",
    `name=${filter}`,
    "--format",
    "{{.ID}} {{.Names}}",
  ]);
  const matches = stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (matches.length !== 1) {
    const found = matches.length ? matches.map((m) => m.split(" ")[1] ?? m).join(", ") : "none";
    throw new Error(
      `Expected exactly 1 container matching name filter "${filter}", found ${matches.length}: ${found}`,
    );
  }
  return matches[0]!.split(" ")[0]!;
}

// True if a directory exists inside the container. `test -d` exits 1 when it
// does not. Any other failure (docker down, container gone) is an error.
export async function dirExistsInContainer(
  container: string,
  dir: string,
): Promise<boolean> {
  try {
    await execFileAsync("docker", dockerExecArgs(container, ["test", "-d", dir]));
    return true;
  } catch (err) {
    const e = err as { code?: unknown; stderr?: string; message: string };
    if (e.code === 1) return false;
    throw new Error(`Cannot check ${dir} in container: ${e.stderr?.trim() || e.message}`);
  }
}

// Builds the argument list for `docker exec`. Env names are passed with no
// value (`-e NAME`), so docker copies the value from our own process.
export function dockerExecArgs(
  container: string,
  command: string[],
  envNames: string[] = [],
): string[] {
  return [
    "exec",
    ...envNames.flatMap((name) => ["-e", name]),
    container,
    ...command,
  ];
}
