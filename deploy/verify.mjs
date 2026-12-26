import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

export function healthEndpoint(host) {
  if (!host || host.length > 253 || !host.split(".").every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) {
    throw new Error("Invalid COLLECTOR_HOST");
  }
  return `https://${host}/api/health`;
}

export async function verify(expectedRevision, expectedIds, host, pause = () => wait(3000)) {
  if (!expectedRevision) throw new Error("Missing deployment revision");
  if (!Array.isArray(expectedIds) || !expectedIds.length || expectedIds.some(id => typeof id !== "string" || !id) ||
      new Set(expectedIds).size !== expectedIds.length) throw new Error("Invalid expected instance IDs");
  const healthUrl = healthEndpoint(host);
  const deadline = Date.now() + 120000;
  let firstSamples;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(healthUrl, {
        redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`Health check returned HTTP ${response.status}`);
      const { ready, revision, instances } = await response.json();
      if (revision !== expectedRevision) throw new Error("Waiting for the requested revision");
      if (!Array.isArray(instances) || instances.length !== expectedIds.length) {
        throw new Error("Unexpected instance set");
      }
      const samples = new Map(instances.map(item => [item.id, item.lastSample]));
      if (expectedIds.some(id => !samples.has(id))) throw new Error("Unexpected instance set");
      if (!ready || instances.some(item => !item.ready || !Number.isSafeInteger(item.lastSample))) {
        throw new Error("No live sample");
      }
      if (!firstSamples) firstSamples = samples;
      else if (expectedIds.every(id => samples.get(id) > firstSamples.get(id))) return;
      lastError = new Error("Sampling stalled");
    } catch (error) {
      firstSamples = undefined;
      lastError = error;
    }
    await pause();
  }
  throw lastError;
}

if (import.meta.main) {
  const ids = JSON.parse(readFileSync("expected-instances.json", "utf8"));
  await verify(process.env.CI_COMMIT_SHA, ids, process.env.COLLECTOR_HOST);
  console.log("Verified HTTPS and consecutive live samples on the deployed revision");
}
