const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

const MULTI_PART_TLDS = new Set([
  // UK
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "net.uk", "ltd.uk", "plc.uk", "sch.uk",
  // CN
  "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn", "mil.cn",
  // JP
  "co.jp", "ne.jp", "or.jp", "go.jp", "ac.jp", "ed.jp", "gr.jp", "lg.jp", "ad.jp",
  // HK
  "com.hk", "edu.hk", "gov.hk", "idv.hk", "net.hk", "org.hk",
  // TW
  "com.tw", "edu.tw", "gov.tw", "idv.tw", "net.tw", "org.tw", "club.tw", "ebiz.tw", "game.tw",
  // AU
  "com.au", "net.au", "org.au", "edu.au", "gov.au", "asn.au", "id.au",
  // SG
  "com.sg", "net.sg", "org.sg", "edu.sg", "gov.sg", "per.sg",
  // KR
  "co.kr", "ne.kr", "or.kr", "re.kr", "pe.kr", "go.kr", "mil.kr", "ac.kr",
  // BR
  "com.br", "net.br", "org.br", "gov.br", "edu.br", "art.br", "blog.br", "dev.br", "app.br",
  // NZ
  "co.nz", "net.nz", "org.nz", "govt.nz", "ac.nz", "geek.nz", "gen.nz",
  // IN
  "co.in", "net.in", "org.in", "gen.in", "firm.in", "ind.in", "gov.in", "ac.in", "edu.in",
  // ZA, IL, ID, MY, TH, VN, PH
  "co.za", "org.za", "net.za", "gov.za", "ac.za", "edu.za",
  "co.il", "org.il", "net.il", "ac.il", "gov.il",
  "co.id", "or.id", "ac.id", "go.id", "web.id", "my.id", "biz.id",
  "com.my", "net.my", "org.my", "gov.my", "edu.my",
  "co.th", "or.th", "ac.th", "go.th", "in.th", "net.th",
  "com.vn", "net.vn", "org.vn", "edu.vn", "gov.vn",
  "com.ph", "net.ph", "org.ph", "gov.ph", "edu.ph",
  // Americas & Europe
  "com.mx", "org.mx", "gob.mx", "edu.mx", "net.mx",
  "com.ar", "net.ar", "org.ar", "gob.ar", "edu.ar",
  "com.tr", "net.tr", "org.tr", "gov.tr", "edu.tr", "gen.tr",
  "com.ru", "net.ru", "org.ru",
  "com.ua", "org.ua", "net.ua",
  "com.pl", "net.pl", "org.pl",
  "com.es", "org.es", "nom.es",
  "com.pt", "com.sa", "com.eg", "com.ng", "com.pk", "com.co", "com.pe", "com.cl",
]);

export function rootDomain(host: string): string {
  const trimmed = host.trim();
  if (!trimmed) return "";
  if (trimmed.includes(":") || IPV4_RE.test(trimmed)) return trimmed;
  const cleaned = trimmed.replace(/\.+$/, "");
  if (!cleaned || !cleaned.includes(".")) return trimmed;
  const lower = cleaned.toLowerCase();
  const parts = lower.split(".");
  if (parts.some(part => !part)) return trimmed;
  if (parts.length <= 2) return lower;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo)) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

export const categoryLabels: Record<string, string> = {
  video: "流媒体视频",
  ai: "AI 服务",
  dev: "开发与代码",
  social: "社交与通讯",
  gaming: "游戏平台",
  music: "音乐与播客",
  cloud: "云服务与 CDN",
  news: "新闻与资讯",
  shopping: "电商与购物",
  other: "其他服务",
};

export function categoryLabel(id: string): string {
  return Object.hasOwn(categoryLabels, id) ? categoryLabels[id] : categoryLabels.other;
}

const HOST_OVERRIDES: Record<string, string> = {
  "music.apple.com": "music",
  "podcasts.apple.com": "music",
  "music.youtube.com": "music",
  "tv.apple.com": "video",
  "gemini.google.com": "ai",
  "aistudio.google.com": "ai",
  "generativelanguage.googleapis.com": "ai",
  "copilot.microsoft.com": "ai",
  "copilot.github.com": "ai",
  "news.ycombinator.com": "news",
  "news.google.com": "news",
  "music.163.com": "music",
  "y.qq.com": "music",
};

