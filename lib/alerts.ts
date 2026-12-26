import type { DatabaseSync } from "node:sqlite";
import { validateWebhookUrl, type MetaStore } from "./meta.ts";
import { isDirectNode, type AlertEvent, type Status, type WebhookChannel } from "./model.ts";

export type WebhookPayload = {
  title: string;
  detail: string;
  severity?: "info" | "warn" | "critical";
  instance?: string;
  type?: string;
  markdown?: string;
};

export type AlertContext = {
  instance: string;
  mode: Status["mode"];
  offlineSince: number | null;
  activeUsers: Array<{ user: string; ip: string }>;
  now: number;
};

function encodeHeaderValue(value: string): string {
  const cleaned = value.replace(/[\r\n]+/g, " ").trim();
  if (/^[\x20-\x7e]*$/.test(cleaned)) return cleaned;
  return `=?UTF-8?B?${Buffer.from(cleaned, "utf8").toString("base64")}?=`;
}

function sanitizeError(error: unknown, token: string, url: string): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "Webhook 请求超时（8 秒）。";
  }
  let message = error instanceof Error ? error.message : String(error ?? "Webhook 发送失败");
  if (token) {
    message = message.split(token).join("***");
    const encoded = encodeURIComponent(token);
    if (encoded && encoded !== token) message = message.split(encoded).join("***");
  }
  if (url) {
    message = message.split(url).join("[webhook-url]");
  }
  message = message.replace(/\/bot[^/\s?]+/gi, "/bot***");
  message = message.replace(/([?&](?:token|key|secret|access_token|chat_id)=)[^&\s]+/gi, "$1***");
  return message.trim().slice(0, 300) || "Webhook 发送失败。";
}

function resolveTelegramChatId(parsedUrl: URL, token: string): string {
  const fromQuery = parsedUrl.searchParams.get("chat_id")?.trim();
  if (fromQuery) return fromQuery;
  const trimmed = token.trim();
  if (!trimmed) return "";
  const prefixed = /^chat_id\s*[:=]\s*(.+)$/i.exec(trimmed);
  if (prefixed) return prefixed[1].trim();
  if (/\/bot[^/]+\/sendMessage/i.test(parsedUrl.pathname)) return trimmed;
  return trimmed;
}

export async function sendWebhook(
  channel: WebhookChannel,
  url: string,
  token: string,
  payload: WebhookPayload,
): Promise<{ ok: boolean; error: string }> {
  let targetUrl: string;
  try {
    targetUrl = validateWebhookUrl(url);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Webhook 地址格式无效。" };
  }
  if (!targetUrl) {
    return { ok: false, error: "未配置 Webhook 地址。" };
  }

  const trimmedToken = token.trim();
  const title = payload.title.trim();
  const detail = payload.detail.trim();
  const severity = payload.severity ?? "info";
  const headers: Record<string, string> = {};
  let body: string;

  switch (channel) {
    case "generic": {
      headers["Content-Type"] = "application/json";
      if (trimmedToken) headers["Authorization"] = `Bearer ${trimmedToken}`;
      body = JSON.stringify({
        title,
        detail,
        severity,
        instance: payload.instance ?? "",
        type: payload.type ?? "",
        markdown: payload.markdown ?? "",
        timestamp: new Date().toISOString(),
      });
      break;
    }
    case "telegram": {
      headers["Content-Type"] = "application/json";
      const parsed = new URL(targetUrl);
      const chatId = resolveTelegramChatId(parsed, trimmedToken);
      const text = payload.markdown || (detail ? `${title}\n${detail}` : title);
      body = JSON.stringify({
        ...(chatId ? { chat_id: chatId } : {}),
        text: text.slice(0, 4096),
      });
      break;
    }
    case "bark": {
      headers["Content-Type"] = "application/json";
      if (trimmedToken) headers["Authorization"] = `Bearer ${trimmedToken}`;
      body = JSON.stringify({
        title,
        body: detail || payload.markdown || title,
      });
      break;
    }
    case "feishu": {
      headers["Content-Type"] = "application/json";
      const text = detail ? `${title}\n${detail}` : (payload.markdown || title);
      body = JSON.stringify({
        msg_type: "text",
        content: { text },
      });
      break;
    }
    case "wecom": {
      headers["Content-Type"] = "application/json";
      const content = payload.markdown || (detail ? `**${title}**\n${detail}` : `**${title}**`);
      body = JSON.stringify({
        msgtype: "markdown",
        markdown: { content },
      });
      break;
    }
    case "discord": {
      headers["Content-Type"] = "application/json";
      const content = (detail ? `**${title}**\n${detail}` : (payload.markdown || `**${title}**`)).slice(0, 2000);
      body = JSON.stringify({ content });
      break;
    }
    case "ntfy": {
      headers["Content-Type"] = "text/plain; charset=utf-8";
      headers["Title"] = encodeHeaderValue(title || "Mihomo Collector");
      if (trimmedToken) headers["Authorization"] = `Bearer ${trimmedToken}`;
      body = detail || payload.markdown || title;
      break;
    }
    default: {
      return { ok: false, error: `未知通知渠道: ${String(channel)}` };
    }
  }

  try {
    const response = await fetch(targetUrl, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!response.ok) {
      return { ok: false, error: `Webhook 返回 HTTP ${response.status}。` };
    }
    return { ok: true, error: "" };
  } catch (error) {
    return { ok: false, error: sanitizeError(error, trimmedToken, targetUrl) };
  }
}

