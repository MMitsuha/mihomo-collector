import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryLabel, categoryLabels, rootDomain, serviceCategory } from "../lib/domains.ts";
import { isDirectNode, parseQuery } from "../lib/model.ts";

test("rootDomain extracts eTLD+1 and handles multi-part TLDs, IPs and single labels", () => {
  assert.equal(rootDomain("rr3---sn-ogueln7z.googlevideo.com"), "googlevideo.com");
  assert.equal(rootDomain("api.github.com"), "github.com");
  assert.equal(rootDomain("API.GitHub.COM."), "github.com");
  assert.equal(rootDomain("example.com"), "example.com");

  // Multi-part TLDs
  assert.equal(rootDomain("www.bbc.co.uk"), "bbc.co.uk");
  assert.equal(rootDomain("bbc.co.uk"), "bbc.co.uk");
  assert.equal(rootDomain("news.sina.com.cn"), "sina.com.cn");
  assert.equal(rootDomain("www.tsinghua.edu.cn"), "tsinghua.edu.cn");
  assert.equal(rootDomain("shop.rakuten.co.jp"), "rakuten.co.jp");
  assert.equal(rootDomain("news.gov.hk"), "news.gov.hk");
  assert.equal(rootDomain("sub.example.com.hk"), "example.com.hk");
  assert.equal(rootDomain("a.b.example.com.tw"), "example.com.tw");
  assert.equal(rootDomain("portal.example.com.au"), "example.com.au");
  assert.equal(rootDomain("api.example.com.sg"), "example.com.sg");
  assert.equal(rootDomain("cdn.example.co.kr"), "example.co.kr");
  assert.equal(rootDomain("shop.example.com.br"), "example.com.br");

  // IPs and single-label hosts returned unchanged
  assert.equal(rootDomain("192.168.1.1"), "192.168.1.1");
  assert.equal(rootDomain("2001:db8::1"), "2001:db8::1");
  assert.equal(rootDomain("::1"), "::1");
  assert.equal(rootDomain("localhost"), "localhost");
  assert.equal(rootDomain("未知目标"), "未知目标");
  assert.equal(rootDomain(""), "");
});

test("serviceCategory classifies CDN, AI, dev, social, gaming, music, cloud, news and fallback", () => {
  const cases: [string, string][] = [
    ["rr3---sn-ogueln7z.googlevideo.com", "video"],
    ["upos-sz-mirror.bilivideo.com", "video"],
    ["netflix.com", "video"],
    ["api.openai.com", "ai"],
    ["anthropic.com", "ai"],
    ["claude.ai", "ai"],
    ["chatgpt.com", "ai"],
    ["api.deepseek.com", "ai"],
    ["generativelanguage.googleapis.com", "ai"],
    ["api.github.com", "dev"],
    ["hub.docker.com", "dev"],
    ["registry.npmjs.org", "dev"],
    ["files.pypi.org", "dev"],
    ["app.vercel.com", "dev"],
    ["web.telegram.org", "social"],
    ["gateway.discord.com", "social"],
    ["x.com", "social"],
    ["www.reddit.com", "social"],
    ["web.whatsapp.com", "social"],
    ["store.steampowered.com", "gaming"],
    ["epicgames.com", "gaming"],
    ["xboxlive.com", "gaming"],
    ["playstation.net", "gaming"],
    ["open.spotify.com", "music"],
    ["music.apple.com", "music"],
    ["www.apple.com", "cloud"],
    ["edge.icloud-content.com", "cloud"],
    ["icloud.com", "cloud"],
    ["cdn.cloudflare.com", "cloud"],
    ["s3.amazonaws.com", "cloud"],
    ["login.microsoft.com", "cloud"],
    ["storage.googleapis.com", "cloud"],
    ["en.wikipedia.org", "news"],
    ["www.bbc.co.uk", "news"],
    ["www.nytimes.com", "news"],
    ["unknown.example", "other"],
    ["192.168.1.1", "other"],
    ["", "other"],
  ];

  for (const [host, expected] of cases) {
    const result = serviceCategory(host);
    assert.equal(result.id, expected, `Expected ${host} -> ${expected}, got ${result.id}`);
    assert.equal(result.label, categoryLabels[expected]);
  }
  assert.equal(categoryLabel("other"), "其他服务");
  assert.equal(categoryLabel("nonexistent"), "其他服务");
  assert.equal(categoryLabel("constructor"), "其他服务");
});

test("isDirectNode identifies direct policy names case-insensitively and ignores proxies", () => {
  for (const node of ["DIRECT", "direct", "Direct", "直连", "全球直连", "国内直连", "🎯 全球直连", "  direct "]) {
    assert.equal(isDirectNode(node), true, `Expected direct: ${node}`);
  }
  for (const node of ["", "香港 01", "PROXY", "Redirect", "direct.example.com", "🐟 漏网之鱼"]) {
    assert.equal(isDirectNode(node), false, `Expected non-direct: ${node}`);
  }
});

test("parseQuery parses new filters safely and falls back on invalid values", () => {
  const valid = parseQuery(new URLSearchParams(
    "view=rules&range=billing&excludeNode=DIRECT&excludeUser=guest&group=root&direction=up_gt_down&minBytes=1048576&breakdown=nodes&compare=a,b&rule=MATCH&tzOffset=0",
  ));
  assert.equal(valid.view, "rules");
  assert.equal(valid.range, "billing");
  assert.equal(valid.excludeNode, "DIRECT");
  assert.equal(valid.excludeUser, "guest");
  assert.equal(valid.group, "root");
  assert.equal(valid.direction, "up_gt_down");
  assert.equal(valid.minBytes, 1048576);
  assert.equal(valid.breakdown, "nodes");
  assert.equal(valid.compare, "a,b");
  assert.equal(valid.rule, "MATCH");
  assert.equal(valid.tzOffset, 0);

  const invalid = parseQuery(new URLSearchParams(
    "group=toString&direction=down&minBytes=-50&breakdown=constructor&tzOffset=999",
  ));
  assert.deepEqual(invalid, parseQuery(new URLSearchParams()));
  assert.equal(invalid.tzOffset, -480);
  assert.equal(invalid.minBytes, 0);
  assert.equal(invalid.group, "host");
  assert.equal(invalid.direction, "");
  assert.equal(invalid.breakdown, "");
});
