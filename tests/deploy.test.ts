import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "mihomo-deploy-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = join(cwd, "gitlab-file-variable");
  function run(script: string) {
    return spawnSync(process.execPath, [resolve("deploy", script)], {
      cwd, encoding: "utf8", env: { NODE_ENV: "test", PATH: cwd, COLLECTOR_CONFIG: file,
        COLLECTOR_HOST: "collector.example.org", KUBE_NODE_NAME: "node-1" },
    });
  }
  return { cwd, file, run };
}

test("deployment checks the actual file variable and publishes only IDs and its digest", t => {
  const { cwd, file, run } = fixture(t);
  const config = JSON.stringify({ instances: [
    { id: "office", endpoint: "https://office.test", secret: "do-not-log" },
    { id: "home", endpoint: "http://home.test" },
  ] });
  writeFileSync(file, config);
  const result = run("preflight.mjs");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /do-not-log/);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, "expected-instances.json"), "utf8")), ["office", "home"]);
  assert.equal(readFileSync(join(cwd, "config.sha256"), "utf8").trim(), createHash("sha256").update(config).digest("hex"));
});

test("missing, malformed, or invalid deployment files fail before any artifacts are written", t => {
  const { cwd, file, run } = fixture(t);
  writeFileSync(join(cwd, "config.json"), '{"instances":[{"id":"fallback","endpoint":"http://test"}]}');
  for (const content of [undefined, '{"secret":"do-not-log",}', '{"instances":[{"id":"a","endpoint":"http://a","retention":365}]}']) {
    if (content !== undefined) writeFileSync(file, content);
    const result = run("preflight.mjs");
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stderr + result.stdout, /do-not-log/);
    assert.equal(existsSync(join(cwd, "expected-instances.json")), false);
    assert.equal(existsSync(join(cwd, "config.sha256")), false);
  }
});