function hasTable(database: DatabaseSync, name: string): boolean {
  const row = database
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
  return Boolean(row);
}

function formatMB(bytes: number): string {
  const mb = bytes / 1_000_000;
  if (mb >= 1000) return `${(mb / 1000).toFixed(2)} GB`;
  return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
}

function queryTopUser(
  database: DatabaseSync,
  startMinute: number,
  endMinute: number,
  hasHourly: boolean,
): { user: string; down: number; up: number; bytes: number } | null {
  const totals = new Map<string, { down: number; up: number }>();
  const add = (rows: Array<{ user: string; down: number; up: number }>) => {
    for (const row of rows) {
      const prev = totals.get(row.user) ?? { down: 0, up: 0 };
      prev.down += Number(row.down);
      prev.up += Number(row.up);
      totals.set(row.user, prev);
    }
  };
  add(
    database
      .prepare("SELECT user, sum(down) AS down, sum(up) AS up FROM activity WHERE minute >= ? AND minute < ? GROUP BY user")
      .all(startMinute, endMinute) as Array<{ user: string; down: number; up: number }>,
  );
  if (hasHourly) {
    add(
      database
        .prepare("SELECT user, sum(down) AS down, sum(up) AS up FROM activity_hourly WHERE hour * 60 >= ? AND hour * 60 < ? GROUP BY user")
        .all(startMinute, endMinute) as Array<{ user: string; down: number; up: number }>,
    );
  }
  let best: { user: string; down: number; up: number; bytes: number } | null = null;
  for (const [user, stats] of totals) {
    const bytes = stats.down + stats.up;
    if (!best || bytes > best.bytes || (bytes === best.bytes && user < best.user)) {
      best = { user, down: stats.down, up: stats.up, bytes };
    }
  }
  return best;
}

function queryTopHost(
  database: DatabaseSync,
  startMinute: number,
  endMinute: number,
  hasHourly: boolean,
): { host: string; down: number; up: number; bytes: number } | null {
  const totals = new Map<string, { down: number; up: number }>();
  const add = (rows: Array<{ host: string; down: number; up: number }>) => {
    for (const row of rows) {
      const prev = totals.get(row.host) ?? { down: 0, up: 0 };
      prev.down += Number(row.down);
      prev.up += Number(row.up);
      totals.set(row.host, prev);
    }
  };
  add(
    database
      .prepare("SELECT host, sum(down) AS down, sum(up) AS up FROM activity WHERE minute >= ? AND minute < ? GROUP BY host")
      .all(startMinute, endMinute) as Array<{ host: string; down: number; up: number }>,
  );
  if (hasHourly) {
    add(
      database
        .prepare("SELECT host, sum(down) AS down, sum(up) AS up FROM activity_hourly WHERE hour * 60 >= ? AND hour * 60 < ? GROUP BY host")
        .all(startMinute, endMinute) as Array<{ host: string; down: number; up: number }>,
    );
  }
  let best: { host: string; down: number; up: number; bytes: number } | null = null;
  for (const [host, stats] of totals) {
    const bytes = stats.down + stats.up;
    if (!best || bytes > best.bytes || (bytes === best.bytes && host < best.host)) {
      best = { host, down: stats.down, up: stats.up, bytes };
    }
  }
  return best;
}

