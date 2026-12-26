import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { verify, healthEndpoint } from "../deploy/verify.mjs";

test("deployment checks only the configured HTTPS host", () => {
  assert.equal(healthEndpoint("collector.example.org"), "https://collector.example.org/api/health");
  for (const host of ["", "https://example.org", "a/b", "a@b", "a..b"]) {
    assert.throws(() => healthEndpoint(host), /COLLECTOR_HOST/);
  }
});

function health(lastSample: number, revision = "target") {
  return Response.json({ ready: true, lastSample, revision, instances: [{ id: "home", ready: true, lastSample }] });
}

function simulate(t: TestContext, responses: Response[], expectedIds = ["home"]) {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const request = t.mock.method(globalThis, "fetch", async () => responses.shift() ?? health(11));
  const run = () => verify("target", expectedIds, "collector.example.org", async () => { now += 3000; });
  return { run, request };
}

test("verification waits for a second, newer sample on the target revision", async t => {
  const { run, request } = simulate(t, [health(10), health(10), health(11)]);
  await run();
  assert.equal(request.mock.callCount(), 3);
});

for (const [name, interruption] of [
  ["HTTP failure", new Response(null, { status: 503 })],
  ["another revision", health(20, "previous")],
  ["unready collector", Response.json({ ready: false, revision: "target", lastSample: 12 })],
] as const) {
  test(`verification needs two fresh readings after ${name}`, async t => {
    const { run, request } = simulate(t, [health(10), interruption, health(11), health(12)]);
    await run();
    assert.equal(request.mock.callCount(), 4);
  });
}

test("verification fails when sampling stalls for the entire timeout", async t => {
  const { run } = simulate(t, []);
  await assert.rejects(run, /Sampling stalled/);
});

test("verification waits for each instance to advance even if the oldest timestamp has changed", async t => {
  const samples = (a: number, b: number) => Response.json({
    ready: true, lastSample: Math.min(a, b), revision: "target",
    instances: [{ id: "a", ready: true, lastSample: a }, { id: "b", ready: true, lastSample: b }],
  });
  const { run, request } = simulate(t, [samples(10, 12), samples(11, 12), samples(11, 13)], ["b", "a"]);
  await run();
  assert.equal(request.mock.callCount(), 3);
});

test("verification rejects missing expected IDs even on the right commit", async t => {
  const { run } = simulate(t, [health(1), health(2)], ["home", "office"]);
  await assert.rejects(run, /Unexpected instance set/);
});

test("mismatched, duplicate and extra instances reset consecutive readings", async t => {
  function sample(lastSample: number, ...ids: string[]) {
    return Response.json({ ready: true, revision: "target", lastSample,
      instances: ids.map(id => ({ id, ready: true, lastSample })) });
  }
  const { run, request } = simulate(t, [
    sample(1, "a", "b"), sample(2, "a", "c"), sample(3, "a", "b"),
    sample(4, "a", "a"), sample(5, "a", "b"), sample(6, "a", "b", "c"),
    sample(7, "b", "a"), sample(8, "a", "b"),
  ], ["a", "b"]);
  await run();
  assert.equal(request.mock.callCount(), 8);
});