const ROOT_CATEGORIES: Record<string, string> = {
  // video
  "youtube.com": "video",
  "youtu.be": "video",
  "googlevideo.com": "video",
  "ytimg.com": "video",
  "bilibili.com": "video",
  "bilivideo.com": "video",
  "bilivideo.cn": "video",
  "hdslb.com": "video",
  "biliapi.net": "video",
  "netflix.com": "video",
  "nflxvideo.net": "video",
  "nflxso.net": "video",
  "nflximg.net": "video",
  "tiktok.com": "video",
  "tiktokcdn.com": "video",
  "tiktokv.com": "video",
  "douyin.com": "video",
  "twitch.tv": "video",
  "ttvnw.net": "video",
  "disneyplus.com": "video",
  "bamgrid.com": "video",
  "hulu.com": "video",
  "primevideo.com": "video",
  "vimeo.com": "video",
  "vimeocdn.com": "video",
  "iqiyi.com": "video",
  "youku.com": "video",
  "hbomax.com": "video",
  "max.com": "video",
  "nicovideo.jp": "video",
  "plex.tv": "video",
  "emby.media": "video",

  // ai
  "openai.com": "ai",
  "chatgpt.com": "ai",
  "oaiusercontent.com": "ai",
  "oaistatic.com": "ai",
  "anthropic.com": "ai",
  "claude.ai": "ai",
  "claude.com": "ai",
  "deepseek.com": "ai",
  "perplexity.ai": "ai",
  "x.ai": "ai",
  "grok.com": "ai",
  "mistral.ai": "ai",
  "huggingface.co": "ai",
  "hf.co": "ai",
  "cohere.com": "ai",
  "midjourney.com": "ai",
  "poe.com": "ai",
  "cursor.sh": "ai",
  "cursor.com": "ai",
  "groq.com": "ai",
  "openrouter.ai": "ai",
  "together.ai": "ai",
  "replicate.com": "ai",
  "moonshot.cn": "ai",
  "kimi.ai": "ai",
  "zhipuai.cn": "ai",

  // dev
  "github.com": "dev",
  "githubusercontent.com": "dev",
  "githubassets.com": "dev",
  "github.io": "dev",
  "gitlab.com": "dev",
  "bitbucket.org": "dev",
  "docker.com": "dev",
  "docker.io": "dev",
  "npmjs.org": "dev",
  "npmjs.com": "dev",
  "pypi.org": "dev",
  "pythonhosted.org": "dev",
  "vercel.com": "dev",
  "vercel.app": "dev",
  "netlify.com": "dev",
  "netlify.app": "dev",
  "stackoverflow.com": "dev",
  "stackexchange.com": "dev",
  "crates.io": "dev",
  "rubygems.org": "dev",
  "golang.org": "dev",
  "go.dev": "dev",
  "jetbrains.com": "dev",
  "visualstudio.com": "dev",
  "vscode-cdn.net": "dev",
  "brew.sh": "dev",
  "ghcr.io": "dev",
  "quay.io": "dev",
  "gcr.io": "dev",
  "unpkg.com": "dev",
  "jsdelivr.net": "dev",
  "esm.sh": "dev",
  "linear.app": "dev",
  "sentry.io": "dev",
  "figma.com": "dev",
  "notion.so": "dev",

  // social
  "telegram.org": "social",
  "t.me": "social",
  "telegra.ph": "social",
  "telesco.pe": "social",
  "discord.com": "social",
  "discordapp.com": "social",
  "discordapp.net": "social",
  "discord.gg": "social",
  "x.com": "social",
  "twitter.com": "social",
  "twimg.com": "social",
  "t.co": "social",
  "reddit.com": "social",
  "redd.it": "social",
  "redditstatic.com": "social",
  "redditmedia.com": "social",
  "whatsapp.com": "social",
  "whatsapp.net": "social",
  "instagram.com": "social",
  "cdninstagram.com": "social",
  "facebook.com": "social",
  "fbcdn.net": "social",
  "messenger.com": "social",
  "threads.net": "social",
  "snapchat.com": "social",
  "linkedin.com": "social",
  "licdn.com": "social",
  "wechat.com": "social",
  "qq.com": "social",
  "weibo.com": "social",
  "xiaohongshu.com": "social",
  "zhihu.com": "social",
  "signal.org": "social",
  "line.me": "social",
  "slack.com": "social",
  "slack-edge.com": "social",
  "bsky.app": "social",
  "pinterest.com": "social",

  // gaming
  "steampowered.com": "gaming",
  "steamcommunity.com": "gaming",
  "steamstatic.com": "gaming",
  "steamcontent.com": "gaming",
  "steam-chat.com": "gaming",
  "epicgames.com": "gaming",
  "unrealengine.com": "gaming",
  "xboxlive.com": "gaming",
  "xbox.com": "gaming",
  "playstation.net": "gaming",
  "playstation.com": "gaming",
  "sonyentertainmentnetwork.com": "gaming",
  "nintendo.com": "gaming",
  "nintendo.net": "gaming",
  "battle.net": "gaming",
  "blizzard.com": "gaming",
  "riotgames.com": "gaming",
  "leagueoflegends.com": "gaming",
  "ea.com": "gaming",
  "ubisoft.com": "gaming",
  "roblox.com": "gaming",
  "rbxcdn.com": "gaming",
  "minecraft.net": "gaming",
  "mojang.com": "gaming",
  "mihoyo.com": "gaming",
  "hoyoverse.com": "gaming",
  "hoyolab.com": "gaming",

  // music
  "spotify.com": "music",
  "scdn.co": "music",
  "spotifycdn.com": "music",
  "soundcloud.com": "music",
  "sndcdn.com": "music",
  "tidal.com": "music",
  "deezer.com": "music",
  "pandora.com": "music",
  "bandcamp.com": "music",
  "last.fm": "music",
  "qobuz.com": "music",

  // cloud
  "apple.com": "cloud",
  "icloud.com": "cloud",
  "icloud-content.com": "cloud",
  "mzstatic.com": "cloud",
  "cdn-apple.com": "cloud",
  "aaplimg.com": "cloud",
  "cloudflare.com": "cloud",
  "cloudflare.net": "cloud",
  "cloudflareinsights.com": "cloud",
  "workers.dev": "cloud",
  "pages.dev": "cloud",
  "amazonaws.com": "cloud",
  "cloudfront.net": "cloud",
  "microsoft.com": "cloud",
  "live.com": "cloud",
  "office.com": "cloud",
  "office365.com": "cloud",
  "microsoftonline.com": "cloud",
  "azure.com": "cloud",
  "windows.net": "cloud",
  "msedge.net": "cloud",
  "onedrive.com": "cloud",
  "sharepoint.com": "cloud",
  "googleapis.com": "cloud",
  "gstatic.com": "cloud",
  "googleusercontent.com": "cloud",
  "google.com": "cloud",
  "1e100.net": "cloud",
  "gvt1.com": "cloud",
  "gvt2.com": "cloud",
  "fastly.net": "cloud",
  "akamai.net": "cloud",
  "akamaized.net": "cloud",
  "akamaihd.net": "cloud",
  "edgekey.net": "cloud",
  "edgesuite.net": "cloud",
  "aliyuncs.com": "cloud",
  "aliyun.com": "cloud",
  "alicdn.com": "cloud",
  "qcloud.com": "cloud",
  "myqcloud.com": "cloud",
  "dropbox.com": "cloud",
  "dropboxusercontent.com": "cloud",
  "box.com": "cloud",
  "oraclecloud.com": "cloud",
  "digitalocean.com": "cloud",
  "hetzner.com": "cloud",
  "tailscale.com": "cloud",
  "tailscale.io": "cloud",

  // news
  "wikipedia.org": "news",
  "wikimedia.org": "news",
  "wiktionary.org": "news",
  "bbc.com": "news",
  "bbc.co.uk": "news",
  "bbci.co.uk": "news",
  "nytimes.com": "news",
  "nyt.com": "news",
  "theguardian.com": "news",
  "reuters.com": "news",
  "bloomberg.com": "news",
  "wsj.com": "news",
  "ft.com": "news",
  "cnn.com": "news",
  "washingtonpost.com": "news",
  "economist.com": "news",
  "apnews.com": "news",
  "theverge.com": "news",
  "techcrunch.com": "news",
  "arstechnica.com": "news",
  "wired.com": "news",
  "substack.com": "news",
  "medium.com": "news",
  "36kr.com": "news",
  "sspai.com": "news",
  "v2ex.com": "news",

  // shopping
  "amazon.com": "shopping",
  "amazon.co.jp": "shopping",
  "amazon.co.uk": "shopping",
  "media-amazon.com": "shopping",
  "taobao.com": "shopping",
  "tmall.com": "shopping",
  "jd.com": "shopping",
  "pinduoduo.com": "shopping",
  "ebay.com": "shopping",
  "shopify.com": "shopping",
  "aliexpress.com": "shopping",
  "temu.com": "shopping",
  "shein.com": "shopping",
  "walmart.com": "shopping",
  "bestbuy.com": "shopping",
};

export function serviceCategory(host: string): { id: string; label: string } {
  const normalized = host.trim().toLowerCase().replace(/\.+$/, "");
  if (normalized) {
    if (Object.hasOwn(HOST_OVERRIDES, normalized)) {
      const id = HOST_OVERRIDES[normalized];
      return { id, label: categoryLabel(id) };
    }
    const root = rootDomain(normalized);
    if (Object.hasOwn(ROOT_CATEGORIES, root)) {
      const id = ROOT_CATEGORIES[root];
      return { id, label: categoryLabel(id) };
    }
  }
  return { id: "other", label: categoryLabels.other };
}
