import { Button } from "@heroui/react";
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  GitCompareArrows,
  Globe2,
  Pencil,
  Search,
  SlidersHorizontal,
  Tag,
  X,
} from "lucide-react";
import {
  siAkamai,
  siAliexpress,
  siAnthropic,
  siApple,
  siBilibili,
  siBluesky,
  siClaude,
  siCloudflare,
  siCursor,
  siDeepseek,
  siDiscord,
  siDocker,
  siDropbox,
  siEbay,
  siEpicgames,
  siFacebook,
  siFastly,
  siFigma,
  siGithub,
  siGitlab,
  siGoogle,
  siGooglegemini,
  siHuggingface,
  siIcloud,
  siInstagram,
  siLine,
  siLinear,
  siMedium,
  siMistralai,
  siNetflix,
  siNewyorktimes,
  siNotion,
  siNpm,
  siOpenrouter,
  siPerplexity,
  siPinterest,
  siPlaystation,
  siPlex,
  siPypi,
  siQq,
  siReddit,
  siRiotgames,
  siRoblox,
  siShopify,
  siSignal,
  siSinaweibo,
  siSoundcloud,
  siSpotify,
  siStackoverflow,
  siSteam,
  siSubstack,
  siTailscale,
  siTaobao,
  siTelegram,
  siThreads,
  siTiktok,
  siTwitch,
  siUbisoft,
  siVercel,
  siVimeo,
  siWechat,
  siWhatsapp,
  siWikipedia,
  siX,
  siXiaohongshu,
  siYoutube,
  siZhihu,
  type SimpleIcon,
} from "simple-icons";
import { useEffect, useState } from "react";
import { categoryLabel, categoryLabels, rootDomain } from "@/lib/domains";
import { pageSize, sorts, type DashboardReport, type Query, type Row } from "@/lib/model";
import { excludeNode, parseList, selectNode, toggleListItem } from "./filters";
import { bytes, percent } from "./format";
import { Trend } from "./trend";
import { useDateLabel } from "./use-date-label";

const hostBrands: Record<string, SimpleIcon> = {
  "gemini.google.com": siGooglegemini,
  "aistudio.google.com": siGooglegemini,
};

