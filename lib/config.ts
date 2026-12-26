import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export type InstanceConfig = {
  id: string;
  name: string;
  endpoint: string;
  secret: string;
  intervalMs: number;
  retentionDays: number;
  transport?: "http" | "ws" | "auto";
  rollupAfterDays?: number;
  billingDay?: number;
};

const ALLOWED_TRANSPORTS = new Set(["http", "ws", "auto"]);

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkFields(value: Record<string, unknown>, allowed: string[], at: string) {
  for (const key of Object.keys(value)) {
    if (allowed.includes(key)) continue;
    const replacement = key === "interval" ? "intervalMs" : key === "retention" ? "retentionDays" : undefined;
    if (replacement) throw new Error(`${at}.${key} 请改用 ${replacement}。`);
    throw new Error(`${at} 含有未知字段 ${JSON.stringify(key)}。`);
  }
}

function instanceConfig(value: unknown, index: number): InstanceConfig {
  const at = `instances[${index}]`;
  if (!object(value)) throw new Error(`${at} 必须是对象。`);
  checkFields(
    value,
    ["id", "name", "endpoint", "secret", "intervalMs", "retentionDays", "transport", "rollupAfterDays", "billingDay"],
    at,
  );
  const { id, name = id, endpoint, secret = "", intervalMs = 2000, retentionDays = 90 } = value;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new Error(`${at}.id 必须是 1–64 位字母、数字、下划线或短横线。`);
  }
  if (typeof name !== "string" || !name.trim()) throw new Error(`${at}.name 不能为空。`);
  if (typeof intervalMs !== "number" || !Number.isInteger(intervalMs) || intervalMs < 1000 || intervalMs > 60000) {
    throw new Error(`${at}.intervalMs 应为 1000–60000 的整数。`);
  }
  if (typeof retentionDays !== "number" || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new Error(`${at}.retentionDays 应为 1–3650 的整数。`);
  }
  if (typeof secret !== "string" || /[^\t\x20-\x7e\x80-\xff]/.test(secret)) throw new Error(`${at}.secret 格式无效。`);
  const address = new Error(`${at}.endpoint 应为 HTTP 或 HTTPS 控制器地址，不含账号、查询参数或锚点。`);
  if (typeof endpoint !== "string" || !/^https?:\/\//i.test(endpoint) || !URL.canParse(endpoint)) throw address;
  const url = new URL(endpoint);
  if (url.username || url.password || /[?#]/.test(url.href)) throw address;

  const result: InstanceConfig = {
    id,
    name: name.trim(),
    endpoint: url.href.replace(/\/+$/, ""),
    secret,
    intervalMs,
    retentionDays,
  };

  if (Object.hasOwn(value, "transport") && value.transport !== undefined) {
    if (typeof value.transport !== "string" || !ALLOWED_TRANSPORTS.has(value.transport)) {
      throw new Error(`${at}.transport 应为 "http"、"ws" 或 "auto"。`);
    }
    result.transport = value.transport as "http" | "ws" | "auto";
  }

  if (Object.hasOwn(value, "rollupAfterDays") && value.rollupAfterDays !== undefined) {
    if (
      typeof value.rollupAfterDays !== "number" ||
      !Number.isInteger(value.rollupAfterDays) ||
      value.rollupAfterDays < 0 ||
      value.rollupAfterDays > 3650
    ) {
      throw new Error(`${at}.rollupAfterDays 应为 0–3650 的整数。`);
    }
    result.rollupAfterDays = value.rollupAfterDays;
  }

  if (Object.hasOwn(value, "billingDay") && value.billingDay !== undefined) {
    if (
      typeof value.billingDay !== "number" ||
      !Number.isInteger(value.billingDay) ||
      value.billingDay < 1 ||
      value.billingDay > 31
    ) {
      throw new Error(`${at}.billingDay 应为 1–31 的整数。`);
    }
    result.billingDay = value.billingDay;
  }

  return result;
}

function readOptional(file: string) {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function parseJson(text: string, file: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // JSON.parse errors may include part of a secret.
    throw new Error(`${file} 不是有效的 JSON 文件。`);
  }
}

export function loadConfig(root = process.cwd()) {
  const text = readOptional(resolve(root, "config.json"));
  if (text !== undefined) return parseConfig(text, root);

  const dataDir = resolve(root, "data");
  const legacyText = readOptional(resolve(dataDir, "settings.json"));
  if (legacyText === undefined) return { dataDir, managed: false, instances: [] };
  const legacy = parseJson(legacyText, "data/settings.json");
  if (!object(legacy)) throw new Error("data/settings.json 格式无效。");
  checkFields(legacy, ["endpoint", "secret", "interval", "retention"], "data/settings.json");
  const instance = instanceConfig({
    id: "default", name: "默认实例", endpoint: legacy.endpoint, secret: legacy.secret,
    intervalMs: legacy.interval, retentionDays: legacy.retention,
  }, 0);
  return { dataDir, managed: false, instances: [instance] };
}

export function parseConfig(text: string, root: string) {
  const config = parseJson(text, "config.json");
  if (!object(config) || !Array.isArray(config.instances) || !config.instances.length) {
    throw new Error("config.json 的 instances 必须是非空数组。");
  }
  checkFields(config, ["dataDir", "instances"], "config.json");
  const { dataDir = "./data" } = config;
  if (typeof dataDir !== "string" || !dataDir.trim() || dataDir.includes("\0")) throw new Error("config.json 的 dataDir 必须是非空目录路径。");
  const instances = config.instances.map(instanceConfig);
  const ids = new Set<string>();
  const endpoints = new Set<string>();
  for (const [index, { id, endpoint }] of instances.entries()) {
    if (ids.has(id)) throw new Error(`instances[${index}].id 重复。`);
    if (endpoints.has(endpoint)) throw new Error(`instances[${index}].endpoint 重复，不能重复采集同一控制器。`);
    ids.add(id);
    endpoints.add(endpoint);
  }
  return { dataDir: resolve(root, dataDir), managed: true, instances };
}
