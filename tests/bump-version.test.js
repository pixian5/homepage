import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bumpVersion, run } from "../scripts/bump-version.mjs";

describe("bump-version", async () => {
  let tmpDir;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "bump-version-"));
    await fs.writeFile(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", version: "1.2" }) + "\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(tmpDir, "manifest.chrome.json"),
      JSON.stringify({ manifest_version: 3, version: "1.2" }) + "\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(tmpDir, "manifest.firefox.json"),
      JSON.stringify({ manifest_version: 2, version: "1.2" }) + "\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(tmpDir, "manifest.safari.json"),
      JSON.stringify({ manifest_version: 3, version: "1.2" }) + "\n",
      "utf8",
    );
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("旧两段版本补零后按 +0.0.1 递增", async () => {
    assert.equal(await run(tmpDir), "1.2.1");

    const pkg = JSON.parse(await fs.readFile(path.join(tmpDir, "package.json"), "utf8"));
    assert.equal(pkg.version, "1.2.1");
  });

  it("命令行在指定工作目录构建时输出同步版本", async () => {
    const script = fileURLToPath(new URL("../scripts/bump-version.mjs", import.meta.url));
    const output = execFileSync(process.execPath, [script], { cwd: tmpDir, encoding: "utf8", windowsHide: true });
    assert.equal(output.trim(), "版本已同步：1.2.1");
    assert.equal((await fs.readFile(path.join(tmpDir, "VERSION"), "utf8")).trim(), "1.2.1");
  });

  it("同步全部浏览器清单版本", async () => {
    await run(tmpDir);

    for (const file of ["manifest.chrome.json", "manifest.firefox.json", "manifest.safari.json"]) {
      const json = JSON.parse(await fs.readFile(path.join(tmpDir, file), "utf8"));
      assert.equal(json.version, "1.2.1");
    }
  });

  it("同步更新网页离线缓存发布版本", async () => {
    await fs.mkdir(path.join(tmpDir, "src"));
    await fs.writeFile(path.join(tmpDir, "src", "sw.js"), 'const RELEASE_VERSION = "0.0.1";\n');
    await run(tmpDir);
    assert.match(await fs.readFile(path.join(tmpDir, "src", "sw.js"), "utf8"), /RELEASE_VERSION = "1.2.1"/);
  });

  it("版本文件、锁文件及漂移的清单统一跟随包版本", async () => {
    await fs.writeFile(
      path.join(tmpDir, "package-lock.json"),
      JSON.stringify({
        version: "0.0.0",
        packages: { "": { version: "0.0.0" } },
      }),
    );
    await fs.writeFile(path.join(tmpDir, "manifest.firefox.json"), JSON.stringify({ version: "0.0.8" }));
    await run(tmpDir);
    const lock = JSON.parse(await fs.readFile(path.join(tmpDir, "package-lock.json"), "utf8"));
    assert.equal(lock.version, "1.2.1");
    assert.equal(lock.packages[""].version, "1.2.1");
    assert.equal((await fs.readFile(path.join(tmpDir, "VERSION"), "utf8")).trim(), "1.2.1");
    assert.equal(JSON.parse(await fs.readFile(path.join(tmpDir, "manifest.firefox.json"), "utf8")).version, "1.2.1");
  });
});

it("版本各段按十进制进位", async () => {
  assert.equal(bumpVersion("0.0.9"), "0.1.0");
  assert.equal(bumpVersion("0.9.9"), "1.0.0");
  assert.equal(bumpVersion("25.9"), "25.9.1");
  assert.throws(() => bumpVersion("invalid"), /无效版本号/);
});