const brands: Record<string, SimpleIcon> = {
  // Video & streaming
  "youtube.com": siYoutube, "youtu.be": siYoutube, "googlevideo.com": siYoutube, "ytimg.com": siYoutube,
  "bilibili.com": siBilibili, "bilivideo.com": siBilibili, "bilivideo.cn": siBilibili, "hdslb.com": siBilibili, "biliapi.net": siBilibili,
  "netflix.com": siNetflix, "nflxvideo.net": siNetflix, "nflxso.net": siNetflix, "nflximg.net": siNetflix,
  "tiktok.com": siTiktok, "tiktokcdn.com": siTiktok, "tiktokv.com": siTiktok,
  "twitch.tv": siTwitch, "ttvnw.net": siTwitch,
  "vimeo.com": siVimeo, "vimeocdn.com": siVimeo,
  "plex.tv": siPlex,

  // AI
  "claude.ai": siClaude, "claude.com": siClaude,
  "anthropic.com": siAnthropic,
  "deepseek.com": siDeepseek,
  "perplexity.ai": siPerplexity,
  "huggingface.co": siHuggingface, "hf.co": siHuggingface,
  "cursor.sh": siCursor, "cursor.com": siCursor,
  "openrouter.ai": siOpenrouter,
  "mistral.ai": siMistralai,

  // Dev
  "github.com": siGithub, "githubusercontent.com": siGithub, "githubassets.com": siGithub, "github.io": siGithub, "ghcr.io": siGithub,
  "gitlab.com": siGitlab,
  "docker.com": siDocker, "docker.io": siDocker,
  "npmjs.org": siNpm, "npmjs.com": siNpm,
  "pypi.org": siPypi, "pythonhosted.org": siPypi,
  "vercel.com": siVercel, "vercel.app": siVercel,
  "stackoverflow.com": siStackoverflow,
  "linear.app": siLinear,
  "figma.com": siFigma,
  "notion.so": siNotion,

  // Social
  "telegram.org": siTelegram, "t.me": siTelegram, "telegra.ph": siTelegram, "telesco.pe": siTelegram,
  "discord.com": siDiscord, "discordapp.com": siDiscord, "discordapp.net": siDiscord, "discord.gg": siDiscord,
  "x.com": siX, "twitter.com": siX, "twimg.com": siX, "t.co": siX,
  "reddit.com": siReddit, "redd.it": siReddit, "redditstatic.com": siReddit, "redditmedia.com": siReddit,
  "whatsapp.com": siWhatsapp, "whatsapp.net": siWhatsapp,
  "instagram.com": siInstagram, "cdninstagram.com": siInstagram,
  "facebook.com": siFacebook, "fbcdn.net": siFacebook,
  "threads.net": siThreads,
  "bsky.app": siBluesky,
  "signal.org": siSignal,
  "line.me": siLine,
  "wechat.com": siWechat,
  "qq.com": siQq,
  "weibo.com": siSinaweibo,
  "zhihu.com": siZhihu,
  "xiaohongshu.com": siXiaohongshu,
  "pinterest.com": siPinterest,

  // Gaming
  "steampowered.com": siSteam, "steamcommunity.com": siSteam, "steamstatic.com": siSteam, "steamcontent.com": siSteam,
  "epicgames.com": siEpicgames,
  "playstation.net": siPlaystation, "playstation.com": siPlaystation,
  "riotgames.com": siRiotgames, "leagueoflegends.com": siRiotgames,
  "roblox.com": siRoblox, "rbxcdn.com": siRoblox,
  "ubisoft.com": siUbisoft,

  // Music
  "spotify.com": siSpotify, "scdn.co": siSpotify, "spotifycdn.com": siSpotify,
  "soundcloud.com": siSoundcloud, "sndcdn.com": siSoundcloud,

  // Cloud & infra
  "google.com": siGoogle, "googleapis.com": siGoogle, "gstatic.com": siGoogle, "googleusercontent.com": siGoogle, "1e100.net": siGoogle, "gvt1.com": siGoogle, "gvt2.com": siGoogle,
  "apple.com": siApple, "mzstatic.com": siApple, "cdn-apple.com": siApple, "aaplimg.com": siApple,
  "icloud.com": siIcloud, "icloud-content.com": siIcloud,
  "cloudflare.com": siCloudflare, "cloudflare.net": siCloudflare, "cloudflareinsights.com": siCloudflare, "workers.dev": siCloudflare, "pages.dev": siCloudflare,
  "fastly.net": siFastly,
  "akamai.net": siAkamai, "akamaized.net": siAkamai, "akamaihd.net": siAkamai,
  "dropbox.com": siDropbox, "dropboxusercontent.com": siDropbox,
  "tailscale.com": siTailscale, "tailscale.io": siTailscale,

  // News & shopping
  "wikipedia.org": siWikipedia, "wikimedia.org": siWikipedia,
  "nytimes.com": siNewyorktimes, "nyt.com": siNewyorktimes,
  "medium.com": siMedium,
  "substack.com": siSubstack,
  "taobao.com": siTaobao, "tmall.com": siTaobao,
  "shopify.com": siShopify,
  "aliexpress.com": siAliexpress,
  "ebay.com": siEbay,
};

const monochromeIcons = new Set<SimpleIcon>([
  siGithub, siApple, siTiktok, siWikipedia, siX, siVercel, siNotion, siCursor,
  siMedium, siNewyorktimes, siThreads, siSteam, siEpicgames, siUbisoft, siOpenrouter,
]);

const CATEGORY_COLORS: Record<string, string> = {
  video: "#336dff",
  ai: "#8a5af8",
  dev: "#0dbca5",
  social: "#ff922f",
  gaming: "#e85d8a",
  music: "#20b26c",
  cloud: "#4f9ef8",
  news: "#f0b429",
  shopping: "#ef5b5b",
  other: "#8a96ad",
};

function iconForHost(host: string): SimpleIcon | undefined {
  const normalized = host.trim().toLowerCase().replace(/\.+$/, "");
  if (Object.hasOwn(hostBrands, normalized)) return hostBrands[normalized];
  const root = rootDomain(normalized);
  if (Object.hasOwn(brands, root)) return brands[root];
  return undefined;
}

function Website({ host, isCategory = false, category }: { host: string; isCategory?: boolean; category?: string }) {
  if (isCategory) {
    const label = Object.hasOwn(categoryLabels, host) ? categoryLabel(host) : host;
    const catId = category || host;
    const color = Object.hasOwn(CATEGORY_COLORS, catId) ? CATEGORY_COLORS[catId] : CATEGORY_COLORS.other;
    return <span className="website" title={label}>
      <span className="cat-icon" style={{ color }}><Tag size={15} /></span>
      <span>{label}</span>
    </span>;
  }
  const icon = iconForHost(host);
  return <span className="website" title={host}>
    {icon ? <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden>
      <path fill={monochromeIcons.has(icon) ? "currentColor" : `#${icon.hex}`} d={icon.path} />
    </svg> : <Globe2 size={18} />}
    <span>{host}</span>
  </span>;
}

