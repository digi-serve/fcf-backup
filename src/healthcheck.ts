import { redact, error, info, warn } from "./log.ts";

// What the run looked like at the end. The ping is built from this.
export type RunReport =
  | { kind: "tenants"; results: { tenant: string; error?: string }[] }
  | { kind: "setup"; error: string };

export type Ping = { fail: boolean; body: string };

// Healthchecks keeps the first 100 kB of a body. We stay far below that.
const MAX_BODY = 4000;

// Pure: decides if the ping is green or red, and what it says.
export function buildPing(report: RunReport): Ping {
  if (report.kind === "setup") {
    return { fail: true, body: cut(`Backup stopped during setup: ${report.error}`) };
  }
  const failed = report.results.filter((r) => r.error !== undefined);
  if (failed.length === 0) {
    return { fail: false, body: `All ${report.results.length} tenants backed up.` };
  }
  const lines = failed.map((r) => `${r.tenant}: ${r.error}`);
  return {
    fail: true,
    body: cut(`${failed.length} of ${report.results.length} tenants failed:\n${lines.join("\n")}`),
  };
}

function cut(text: string): string {
  return text.length <= MAX_BODY ? text : text.slice(0, MAX_BODY) + "\n...(cut)";
}

type FetchLike = (url: string, init: { method: string; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number }>;

// Sends exactly one ping. Never throws: a network problem is logged and the
// run keeps its own exit code. With no URL it only warns that alerts are off.
export async function sendPing(
  url: string | undefined,
  report: RunReport,
  fetchFn: FetchLike = fetch,
): Promise<void> {
  if (!url) {
    warn("No HEALTH_CHECK_URL is set, so no alert will be sent for this run");
    return;
  }
  const ping = buildPing(report);
  const target = ping.fail ? `${url.replace(/\/+$/, "")}/fail` : url;
  try {
    const res = await fetchFn(target, {
      method: "POST",
      body: redact(ping.body),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) info(`Sent ${ping.fail ? "fail" : "success"} ping`);
    else error(`Healthchecks ping was refused with status ${res.status}`);
  } catch (err) {
    // Never print the URL: it holds the check's secret id.
    error(`Could not send ping: ${(err as Error).message}`);
  }
}

// The URL as far as we can read it before settings are checked, so a settings
// problem can still send a red ping.
export function healthUrlFromEnv(env: Record<string, string | undefined>): string | undefined {
  const raw = env["HEALTH_CHECK_URL"]?.trim();
  return raw && /^https?:\/\/\S+$/.test(raw) ? raw : undefined;
}
