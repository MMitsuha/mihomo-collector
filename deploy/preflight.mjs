import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { healthEndpoint } from "./verify.mjs";
import { parseConfig } from "../lib/config.ts";

// Keep the configuration and its credentials out of job artifacts.
healthEndpoint(process.env.COLLECTOR_HOST);
const node = process.env.KUBE_NODE_NAME;
if (!node || !/^[a-z0-9](?:[a-z0-9.-]{0,61}[a-z0-9])?$/.test(node)) {
  throw new Error("Invalid KUBE_NODE_NAME");
}
const file = process.env.COLLECTOR_CONFIG;
if (!file) throw new Error("Missing COLLECTOR_CONFIG file");
const contents = readFileSync(file);
const { instances } = parseConfig(contents.toString("utf8"), "/app");
const hash = createHash("sha256").update(contents).digest("hex");
writeFileSync("config.sha256", hash + "\n", { mode: 0o600 });
writeFileSync("expected-instances.json", JSON.stringify(instances.map(item => item.id)), { mode: 0o600 });
console.log(`Validated configuration for ${instances.length} instance(s)`);