function Person({ row }: { row: Row }) {
  const display = row.aliasName || row.user;
  const seed = row.aliasId || row.user;
  const number = Array.from(seed).reduce((sum, character) => (sum * 17 + character.charCodeAt(0)) % 997, 0);
  const initial = Array.from(display)[0]?.toUpperCase() || "?";
  const username = display !== row.user && !display.endsWith(`(${row.user})`) ? row.user : "";
  const tip = [display, username, row.ip].filter(Boolean).join(" · ");
  return <span className="person" title={tip}>
    <span className={`avatar tone-${number % 6}`} aria-hidden>{initial}</span>
    <span className="person-meta">
      <span className="person-name">{display}</span>
      {(username || row.aliasGroup) && <small className="person-sub">
        {username && <span>{username}</span>}
        {row.aliasGroup && <span className="alias-tag">{row.aliasGroup}</span>}
      </small>}
    </span>
  </span>;
}

type RecordsBaseProps = {
  data: DashboardReport;
  query: Query;
  navigate: (changes: Partial<Query>) => void;
};

type RecordsProps = RecordsBaseProps & {
  onEditAlias?: (member: string, existingId?: string) => void;
};

function drill(query: Query, row: Row, user: boolean): Partial<Query> {
  const logs = user ? query.host : query.user;
  return {
    view: logs ? "logs" : user ? "sites" : "users",
    ...(user ? { user: row.user } : { host: query.group === "category" ? row.category || row.host : row.host }),
    search: "",
    sort: logs ? "last" : "total",
  };
}

export function Ranking({ data, query, navigate, kind }: RecordsBaseProps & { kind: "users" | "sites" }) {
  const user = kind === "users";
  const rows = data[kind];
  const highest = rows[0] ? rows[0].down + rows[0].up : 0;
  const total = data.current.down + data.current.up;
  const label = user ? "用户" : "网站";
  return <section className={`panel ranking ${kind}`}>
    <div className="panel-heading">
      <h2>{label}流量排行</h2>
      <button type="button" className="more" onClick={() => navigate({ view: kind })}>查看全部 <ChevronRight size={15} /></button>
    </div>
    <div className="rank-grid rank-label"><span>排名</span><span>{label}</span><span>总流量</span><span>占比</span></div>
    {rows.map((row, index) => {
      const volume = row.down + row.up;
      return <button type="button" key={user ? row.user : row.host} className="rank-grid rank-item" onClick={() => navigate(drill(query, row, user))}>
        <span className="rank-index">{index + 1}</span>
        {user ? <Person row={row} /> : <Website host={row.host} isCategory={query.group === "category"} category={row.category} />}
        <span className="volume"><span className="bar"><i style={{ width: `${highest ? volume / highest * 100 : 0}%` }} /></span>{bytes(volume)}</span>
        <span>{total ? (volume / total * 100).toFixed(1) : 0}%</span>
      </button>;
    })}
    {!rows.length && <Empty />}
  </section>;
}

function Empty() {
  return <div className="empty">此时间段内暂无匹配记录</div>;
}

const groupOptions: Array<{ key: Query["group"]; label: string }> = [
  { key: "host", label: "完整域名" },
  { key: "root", label: "主域名" },
  { key: "category", label: "服务分类" },
];

