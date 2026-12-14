#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { defaultData, getStorageKey } from "../src/js/storage.js";
import { stopBrowser, trackChildShutdown } from "../tests/helpers/browser-process.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const execFileAsync = promisify(execFile);
const requested = process.argv.slice(2);
const browsers = requested.length ? requested : ["chrome", "firefox"];
assert.ok(
  browsers.every((name) => ["chrome", "firefox"].includes(name)),
  "仅支持 chrome / firefox",
);

async function browserBinary(browser) {
  const candidates =
    browser === "firefox"
      ? [
          process.env.FIREFOX_E2E_BINARY,
          "/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox",
          "/usr/bin/firefox",
        ]
      : [process.env.CHROME_E2E_BINARY];
  if (browser === "chrome") {
    const cache = path.join(os.homedir(), "Library/Caches/ms-playwright");
    const versions = await readdir(cache).catch(() => []);
    for (const name of versions
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort()
      .reverse()) {
      candidates.push(
        path.join(
          cache,
          name,
          "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        ),
      );
    }
    candidates.push(
      "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    );
  }
  for (const candidate of candidates.filter(Boolean)) {
    if (
      await access(candidate).then(
        () => true,
        () => false,
      )
    )
      return candidate;
  }
  throw new Error(`${browser} 测试浏览器不存在；请指定 ${browser === "chrome" ? "CHROME" : "FIREFOX"}_E2E_BINARY`);
}

export async function runBrowser(browser, options = {}) {
  const binary = await browserBinary(browser);
  const { stdout } = await execFileAsync(binary, ["--version"], { timeout: 5000, maxBuffer: 16384 });
  const version = stdout.trim();
  // 普通 Chrome 已忽略命令行扩展加载参数；提前识别，避免无意义地等待页面回报。
  if (browser === "chrome" && !/^(Google Chrome for Testing|Chromium)\s+\d+\./m.test(version)) {
    throw new Error(
      `扩展冒烟测试需要 Chrome for Testing（测试版浏览器）或 Chromium（开源浏览器）；当前为 ${version}。请用 CHROME_E2E_BINARY 指定测试版可执行文件。`,
    );
  }
  console.log(`[smoke] ${browser}：${version}；可执行文件：${binary}`);
  const temp = await mkdtemp(path.join(os.tmpdir(), `homepage-smoke-${browser}-`));
  const profile = path.join(temp, "profile");
  const extension = path.join(temp, "extension");
  const nonce = randomUUID();
  let child;
  let output = "";
  let progress = "尚未收到页面进度";
  let settle;
  const report = new Promise((resolve) => {
    settle = resolve;
  });
  const server = createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    if (req.method === "GET" && req.url === "/smoke-page.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        "<!doctype html><html><head><meta charset='utf-8'><title>Smoke Target Page</title></head><body><h1>Smoke Target</h1></body></html>",
      );
      return;
    }
    if (req.method !== "POST" || ![`/${nonce}`, `/${nonce}/progress`].includes(req.url)) {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 32000) {
        res.writeHead(413).end();
        return;
      }
    }
    try {
      const result = JSON.parse(body);
      if (req.url.endsWith("/progress")) {
        progress = String(result.label || "");
        res.end("ok");
        return;
      }
      assert.equal(result.browser, browser);
      res.end("ok");
      settle(result);
    } catch {
      res.writeHead(400).end();
    }
  });
  let timer;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    await mkdir(profile, { recursive: true });
    await cp(path.join(root, "dist", browser), extension, { recursive: true });
    const fixture = options.fixture ? structuredClone(options.fixture) : defaultData();
    Object.assign(fixture.settings, {
      language: "zh-CN",
      backgroundType: "color",
      syncEnabled: options.fixture?.settings?.syncEnabled || false,
      iconRetryHour: -1,
    });
    const config = {
      browser,
      storageKey: getStorageKey(),
      fixture,
      pageUrl: `http://127.0.0.1:${server.address().port}/smoke-page.html`,
      reportUrl: `http://127.0.0.1:${server.address().port}/${nonce}`,
      ...options.config,
    };
    const runner = await readFile(path.join(root, options.runner || "tests/browser-smoke/runner.js"), "utf8");
    await writeFile(
      path.join(extension, "js/smoke-runner.js"),
      `globalThis.HOMEPAGE_SMOKE = ${JSON.stringify(config)};\n${runner}`,
    );
    const htmlFile = path.join(extension, "newtab.html");
    const html = await readFile(htmlFile, "utf8");
    const patched = html.replace(
      /<script(?: type="module")? src="js\/app(?:\.ff)?\.js"><\/script>/,
      '<script src="js/smoke-runner.js"></script>',
    );
    assert.notEqual(patched, html, "缺少打包入口脚本");
    await writeFile(htmlFile, patched);
    // 后台脚本在临时配置首次安装扩展后打开测试页，不依赖固定扩展 ID。
    await writeFile(
      path.join(extension, "js/smoke-open.js"),
      [
        "const api = globalThis.browser || chrome;",
        'const open = () => api.tabs.create({ url: "newtab.html" });',
        "api.runtime.onInstalled.addListener(open);",
        "api.runtime.onStartup.addListener(open);",
        'let smokeOwnerTabId = null; api.runtime.onMessage.addListener((message, _sender, reply) => { if (message?.type !== "homepage_smoke_claim") return; if (smokeOwnerTabId === null) smokeOwnerTabId = message.tabId; reply({ claimed: smokeOwnerTabId === message.tabId }); });',
        'let scenarioClaimed = false; api.runtime.onMessage.addListener((message, _sender, reply) => { if (message?.type !== "homepage_test_claim") return; const claimed = !scenarioClaimed; scenarioClaimed = true; reply({ claimed }); });',
        ...(options.config?.coordinatorUrl
          ? [
              `api.tabs.onRemoved.addListener(async () => { const tabs = await api.tabs.query({}); if (!tabs.some(tab => tab.url?.startsWith(api.runtime.getURL("newtab.html")))) await fetch(${JSON.stringify(options.config.coordinatorUrl + "/pages_closed_" + browser)}, { method: "POST" }); });`,
            ]
          : []),
      ].join("\n") + "\n",
    );
    const manifestFile = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
    if (!options.runner || options.bookmarks) {
      // 隔离资料预授予书签权限，真实接口回归无需操作系统权限弹窗。
      manifest.permissions.push("bookmarks");
      manifest.optional_permissions = manifest.optional_permissions?.filter((permission) => permission !== "bookmarks");
      if (!manifest.optional_permissions?.length) delete manifest.optional_permissions;
      await writeFile(manifestFile, JSON.stringify(manifest));
    }
    let args;
    if (browser === "chrome") {
      const background = path.join(extension, manifest.background.service_worker);
      await writeFile(
        background,
        `${await readFile(background, "utf8")}\n${await readFile(path.join(extension, "js/smoke-open.js"), "utf8")}`,
      );
      args = [
        "--headless=new",
        "--no-sandbox",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-features=DisableLoadExtensionCommandLineSwitch",
        `--user-data-dir=${profile}`,
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        "about:blank",
      ];
    } else {
      manifest.background.scripts.push("js/smoke-open.js");
      await writeFile(manifestFile, JSON.stringify(manifest));
      await mkdir(path.join(profile, "extensions"));
      if (/Firefox 115\./.test(version)) {
        // 115 的第三版清单不会在安装时授予站点权限，模拟用户已授权本机测试站点。
        await writeFile(
          path.join(profile, "extension-preferences.json"),
          JSON.stringify({
            [manifest.browser_specific_settings.gecko.id]: { permissions: [], origins: ["http://127.0.0.1/*"] },
          }),
        );
      }
      await writeFile(
        path.join(profile, "user.js"),
        [
          'user_pref("xpinstall.signatures.required", false);',
          'user_pref("extensions.autoDisableScopes", 0);',
          'user_pref("extensions.enabledScopes", 15);',
          'user_pref("browser.shell.checkDefaultBrowser", false);',
          'user_pref("app.update.disabledForTesting", true);',
          'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
          // 临时 profile 默认仍可能连 Firefox 账号同步/扩展推荐/遥测，测一次冒烟就会拉一堆数据。
          'user_pref("services.sync.engine.tabs", false);',
          'user_pref("services.sync.engine.bookmarks", false);',
          'user_pref("services.sync.engine.history", false);',
          'user_pref("services.sync.engine.prefs", false);',
          'user_pref("services.sync.engine.addons", false);',
          'user_pref("identity.fxaccounts.enabled", false);',
          'user_pref("extensions.getAddons.cache.enabled", false);',
          'user_pref("extensions.systemAddon.update.enabled", false);',
          'user_pref("browser.discovery.enabled", false);',
          'user_pref("app.update.auto", false);',
          'user_pref("app.update.enabled", false);',
          'user_pref("toolkit.telemetry.enabled", false);',
          'user_pref("toolkit.telemetry.archive.enabled", false);',
          'user_pref("browser.newtabpage.activity-stream.feeds.system.topstories", false);',
          'user_pref("browser.newtabpage.activity-stream.feeds.section.topstories", false);',
        ].join("\n"),
      );
      const xpi = path.join(profile, "extensions", `${manifest.browser_specific_settings.gecko.id}.xpi`);
      await new Promise((resolve, reject) => {
        const zip = spawn("zip", ["-X", "-r", "-q", xpi, "."], { cwd: extension, stdio: "ignore" });
        zip.once("error", reject);
        zip.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`扩展压缩失败：${code}`))));
      });
      args = ["--headless", "--no-remote", "--new-instance", "--profile", profile, "about:blank"];
    }
    child = spawn(binary, args, {
      stdio: ["ignore", "pipe", "pipe"],
      // 更新重启可能消费命令行参数；环境变量继续约束为独立、无界面的测试实例。
      env: { ...process.env, ...(browser === "firefox" ? { MOZ_HEADLESS: "1", MOZ_NO_REMOTE: "1" } : {}) },
      detached: process.platform !== "win32",
    });
    // 登记进程级终止信号守护：测试进程被 Ctrl+C/超时强停时 finally 不会执行，
    // detached 浏览器会变孤儿泄漏（2026-11-04 菜单栏堆积放大镜图标事故）。
    trackChildShutdown(child);
    const capture = (chunk) => {
      output = (output + chunk).slice(-6000);
    };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    child.once("error", (error) => settle({ browser, failure: String(error) }));
    child.once("exit", (code) => {
      if (browser === "firefox" && code === 0) return;
      settle({ browser, failure: `浏览器提前退出：${code}` });
    });
    timer = setTimeout(
      () => settle({ browser, failure: "浏览器冒烟测试超时，最近步骤 " + progress }),
      options.timeoutMs || 90000,
    );
    const result = await report;
    if (result.failure) {
      const diagnosticDir = path.join(root, "test-results", "browser-smoke", browser);
      await mkdir(diagnosticDir, { recursive: true });
      await writeFile(path.join(diagnosticDir, "browser.log"), output);
      await writeFile(path.join(diagnosticDir, "report.json"), JSON.stringify(result, null, 2));
      throw new Error(`${result.failure}\n${output}`);
    }
    if (options.afterReport) await options.afterReport(result, config);
    console.log(JSON.stringify(result));
    return result;
  } finally {
    clearTimeout(timer);
    await stopBrowser(child);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const browser of browsers) await runBrowser(browser);
}
