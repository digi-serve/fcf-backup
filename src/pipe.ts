import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";

export type PipeResult = { bytes: number; ms: number };

export type Exit = { code: number | null; signal: string | null; error?: Error };

const MAX_STDERR = 4000;

export function watch(child: ChildProcess): { done: Promise<Exit>; stderr: () => string } {
  let text = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    if (text.length < MAX_STDERR) text += chunk.toString();
  });
  const done = new Promise<Exit>((resolve) => {
    child.on("error", (error) => resolve({ code: null, signal: null, error }));
    child.on("close", (code, signal) => resolve({ code, signal }));
  });
  return { done, stderr: () => text.trim() };
}

export function describe(name: string, exit: Exit, stderr: string): string | null {
  if (exit.error) return `${name} could not start: ${exit.error.message}`;
  if (exit.code === 0) return null;
  const how = exit.signal ? `was killed by ${exit.signal}` : `exited with code ${exit.code}`;
  return `${name} ${how}${stderr ? `: ${stderr}` : ""}`;
}

// Runs `command args`, pipes its stdout through `zstd -T0` into outFile.
// Fails if either side of the pipe fails. Nothing goes through a shell.
export async function streamToZstd(options: {
  command: string;
  args: string[];
  outFile: string;
  env?: NodeJS.ProcessEnv;
  // Written to the producer's stdin, then closed. Without it, stdin is ignored.
  input?: string;
}): Promise<PipeResult> {
  const started = Date.now();
  const producer = spawn(options.command, options.args, {
    env: options.env ?? process.env,
    stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  if (options.input !== undefined) {
    producer.stdin!.on("error", () => {}); // a dead producer is reported by its exit
    producer.stdin!.end(options.input);
  }
  const zstd = spawn("zstd", ["-T0", "-q", "-o", options.outFile], {
    stdio: ["pipe", "ignore", "pipe"],
  });
  const p = watch(producer);
  const z = watch(zstd);

  zstd.stdin!.on("error", () => {}); // a dead zstd is reported by its exit
  producer.stdout!.pipe(zstd.stdin!);

  // If one side dies, stop the other so nothing hangs.
  void p.done.then((exit) => {
    if (exit.error) zstd.stdin!.end();
  });
  void z.done.then((exit) => {
    if (exit.code !== 0) producer.kill();
  });

  const [pExit, zExit] = await Promise.all([p.done, z.done]);
  const problems = [
    describe(options.command, pExit, p.stderr()),
    describe("zstd", zExit, z.stderr()),
  ].filter((m): m is string => m !== null);
  if (problems.length > 0) throw new Error(problems.join("; "));

  const { size } = await stat(options.outFile);
  return { bytes: size, ms: Date.now() - started };
}
