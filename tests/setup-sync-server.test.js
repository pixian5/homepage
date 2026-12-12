import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const script = path.join(root, "scripts", "setup-sync-server.sh");

function runSetup(args) {
  return spawnSync("bash", [script, ...args], {
    cwd: root,
    env: { ...process.env, SYNC_TOKEN: "" },
    encoding: "utf8",
  });
}

describe("setup-sync-server", () => {
  it("首次安装使用随机令牌且试运行日志隐藏令牌内容", async () => {
    const result = runSetup(["--dry-run"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Token=已设置/);
    const source = await readFile(script, "utf8");
    assert.match(source, /randomBytes\(32\)/);
    assert.doesNotMatch(source, /TOKEN="9"/);
    assert.doesNotMatch(result.stdout, /[a-f0-9]{64}/);
  });

  it("接受显式指定的令牌", () => {
    const result = runSetup(["--dry-run", "--token", "9"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Token=已设置/);
  });
});
