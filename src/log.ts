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
