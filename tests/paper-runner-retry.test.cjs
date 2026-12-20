"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Paper = require("../server/paper-runner.cjs");

function response(status, payload = { ok: true }) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

test("market data request retries a transient network failure and then succeeds", async () => {
  let calls = 0;
  const delays = [];
  const result = await Paper.getJson("https://example.test/market", {
    fetchImpl: async () => {
      calls++;
      if (calls === 1) throw new TypeError("fetch failed");
      return response(200, { data: [1] });
    },
    sleep: async ms => delays.push(ms)
  });
  assert.deepEqual(result, { data: [1] });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [250]);
});

test("market data request retries HTTP 429 and 5xx with bounded exponential delays", async () => {
  let calls = 0;
  const delays = [];
  const result = await Paper.getJson("https://example.test/market", {
    fetchImpl: async () => {
      calls++;
      return calls === 1 ? response(429) : calls === 2 ? response(503) : response(200, { ok: true });
    },
    sleep: async ms => delays.push(ms)
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [250, 500]);
});

test("market data request does not retry permanent client errors", async () => {
  let calls = 0;
  await assert.rejects(
    Paper.getJson("https://example.test/market", {
      fetchImpl: async () => { calls++; return response(400); },
      sleep: async () => assert.fail("permanent HTTP 400 must not sleep or retry")
    }),
    /Market data HTTP 400/
  );
  assert.equal(calls, 1);
});

test("market data request stops after the configured bounded attempt count", async () => {
  let calls = 0;
  const delays = [];
  await assert.rejects(
    Paper.getJson("https://example.test/market", {
      maxAttempts: 3,
      fetchImpl: async () => { calls++; return response(503); },
      sleep: async ms => delays.push(ms)
    }),
    /Market data HTTP 503/
  );
  assert.equal(calls, 3);
  assert.deepEqual(delays, [250, 500]);
});

test("retry classifier only retries transient HTTP and transport failures", () => {
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("busy"), { status: 429 })), true);
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("upstream"), { status: 503 })), true);
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("server boundary"), { status: 599 })), true);
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("invalid HTTP status"), { status: 600 })), false);
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("invalid HTTP status"), { status: 99 })), false);
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("bad request"), { status: 400 })), false);
  assert.equal(Paper.isRetryableMarketError(new TypeError("fetch failed")), true);
  assert.equal(Paper.isRetryableMarketError(new Error("invalid market payload")), false);
});
test("market request slot handoff never allows more than six active requests", async () => {
  for (let i = 0; i < 6; i++) await Paper.acquireMarketSlot();

  let seventhAcquired = false;
  const seventh = Paper.acquireMarketSlot().then(() => { seventhAcquired = true; });
  Paper.releaseMarketSlot();

  let eighthAcquired = false;
  const eighth = Paper.acquireMarketSlot().then(() => { eighthAcquired = true; });
  await seventh;
  await Promise.resolve();
  assert.equal(seventhAcquired, true);
  assert.equal(eighthAcquired, false, "a new request must not steal a slot already handed to a waiter");

  Paper.releaseMarketSlot();
  await eighth;
  assert.equal(eighthAcquired, true);
  for (let i = 0; i < 6; i++) Paper.releaseMarketSlot();
});