function queryProxyTraffic(
  database: DatabaseSync,
  startMinute: number,
  endMinute: number,
  hasHourly: boolean,
): { bytes: number; topNode: string } {
  const nodes = new Map<string, number>();
  const add = (rows: Array<{ outbound: string; bytes: number }>) => {
    for (const row of rows) {
      if (isDirectNode(row.outbound)) continue;
      nodes.set(row.outbound, (nodes.get(row.outbound) ?? 0) + Number(row.bytes));
    }
  };
  add(
    database
      .prepare("SELECT outbound, sum(down + up) AS bytes FROM activity WHERE minute >= ? AND minute < ? GROUP BY outbound")
      .all(startMinute, endMinute) as Array<{ outbound: string; bytes: number }>,
  );
  if (hasHourly) {
    add(
      database
        .prepare("SELECT outbound, sum(down + up) AS bytes FROM activity_hourly WHERE hour * 60 >= ? AND hour * 60 < ? GROUP BY outbound")
        .all(startMinute, endMinute) as Array<{ outbound: string; bytes: number }>,
    );
  }
  let total = 0;
  let topNode = "";
  let topBytes = -1;
  for (const [node, bytes] of nodes) {
    total += bytes;
    if (bytes > topBytes || (bytes === topBytes && node < topNode)) {
      topBytes = bytes;
      topNode = node;
    }
  }
  return { bytes: total, topNode };
}

function queryUploadTraffic(
  database: DatabaseSync,
  startMinute: number,
  endMinute: number,
  hasHourly: boolean,
  hasTrafficHourly: boolean,
): { totalUp: number; topUser: string; topUserUp: number } {
  const perUser = new Map<string, number>();
  const add = (rows: Array<{ user: string; up: number }>) => {
    for (const row of rows) {
      perUser.set(row.user, (perUser.get(row.user) ?? 0) + Number(row.up));
    }
  };
  add(
    database
      .prepare("SELECT user, sum(up) AS up FROM activity WHERE minute >= ? AND minute < ? GROUP BY user")
      .all(startMinute, endMinute) as Array<{ user: string; up: number }>,
  );
  if (hasHourly) {
    add(
      database
        .prepare("SELECT user, sum(up) AS up FROM activity_hourly WHERE hour * 60 >= ? AND hour * 60 < ? GROUP BY user")
        .all(startMinute, endMinute) as Array<{ user: string; up: number }>,
    );
  }
  let totalUp = 0;
  let topUser = "";
  let topUserUp = 0;
  for (const [user, up] of perUser) {
    totalUp += up;
    if (up > topUserUp || (up === topUserUp && user < topUser)) {
      topUserUp = up;
      topUser = user;
    }
  }
  if (totalUp === 0) {
    const coreMin = database
      .prepare("SELECT coalesce(sum(up), 0) AS up FROM traffic WHERE minute >= ? AND minute < ?")
      .get(startMinute, endMinute) as { up?: number } | undefined;
    totalUp += Number(coreMin?.up ?? 0);
    if (hasTrafficHourly) {
      const coreHr = database
        .prepare("SELECT coalesce(sum(up), 0) AS up FROM traffic_hourly WHERE hour * 60 >= ? AND hour * 60 < ?")
        .get(startMinute, endMinute) as { up?: number } | undefined;
      totalUp += Number(coreHr?.up ?? 0);
    }
  }
  return { totalUp, topUser, topUserUp };
}