export function Records({ data, query, navigate, onEditAlias }: RecordsProps) {
  const dateLabel = useDateLabel();
  const { view, page, user, host, excludeUser, direction, group, compare } = query;
  const logs = view === "logs";
  const users = view === "users";
  const sites = view === "sites";
  const rows = logs ? data.logs : users ? data.users : data.sites;
  const pages = Math.max(1, Math.ceil(data.count / pageSize));
  const [search, setSearch] = useState(query.search);
  useEffect(() => setSearch(query.search), [query.search, view]);

  const compareItems = parseList(compare);
  const excludedNodes = parseList(query.excludeNode);
  const excludedUsers = parseList(excludeUser);
  const categories = data.categories ?? [];
  const categoryTotal = categories.reduce((sum, item) => sum + item.down + item.up, 0);

  const headings = logs
    ? ["最近访问", "用户", "来源 IP", "网站", "协议", "规则", "出站节点", "下载", "上传", "新连接"]
    : [users ? "用户" : group === "category" ? "服务分类" : group === "root" ? "主域名" : "网站",
      ...(users ? ["来源 IP"] : []),
      "总流量", "下载", "上传", users ? "访问网站" : "活跃用户", "新连接", "最近访问", "操作"];

  return <>
    {(user || host || compare) && <Trend data={data} query={query} navigate={navigate} />}

    {sites && categories.length > 0 && categoryTotal > 0 && <section className="panel category-panel">
      <div className="category-head">
        <h3>服务分类占比</h3>
        <span className="category-total">共 {categories.length} 类 · {bytes(categoryTotal)}</span>
      </div>
      <div className="category-bar" role="presentation">
        {categories.map(item => {
          const share = (item.down + item.up) / categoryTotal;
          const color = CATEGORY_COLORS[item.category] ?? CATEGORY_COLORS.other;
          return <i
            key={item.category}
            style={{ width: `${Math.max(0.5, share * 100)}%`, background: color }}
            title={`${item.label}：${bytes(item.down + item.up)} (${percent(share)})`}
          />;
        })}
      </div>
      <div className="category-chips">
        {categories.map(item => {
          const volume = item.down + item.up;
          const share = volume / categoryTotal;
          const color = CATEGORY_COLORS[item.category] ?? CATEGORY_COLORS.other;
          const active = query.group === "category" && query.host === item.category;
          return <button
            key={item.category}
            type="button"
            className="category-chip"
            aria-pressed={active}
            onClick={() => navigate({
              group: "category",
              host: active ? "" : item.category,
              search: "",
              compare: "",
            })}
          >
            <i style={{ background: color }} />
            <span>{item.label}</span>
            <b>{percent(share)}</b>
            <small>{bytes(volume)}</small>
          </button>;
        })}
      </div>
    </section>}

    <section className="panel detail-panel">
      <div className="detail-head">
        <div>
          <h2>{logs ? "访问明细" : users ? "用户列表" : "网站列表"}<span>{data.count.toLocaleString("zh-CN")}</span></h2>
          <p>下载 {bytes(data.current.down)}　上传 {bytes(data.current.up)}　新连接 {data.current.hits.toLocaleString("zh-CN")}</p>
          {compare && <p>对比仅影响上方曲线。列表和导出包含当前筛选范围内的全部{logs ? "记录" : users ? "用户" : "网站"}。</p>}
        </div>

        {sites && <div className="segments group-segments" role="group" aria-label="网站聚合方式">
          {groupOptions.map(option => <button
            key={option.key}
            type="button"
            aria-pressed={group === option.key}
            onClick={() => navigate({ group: option.key, host: "", compare: "" })}
          >{option.label}</button>)}
        </div>}

        <form className="search" onSubmit={event => { event.preventDefault(); navigate({ search: search.trim() }); }}>
          <button type="submit" aria-label="搜索"><Search size={16} /></button>
          <input maxLength={120} aria-label={logs ? "搜索用户、IP、网站或出站" : users ? "搜索用户或 IP" : "搜索网站或分类"}
            placeholder={logs ? "搜索用户、IP、网站或出站" : users ? "搜索用户或 IP" : group === "category" ? "搜索网站或分类" : "搜索网站"}
            value={search} onChange={event => setSearch(event.target.value)} />
          {!!search && <button type="button" aria-label="清空搜索" onClick={() => { setSearch(""); navigate({ search: "" }); }}><X size={14} /></button>}
        </form>

        {logs && <button
          type="button"
          className="action quick-toggle"
          aria-pressed={direction === "up_gt_down"}
          onClick={() => navigate({ direction: direction === "up_gt_down" ? "" : "up_gt_down" })}
        >
          <ArrowUpDown size={14} />仅上传 &gt; 下载
        </button>}

        <label className="sort"><SlidersHorizontal size={15} />
          <select value={query.sort} aria-label="排序方式" onChange={event => navigate({ sort: event.target.value as Query["sort"] })}>
            {Object.entries(sorts).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
          </select>
        </label>
      </div>

      <div className="table-wrap"><table>
        <thead><tr>{headings.map(heading => <th key={heading}>{heading}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => {
          const entityKey = users ? row.user : sites && group === "category" ? (row.category || row.host) : row.host;
          const inCompare = compareItems.includes(entityKey);
          const compareFull = !inCompare && compareItems.length >= 5;
          const isExcludedUser = users && excludedUsers.includes(row.user);
          const name = <button type="button" onClick={() => navigate(logs ? { view: "sites", user: row.user, host: "", search: "", sort: "total" } : drill(query, row, true))}>
            <Person row={row} />
          </button>;
          const site = <button
            type="button"
            onClick={() => {
              if (sites && group === "category") {
                const catId = row.category || row.host;
                navigate({ group: "category", host: query.host === catId ? "" : catId, search: "" });
              } else {
                navigate(logs ? { view: "users", host: row.host, group: "host", user: "", search: "", sort: "total" } : drill(query, row, false));
              }
            }}
          >
            <Website host={row.host} isCategory={sites && group === "category"} category={row.category} />
          </button>;
          const ruleLabel = row.rule ? (row.rulePayload ? `${row.rule}:${row.rulePayload}` : row.rule) : "";

          return <tr key={index}>
            {logs ? <>
              <td>{dateLabel(row.last, "seconds")}</td>
              <td>{name}</td>
              <td>{row.ip}</td>
              <td>{site}</td>
              <td>{row.network}</td>
              <td>
                {row.rule ? <button
                  type="button"
                  className="rule-pill"
                  title={row.chain ? `${ruleLabel} · 策略组 ${row.chain}` : ruleLabel}
                  aria-pressed={query.rule === ruleLabel}
                  onClick={() => navigate({ rule: query.rule === ruleLabel ? "" : ruleLabel })}
                >{ruleLabel}</button> : <span className="muted-dash">—</span>}
              </td>
              <td>
                <span className="node-cell">
                  <button
                    type="button"
                    className="node-link"
                    title={row.outbound}
                    aria-pressed={query.node === row.outbound}
                    onClick={() => navigate(selectNode(query, query.node === row.outbound ? "" : row.outbound))}
                  >{row.outbound}</button>
                  <button
                    type="button"
                    className="inline-exclude"
                    aria-pressed={excludedNodes.includes(row.outbound)}
                    title={`排除节点 ${row.outbound}`}
                    aria-label={`排除节点 ${row.outbound}`}
                    onClick={() => navigate(excludeNode(query, row.outbound))}
                  ><EyeOff size={13} /></button>
                </span>
              </td>
            </> : <>
              <td>{users ? name : site}</td>
              {users && <td>{row.ip}</td>}
              <td><b>{bytes(row.down + row.up)}</b></td>
            </>}
            <td>{bytes(row.down)}</td>
            <td>{bytes(row.up)}</td>
            {!logs && <td>{row.peers}</td>}
            <td>{row.hits.toLocaleString("zh-CN")}</td>
            {!logs && <td>{dateLabel(row.last)}</td>}
            {!logs && <td>
              <div className="row-actions">
                {users && onEditAlias && <button
                  type="button"
                  className="icon-btn"
                  title="编辑别名或合并设备 IP"
                  aria-label={`编辑 ${row.aliasName || row.user} 的别名`}
                  onClick={() => onEditAlias(row.user, row.aliasId)}
                ><Pencil size={14} /></button>}
                {users && <button
                  type="button"
                  className="icon-btn"
                  aria-pressed={isExcludedUser}
                  title={isExcludedUser ? "取消排除此用户" : "排除此用户"}
                  aria-label={`排除用户 ${row.aliasName || row.user}`}
                  onClick={() => navigate({
                    excludeUser: toggleListItem(excludeUser, row.user),
                    user: query.user === row.user ? "" : query.user,
                  })}
                ><EyeOff size={14} /></button>}
                <button
                  type="button"
                  className="icon-btn"
                  aria-pressed={inCompare}
                  disabled={compareFull}
                  title={compareFull ? "最多同时对比 5 项" : inCompare ? "移出对比" : "加入多实体趋势对比"}
                  aria-label={`${inCompare ? "移出" : "加入"}对比 ${entityKey}`}
                  onClick={() => navigate({ compare: toggleListItem(compare, entityKey, 5), breakdown: "" })}
                ><GitCompareArrows size={14} /></button>
              </div>
            </td>}
          </tr>;
        })}</tbody>
      </table></div>

      {!rows.length && <Empty />}

      <div className="pagination">
        <span>{logs ? "按分钟、用户、来源 IP、网站、协议和出站合并" : "点击名称查看关联数据"}</span>
        <Button isIconOnly className="action" size="sm" aria-label="上一页" isDisabled={page <= 1} onPress={() => navigate({ page: page - 1 })}><ChevronLeft size={16} /></Button>
        {page} / {pages}
        <Button isIconOnly className="action" size="sm" aria-label="下一页" isDisabled={page >= pages} onPress={() => navigate({ page: page + 1 })}><ChevronRight size={16} /></Button>
      </div>
    </section>
  </>;
}
