import { prune, type Store } from "./database.ts";
import type { LiveConnection, LiveSnapshot, ProviderInfo, ProviderProxy, UnusedRule } from "./model.ts";

const people = [
  "Ethan", "Alice", "Kevin", "Sophia", "Daniel", "Mia", "Leo", "Olivia",
  "Noah", "Lucas", "Alex", "Emma", "Henry", "James", "Max", "Lily",
  "Aaron", "Zoe", "Anna", "Ryan", "Sam", "Jack", "Eric", "David",
];

type DemoSite = {
  host: string;
  outbound: string;
  rule: string;
  payload: string;
  chain: string;
  network?: "TCP" | "UDP";
  process: string;
  port: string;
};

const sites: DemoSite[] = [
  { host: "rr3---sn-ogueln7z.googlevideo.com", outbound: "香港 01", rule: "GEOSITE", payload: "youtube", chain: "📺 流媒体", network: "UDP", process: "Google Chrome", port: "443" },
  { host: "youtube.com", outbound: "香港 01", rule: "GEOSITE", payload: "youtube", chain: "📺 流媒体", process: "Google Chrome", port: "443" },
  { host: "api.github.com", outbound: "日本 02", rule: "GEOSITE", payload: "github", chain: "🚀 节点选择", process: "Code Helper", port: "443" },
  { host: "github.com", outbound: "日本 02", rule: "GEOSITE", payload: "github", chain: "🚀 节点选择", process: "git-remote-https", port: "443" },
  { host: "api.openai.com", outbound: "新加坡 01", rule: "DOMAIN-SUFFIX", payload: "openai.com", chain: "🤖 AI 服务", process: "Cursor", port: "443" },
  { host: "upos-sz-mirror.bilivideo.com", outbound: "DIRECT", rule: "GEOSITE", payload: "bilibili", chain: "🎯 全球直连", process: "Bilibili", port: "443" },
  { host: "bilibili.com", outbound: "DIRECT", rule: "GEOSITE", payload: "bilibili", chain: "🎯 全球直连", process: "Safari", port: "443" },
  { host: "netflix.com", outbound: "新加坡 01", rule: "GEOSITE", payload: "netflix", chain: "📺 流媒体", process: "AppleTV", port: "443" },
  { host: "google.com", outbound: "香港 01", rule: "GEOSITE", payload: "google", chain: "🚀 节点选择", process: "Google Chrome", port: "443" },
  { host: "chatgpt.com", outbound: "新加坡 01", rule: "DOMAIN-SUFFIX", payload: "chatgpt.com", chain: "🤖 AI 服务", process: "Google Chrome", port: "443" },
  { host: "telegram.org", outbound: "新加坡 01", rule: "GEOIP", payload: "telegram", chain: "🚀 节点选择", process: "Telegram", port: "443" },
  { host: "edge.icloud-content.com", outbound: "DIRECT", rule: "GEOSITE", payload: "apple-cn", chain: "🎯 全球直连", process: "cloudd", port: "443" },
  { host: "spotify.com", outbound: "日本 02", rule: "DOMAIN-SUFFIX", payload: "spotify.com", chain: "📺 流媒体", process: "Spotify", port: "443" },
  { host: "discord.com", outbound: "香港 01", rule: "DOMAIN-SUFFIX", payload: "discord.com", chain: "🚀 节点选择", network: "UDP", process: "Discord", port: "443" },
  { host: "claude.ai", outbound: "新加坡 01", rule: "DOMAIN-SUFFIX", payload: "claude.ai", chain: "🤖 AI 服务", process: "Arc", port: "443" },
  { host: "cdn.cloudflare.net", outbound: "香港 01", rule: "MATCH", payload: "", chain: "🐟 漏网之鱼", process: "Google Chrome", port: "443" },
  { host: "apple.com", outbound: "DIRECT", rule: "GEOSITE", payload: "apple-cn", chain: "🎯 全球直连", process: "nsurlsessiond", port: "443" },
  { host: "steampowered.com", outbound: "DIRECT", rule: "DOMAIN-SUFFIX", payload: "steampowered.com", chain: "🎯 全球直连", process: "steam_osx", port: "443" },
  { host: "reddit.com", outbound: "日本 02", rule: "MATCH", payload: "", chain: "🐟 漏网之鱼", process: "Safari", port: "443" },
  { host: "docker.com", outbound: "新加坡 01", rule: "MATCH", payload: "", chain: "🐟 漏网之鱼", process: "com.docker.backend", port: "443" },
  { host: "wikipedia.org", outbound: "香港 01", rule: "DOMAIN-SUFFIX", payload: "wikipedia.org", chain: "🚀 节点选择", process: "Safari", port: "443" },
  { host: "tiktok.com", outbound: "日本 02", rule: "GEOSITE", payload: "tiktok", chain: "📺 流媒体", process: "TikTok", port: "443" },
  { host: "x.com", outbound: "日本 02", rule: "GEOSITE", payload: "twitter", chain: "🚀 节点选择", process: "Google Chrome", port: "443" },
];