export async function evaluateAlerts(
  meta: MetaStore,
  database: DatabaseSync,
  context: AlertContext,
): Promise<AlertEvent[]> {
  const rules = meta.listAlertRules(context.instance).filter(rule => rule.enabled);
  if (!rules.length) return [];

  const aliasMap = meta.resolveAliasMap();
  const hasActivityHourly = hasTable(database, "activity_hourly");
  const hasTrafficHourly = hasTable(database, "traffic_hourly");
  const endMinute = Math.floor(context.now / 60000) + 1;

  // Handle new_device baseline once per evaluation so multiple new_device rules see the same batch.
  let discoveredDevices: string[] = [];
  const memberToIp = new Map<string, string>();
  if (rules.some(rule => rule.type === "new_device") && context.activeUsers.length > 0) {
    const members: string[] = [];
    for (const item of context.activeUsers) {
      const member = item.user.trim() || item.ip.trim();
      if (!member) continue;
      members.push(member);
      if (item.ip.trim() && !memberToIp.has(member)) memberToIp.set(member, item.ip.trim());
    }
    if (members.length > 0) {
      const hadKnownBefore = meta.listKnownDevices(context.instance).length > 0;
      const added = meta.recordKnownDevicesBatch(context.instance, members, context.now);
      if (hadKnownBefore && added.length > 0) {
        discoveredDevices = added;
      }
    }
  }

  const triggered: AlertEvent[] = [];

  for (const rule of rules) {
    const lastAt = meta.lastAlertEventTime(rule.id, context.instance);
    if (lastAt !== null && context.now - lastAt < rule.cooldownMinutes * 60000) {
      continue;
    }

    const startMinute = endMinute - rule.windowMinutes;
    const thresholdBytes = rule.thresholdMB * 1_000_000;
    let match: { severity: AlertEvent["severity"]; title: string; detail: string; value: number } | null = null;

    switch (rule.type) {
      case "spike_user": {
        const top = queryTopUser(database, startMinute, endMinute, hasActivityHourly);
        if (top && top.bytes > thresholdBytes && top.bytes > 0) {
          const alias = aliasMap.get(top.user);
          const display = alias ? `${alias.name} (${top.user})` : top.user;
          match = {
            severity: thresholdBytes > 0 && top.bytes >= thresholdBytes * 2 ? "critical" : "warn",
            title: `用户 ${alias?.name || top.user} 近 ${rule.windowMinutes} 分钟流量超限 (${formatMB(top.bytes)})`,
            detail: `实例 ${context.instance} 中用户 ${display} 在最近 ${rule.windowMinutes} 分钟产生 ${formatMB(top.bytes)} 流量（下载 ${formatMB(top.down)} / 上传 ${formatMB(top.up)}），超过阈值 ${rule.thresholdMB} MB。`,
            value: Math.round(top.bytes / 1_000_000),
          };
        }
        break;
      }
      case "spike_host": {
        const top = queryTopHost(database, startMinute, endMinute, hasActivityHourly);
        if (top && top.bytes > thresholdBytes && top.bytes > 0) {
          match = {
            severity: thresholdBytes > 0 && top.bytes >= thresholdBytes * 2 ? "critical" : "warn",
            title: `网站 ${top.host} 近 ${rule.windowMinutes} 分钟流量超限 (${formatMB(top.bytes)})`,
            detail: `实例 ${context.instance} 访问 ${top.host} 在最近 ${rule.windowMinutes} 分钟产生 ${formatMB(top.bytes)} 流量（下载 ${formatMB(top.down)} / 上传 ${formatMB(top.up)}），超过阈值 ${rule.thresholdMB} MB。`,
            value: Math.round(top.bytes / 1_000_000),
          };
        }
        break;
      }
      case "spike_proxy": {
        const proxy = queryProxyTraffic(database, startMinute, endMinute, hasActivityHourly);
        if (proxy.bytes > thresholdBytes && proxy.bytes > 0) {
          const nodeHint = proxy.topNode ? `，主要节点为 ${proxy.topNode}` : "";
          match = {
            severity: thresholdBytes > 0 && proxy.bytes >= thresholdBytes * 2 ? "critical" : "warn",
            title: `代理流量近 ${rule.windowMinutes} 分钟超限 (${formatMB(proxy.bytes)})`,
            detail: `实例 ${context.instance} 非直连节点在最近 ${rule.windowMinutes} 分钟累计流量达 ${formatMB(proxy.bytes)}${nodeHint}，超过阈值 ${rule.thresholdMB} MB。`,
            value: Math.round(proxy.bytes / 1_000_000),
          };
        }
        break;
      }
      case "high_upload": {
        const upload = queryUploadTraffic(database, startMinute, endMinute, hasActivityHourly, hasTrafficHourly);
        if (upload.totalUp > thresholdBytes && upload.totalUp > 0) {
          const alias = upload.topUser ? aliasMap.get(upload.topUser) : undefined;
          const topHint = upload.topUser
            ? `，最高上传用户为 ${alias ? `${alias.name} (${upload.topUser})` : upload.topUser}（${formatMB(upload.topUserUp)}）`
            : "";
          match = {
            severity: thresholdBytes > 0 && upload.totalUp >= thresholdBytes * 2 ? "critical" : "warn",
            title: `近 ${rule.windowMinutes} 分钟上传流量异常偏高 (${formatMB(upload.totalUp)})`,
            detail: `实例 ${context.instance} 在最近 ${rule.windowMinutes} 分钟累计上传 ${formatMB(upload.totalUp)}${topHint}，超过阈值 ${rule.thresholdMB} MB。`,
            value: Math.round(upload.totalUp / 1_000_000),
          };
        }
        break;
      }
      case "new_device": {
        if (discoveredDevices.length > 0) {
          const labels = discoveredDevices.map(member => {
            const ip = memberToIp.get(member);
            const alias = aliasMap.get(member) ?? (ip ? aliasMap.get(ip) : undefined);
            const base = alias ? `${alias.name} (${member})` : member;
            return ip && ip !== member && !base.includes(ip) ? `${base} (${ip})` : base;
          });
          const preview = labels.slice(0, 3).join("、") + (labels.length > 3 ? ` 等 ${labels.length} 台` : "");
          match = {
            severity: "info",
            title: `检测到新设备上线：${preview}`,
            detail: `实例 ${context.instance} 首次观测到设备 ${labels.join("、")}，已自动纳入设备基线。`,
            value: discoveredDevices.length,
          };
        }
        break;
      }
      case "collector_offline": {
        if (
          context.mode === "offline" &&
          context.offlineSince !== null &&
          context.now - context.offlineSince >= rule.windowMinutes * 60000
        ) {
          const offlineMinutes = Math.max(rule.windowMinutes, Math.round((context.now - context.offlineSince) / 60000));
          match = {
            severity: "critical",
            title: `控制器 ${context.instance} 持续离线已达 ${offlineMinutes} 分钟`,
            detail: `实例 ${context.instance} 自 ${new Date(context.offlineSince).toISOString()} 起采集异常，已持续离线 ${offlineMinutes} 分钟（阈值 ${rule.windowMinutes} 分钟）。`,
            value: offlineMinutes,
          };
        }
        break;
      }
    }

    if (!match) continue;

    let notified = false;
    let notifyError = "";
    if (rule.webhookUrl) {
      const delivery = await sendWebhook(rule.webhookChannel, rule.webhookUrl, rule.webhookToken, {
        title: match.title,
        detail: match.detail,
        severity: match.severity,
        instance: context.instance,
        type: rule.type,
      });
      notified = delivery.ok;
      notifyError = delivery.ok ? "" : delivery.error;
    }

    const event = meta.addAlertEvent({
      ruleId: rule.id,
      ruleName: rule.name,
      instance: context.instance,
      type: rule.type,
      severity: match.severity,
      title: match.title,
      detail: match.detail,
      value: match.value,
      acknowledged: false,
      notified,
      notifyError,
      createdAt: context.now,
    });
    triggered.push(event);
  }

  return triggered;
}
