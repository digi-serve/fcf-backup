import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPing, healthUrlFromEnv, sendPing } from "../src/healthcheck.ts";
import { hideSecret } from "../src/log.ts";

function fakeFetch(result: { ok: boolean; status: number } | Error = { ok: true, status: 200 }) {
  const calls: { url: string; body: string }[] = [];
  const fn = async (url: string, init: { body: string }) => {
    calls.push({ url, body: init.body });
    if (result instanceof Error) throw result;
    return result;
  };
  return { calls, fn };
}

const URL_ = "https://hc-ping.com/abc";

test("all tenants worked: success ping", () => {
  const ping = buildPing({ kind: "tenants", results: [{ tenant: "a" }, { tenant: "b" }] });
  assert.equal(ping.fail, false);
});

test("a failed tenant: fail ping naming each failed tenant and its error", () => {
  const ping = buildPing({
    kind: "tenants",
    results: [{ tenant: "a", error: "dump died" }, { tenant: "b" }, { tenant: "c", error: "no space" }],
  });
  assert.equal(ping.fail, true);
  assert.match(ping.body, /a: dump died/);
  assert.match(ping.body, /c: no space/);
  assert.doesNotMatch(ping.body, /b:/);
});

test("setup error: fail ping with the error", () => {
  const ping = buildPing({ kind: "setup", error: "docker not found" });
  assert.equal(ping.fail, true);
  assert.match(ping.body, /docker not found/);
});

test("sendPing posts once, success to the base URL and fail to /fail", async () => {
  const ok = fakeFetch();
  await sendPing(URL_, { kind: "tenants", results: [{ tenant: "a" }] }, ok.fn);
  assert.deepEqual(ok.calls.map((c) => c.url), [URL_]);

  const bad = fakeFetch();
  await sendPing(URL_ + "/", { kind: "setup", error: "boom" }, bad.fn);
  assert.deepEqual(bad.calls.map((c) => c.url), [URL_ + "/fail"]);
});

test("no URL: nothing is sent and it does not throw", async () => {
  const f = fakeFetch();
  await sendPing(undefined, { kind: "setup", error: "x" }, f.fn);
  assert.equal(f.calls.length, 0);
});

test("a network error or a refused ping does not throw", async () => {
  await sendPing(URL_, { kind: "setup", error: "x" }, fakeFetch(new Error("offline")).fn);
  await sendPing(URL_, { kind: "setup", error: "x" }, fakeFetch({ ok: false, status: 500 }).fn);
});

test("the body never contains a hidden secret", async () => {
  hideSecret("hunter2-secret");
  const f = fakeFetch();
  await sendPing(URL_, { kind: "tenants", results: [{ tenant: "a", error: "access denied, using password hunter2-secret" }] }, f.fn);
  assert.equal(f.calls.length, 1);
  assert.doesNotMatch(f.calls[0]!.body, /hunter2-secret/);
});

test("healthUrlFromEnv ignores empty or bad values", () => {
  assert.equal(healthUrlFromEnv({}), undefined);
  assert.equal(healthUrlFromEnv({ HEALTH_CHECK_URL: "nope" }), undefined);
  assert.equal(healthUrlFromEnv({ HEALTH_CHECK_URL: ` ${URL_} ` }), URL_);
});