const peaks = [
  [6, 4, 0.5], [13, 2, 0.45], [22, 3, 1.2], [28, 1.3, 0.65], [34, 2, 0.45],
  [49, 1.5, 0.33], [58, 2, 0.58], [67, 4, 1.05], [72, 1, 0.52], [80, 2, 0.75],
  [89, 3, 1.05], [96, 2, 1.7], [102, 3, 0.65], [110, 1.4, 0.9], [118, 3, 0.7],
  [126, 2, 1.35], [134, 1.5, 0.52], [141, 3, 0.7],
];

function volume(position: number) {
  return peaks.reduce((sum, [center, width, height]) =>
    sum + height * Math.exp(-(((position - center) / width) ** 2) / 2), 0.14);
}

export function populateDemo(store: Store, now: number, since?: number) {
  let seed = 18577;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const end = Math.floor(now / 60000);
  const cutoff = end - 60 * 1440 + 1;
  const start = Math.max(since ?? 0, cutoff);
  const { database, activity, traffic, ruleActivity } = store;
  database.exec("BEGIN");
  try {
    prune(database, cutoff);
    for (let minute = start; minute <= end;) {
      const age = end - minute;
      const interval = age >= 2880 ? 10 : 1;
      const position = 143 - Math.floor(age % 1440 / 10);
      const shape = volume(position);
      const roughness = Math.sin(position * 2.63) * 0.12 + Math.cos(position * 1.29) * 0.16;
      const down = Math.round(113000000 * (shape * (1 + roughness) + random() * 0.2) * interval * (age < 1440 ? 1.13 : 1));
      const up = Math.round(31000000 * (0.18 + volume((position + 5) % 144) * 0.56 + shape * 0.36 + random() * 0.32) * interval * (age < 1440 ? 0.91 : 1));
      traffic.run(minute, down, up);
      let remainingDown = down;
      let remainingUp = up;
      const rows = 2 + Math.round(shape * 2);
      for (let index = rows; index > 0; index--) {
        const person = Math.floor(random() ** 2.4 * (age < 1440 ? people.length : 21));
        const domain = Math.floor(random() ** 1.85 * sites.length);
        const site = sites[domain];
        const partDown = Math.floor(remainingDown / index);
        const partUp = Math.floor(remainingUp / index);
        remainingDown -= partDown;
        remainingUp -= partUp;
        const user = people[person];
        const ip = `192.168.1.${101 + person}`;
        const network = site.network ?? (random() < 0.78 ? "TCP" : "UDP");
        const hits = Math.ceil(random() * 16 * interval);
        const last = Math.min(now, minute * 60000 + Math.floor(random() * 60000));
        activity.run(minute, user, site.host, ip, network, site.outbound, partDown, partUp, hits, last);
        ruleActivity.run(minute, site.rule, site.payload, site.chain, site.outbound, user, site.host, partDown, partUp, hits, last);
      }
      minute += interval;
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function demoLiveSnapshot(now: number): LiveSnapshot {
  const tick = Math.floor(now / 1000);
  const inboundTypes = ["Mixed", "TUN", "HTTP", "SOCKS5"];
  const connections: LiveConnection[] = sites.slice(0, 14).map((site, index) => {
    const personIndex = index % 8;
    const user = people[personIndex];
    const ip = `192.168.1.${101 + personIndex}`;
    const wave = 0.55 + 0.45 * Math.sin((tick + index * 7) * 0.45);
    const baseDownSpeed = (index < 4 ? 1_850_000 : index < 9 ? 420_000 : 85_000) * wave;
    const baseUpSpeed = (index === 3 || index === 11 ? 320_000 : 48_000) * (0.6 + 0.4 * Math.cos((tick + index * 5) * 0.35));
    const downSpeed = Math.round(baseDownSpeed);
    const upSpeed = Math.round(baseUpSpeed);
    const durationSec = 18 + ((tick + index * 97) % 1800);
    const start = now - durationSec * 1000;
    const down = Math.round(downSpeed * Math.max(4, durationSec * 0.45));
    const up = Math.round(upSpeed * Math.max(4, durationSec * 0.4));
    return {
      id: `demo-conn-${index + 1}`,
      instance: "demo",
      start,
      durationSec,
      user,
      ip,
      host: site.host,
      network: site.network ?? (index % 4 === 0 ? "UDP" : "TCP"),
      dstPort: site.port,
      inboundType: inboundTypes[index % inboundTypes.length],
      process: site.process,
      outbound: site.outbound,
      chain: site.chain,
      rule: site.rule,
      rulePayload: site.payload,
      down,
      up,
      downSpeed,
      upSpeed,
    };
  });

  const downSpeed = connections.reduce((sum, item) => sum + item.downSpeed, 0);
  const upSpeed = connections.reduce((sum, item) => sum + item.upSpeed, 0);
  const memoryBytes = 74_200_000 + Math.round(Math.sin(tick * 0.15) * 3_200_000);

  return {
    instance: "demo",
    timestamp: now,
    transport: "ws",
    downSpeed,
    upSpeed,
    memoryBytes,
    totalConnections: connections.length,
    connections,
  };
}

function summarizeProvider(
  name: string,
  vehicleType: string,
  updatedAt: string,
  upload: number,
  download: number,
  total: number,
  expire: number,
  proxies: ProviderProxy[],
): ProviderInfo {
  const alive = proxies.filter(proxy => proxy.alive);
  const delays = alive.map(proxy => proxy.delay).filter((d): d is number => d !== null);
  const avgDelay = delays.length ? Math.round(delays.reduce((sum, d) => sum + d, 0) / delays.length) : null;
  return {
    instance: "demo",
    name,
    vehicleType,
    updatedAt,
    upload,
    download,
    total,
    expire,
    nodeCount: proxies.length,
    aliveCount: alive.length,
    avgDelay,
    proxies,
  };
}

export function demoProviders(now: number): ProviderInfo[] {
  const updated = new Date(now - 2 * 3600000).toISOString();
  const expireMain = Math.floor(now / 1000) + 42 * 86400;
  const expireBackup = Math.floor(now / 1000) + 128 * 86400;
  const GB = 1_000_000_000;

  return [
    summarizeProvider(
      "主力高速订阅",
      "HTTP",
      updated,
      38 * GB,
      294 * GB,
      500 * GB,
      expireMain,
      [
        { name: "香港 01", type: "Shadowsocks", alive: true, delay: 34 },
        { name: "香港 02", type: "Shadowsocks", alive: true, delay: 41 },
        { name: "日本 02", type: "Trojan", alive: true, delay: 62 },
        { name: "新加坡 01", type: "VLESS", alive: true, delay: 54 },
        { name: "美国 01", type: "VLESS", alive: true, delay: 168 },
        { name: "台湾 01", type: "Trojan", alive: false, delay: null },
      ],
    ),
    summarizeProvider(
      "备用 IEPL 专线",
      "HTTP",
      new Date(now - 6 * 3600000).toISOString(),
      12 * GB,
      86 * GB,
      200 * GB,
      expireBackup,
      [
        { name: "IEPL 香港 A", type: "Trojan", alive: true, delay: 24 },
        { name: "IEPL 新加坡 A", type: "Trojan", alive: true, delay: 46 },
        { name: "IEPL 东京 A", type: "Hysteria2", alive: true, delay: 51 },
      ],
    ),
  ];
}

export function demoConfiguredRules(): UnusedRule[] {
  return [
    { type: "GEOSITE", payload: "youtube", proxy: "📺 流媒体" },
    { type: "GEOSITE", payload: "github", proxy: "🚀 节点选择" },
    { type: "DOMAIN-SUFFIX", payload: "openai.com", proxy: "🤖 AI 服务" },
    { type: "DOMAIN-SUFFIX", payload: "chatgpt.com", proxy: "🤖 AI 服务" },
    { type: "DOMAIN-SUFFIX", payload: "claude.ai", proxy: "🤖 AI 服务" },
    { type: "GEOSITE", payload: "bilibili", proxy: "🎯 全球直连" },
    { type: "GEOSITE", payload: "netflix", proxy: "📺 流媒体" },
    { type: "GEOSITE", payload: "google", proxy: "🚀 节点选择" },
    { type: "GEOIP", payload: "telegram", proxy: "🚀 节点选择" },
    { type: "GEOSITE", payload: "apple-cn", proxy: "🎯 全球直连" },
    { type: "DOMAIN-SUFFIX", payload: "spotify.com", proxy: "📺 流媒体" },
    { type: "DOMAIN-SUFFIX", payload: "discord.com", proxy: "🚀 节点选择" },
    { type: "DOMAIN-SUFFIX", payload: "steampowered.com", proxy: "🎯 全球直连" },
    { type: "DOMAIN-SUFFIX", payload: "wikipedia.org", proxy: "🚀 节点选择" },
    { type: "GEOSITE", payload: "tiktok", proxy: "📺 流媒体" },
    { type: "GEOSITE", payload: "twitter", proxy: "🚀 节点选择" },
    // Unused rules for rule diagnostics demo
    { type: "DOMAIN-SUFFIX", payload: "dropbox.com", proxy: "🚀 节点选择" },
    { type: "DOMAIN-KEYWORD", payload: "pinterest", proxy: "🚀 节点选择" },
    { type: "GEOSITE", payload: "hbo", proxy: "📺 流媒体" },
    { type: "IP-CIDR", payload: "10.20.0.0/16", proxy: "🎯 全球直连" },
    { type: "DOMAIN", payload: "legacy.internal.corp", proxy: "🎯 全球直连" },
    { type: "MATCH", payload: "", proxy: "🐟 漏网之鱼" },
  ];
}
