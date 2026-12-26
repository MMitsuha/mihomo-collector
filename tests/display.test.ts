import assert from "node:assert/strict";
import { test } from "node:test";
import {
  amount,
  bytes,
  duration,
  expiryLabel,
  initialDateLabel,
  intervalLabel,
  localDateLabel,
  percent,
  speed,
  trendTicks,
} from "../components/format.ts";

test("chart windows show minute bounds, including midnight, and full days stay compact", () => {
  const start = Date.parse("2026-12-26T00:00:00+08:00") / 60000;
  assert.equal(intervalLabel(start + 225, start + 235, initialDateLabel), "12/26 03:45 – 03:55");
  assert.equal(intervalLabel(start - 5, start + 5, initialDateLabel), "12/25 23:55 – 12/26 00:05");
  assert.equal(intervalLabel(start, start + 1440, initialDateLabel), "12/26");
  assert.equal(intervalLabel(start, start + 2880, initialDateLabel), "12/26 – 12/27");
});

test("initial time labels are stable across time zones and then follow the browser", t => {
  const original = process.env.TZ;
  t.after(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  const now = Date.parse("2026-12-16T16:02:22Z");
  process.env.TZ = "UTC";
  assert.equal(initialDateLabel(now, "seconds"), "12/17 00:02:22");
  assert.equal(localDateLabel(now, "seconds"), "12/16 16:02:22");
  process.env.TZ = "Asia/Shanghai";
  assert.equal(initialDateLabel(now, "seconds"), "12/17 00:02:22");
  assert.equal(localDateLabel(now, "seconds"), "12/17 00:02:22");
});

test("trend labels are anchored to actual data points including the last bucket", () => {
  for (const length of [1, 2, 60, 144, 168, 180]) {
    const ticks = trendTicks(length, 8);
    assert.deepEqual(ticks[0], { index: 0, position: 0 });
    assert.deepEqual(ticks.at(-1), { index: length - 1, position: length === 1 ? 0 : 1 });
    assert.equal(new Set(ticks.map(tick => tick.index)).size, ticks.length);
    for (const tick of ticks) assert.equal(Math.round(tick.position * (length - 1)), tick.index);
  }
});

test("amount, bytes, and speed format SI units cleanly", () => {
  assert.deepEqual(amount(0), ["0", "B"]);
  assert.equal(bytes(1500), "1.50 KB");
  assert.equal(speed(0), "0 B/s");
  assert.equal(speed(-42), "0 B/s");
  assert.equal(speed(1500), "1.50 KB/s");
  assert.equal(speed(2_500_000), "2.50 MB/s");
  assert.equal(speed(Number.NaN), "0 B/s");
});

test("duration formats seconds, minutes, hours, and days in Chinese", () => {
  assert.equal(duration(0), "0 秒");
  assert.equal(duration(-5), "0 秒");
  assert.equal(duration(45), "45 秒");
  assert.equal(duration(60), "1 分");
  assert.equal(duration(12 * 60 + 30), "12 分 30 秒");
  assert.equal(duration(2 * 3600), "2 小时");
  assert.equal(duration(2 * 3600 + 15 * 60), "2 小时 15 分");
  assert.equal(duration(3 * 86400), "3 天");
  assert.equal(duration(3 * 86400 + 4 * 3600), "3 天 4 小时");
});

test("percent formats ratios cleanly with one decimal place", () => {
  assert.equal(percent(0), "0.0%");
  assert.equal(percent(0.964), "96.4%");
  assert.equal(percent(1), "100.0%");
  assert.equal(percent(-0.2), "0.0%");
  assert.equal(percent(Number.NaN), "0.0%");
});

test("expiryLabel handles perpetual, expired, days, hours, and minutes", () => {
  const nowMs = Date.parse("2026-12-25T12:00:00Z");
  const nowSec = Math.floor(nowMs / 1000);
  assert.equal(expiryLabel(0, nowMs), "长期有效");
  assert.equal(expiryLabel(-100, nowMs), "长期有效");
  assert.equal(expiryLabel(nowSec, nowMs), "已到期");
  assert.equal(expiryLabel(nowSec - 3600, nowMs), "已到期");
  assert.equal(expiryLabel(nowSec + 42 * 86400, nowMs), "剩余 42 天");
  assert.equal(expiryLabel(nowSec + 12 * 3600, nowMs), "剩余 12 小时");
  assert.equal(expiryLabel(nowSec + 1800, nowMs), "剩余 30 分钟");
  assert.equal(expiryLabel(nowSec + 42 * 86400, nowSec), "剩余 42 天");
});
