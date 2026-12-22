import { test } from "node:test";
import assert from "node:assert/strict";
import { withRetries } from "../src/retry.ts";

function fakeWait() {
  const waits: number[] = [];
  return { waits, wait: async (ms: number) => void waits.push(ms) };
}

test("success on the first try", async () => {
  const { waits, wait } = fakeWait();
  const out = await withRetries(async () => "ok", { tries: 3, delayMs: 1000, wait });
  assert.equal(out.ok, true);
  assert.equal(out.ok && out.value, "ok");
  assert.equal(out.attempts.length, 1);
  assert.equal(out.attempts[0]!.error, undefined);
  assert.deepEqual(waits, []);
});

test("failure then success records the failed try", async () => {
  const { waits, wait } = fakeWait();
  let n = 0;
  const out = await withRetries(
    async () => {
      if (++n === 1) throw new Error("db busy");
      return n;
    },
    { tries: 3, delayMs: 500, wait },
  );
  assert.equal(out.ok, true);
  assert.equal(out.attempts.length, 2);
  assert.equal(out.attempts[0]!.error?.message, "db busy");
  assert.equal(out.attempts[1]!.error, undefined);
  assert.ok(out.attempts[0]!.at instanceof Date);
  assert.deepEqual(waits, [500]);
});

test("failure on every try reports the final error once", async () => {
  const { waits, wait } = fakeWait();
  let n = 0;
  const out = await withRetries(
    async () => {
      throw new Error(`fail ${++n}`);
    },
    { tries: 3, delayMs: 10, wait },
  );
  assert.equal(out.ok, false);
  assert.equal(!out.ok && out.error.message, "fail 3");
  assert.equal(out.attempts.length, 3);
  assert.deepEqual(
    out.attempts.map((a) => a.error?.message),
    ["fail 1", "fail 2", "fail 3"],
  );
});

test("waits between tries, not after the last", async () => {
  const { waits, wait } = fakeWait();
  await withRetries(
    async () => {
      throw new Error("x");
    },
    { tries: 4, delayMs: 7, wait },
  );
  assert.deepEqual(waits, [7, 7, 7]);
});

test("passes the try number to the task", async () => {
  const { wait } = fakeWait();
  const seen: number[] = [];
  await withRetries(
    async (attempt) => {
      seen.push(attempt);
      throw new Error("x");
    },
    { tries: 2, delayMs: 0, wait },
  );
  assert.deepEqual(seen, [1, 2]);
});
