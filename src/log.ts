// Timestamped log lines and a step timer. Secrets added with hideSecret()
// are replaced before anything is printed.

const secrets = new Set<string>();

export function hideSecret(value: string): void {
  if (value) secrets.add(value);
}

export function redact(text: string): string {
  let out = text;
  for (const secret of secrets) out = out.split(secret).join("***");
  return out;
}

function line(message: string): string {
  return `${new Date().toISOString()} ${redact(message)}`;
}

export function info(message: string): void {
  console.log(line(message));
}

export function warn(message: string): void {
  console.warn(line(`WARN ${message}`));
}

export function error(message: string): void {
  console.error(line(`ERROR ${message}`));
}

export function formatMs(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

// 1536 -> "1.5 KB". Uses 1024 steps, shows plain bytes under 1 KB.
export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return i === 0 ? `${n} B` : `${n.toFixed(1)} ${units[i]}`;
}

// Runs a step, logs how long it took, and returns the result and the time.
export async function timeStep<T>(
  name: string,
  fn: () => Promise<T>,
): Promise<{ result: T; ms: number }> {
  info(`${name}: start`);
  const started = Date.now();
  try {
    const result = await fn();
    const ms = Date.now() - started;
    info(`${name}: done in ${formatMs(ms)}`);
    return { result, ms };
  } catch (err) {
    error(`${name}: failed after ${formatMs(Date.now() - started)}`);
    throw err;
  }
}
