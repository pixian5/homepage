import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stopBrowser, trackChildShutdown } from "../tests/helpers/browser-process.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const candidates = [process.env.WEB_E2E_BINARY, process.env.CHROME_E2E_BINARY];
if (process.platform === "win32") {
  candidates.push(path.join(process.env.PROGRAMFILES || "C:/Program Files", "Google/Chrome/Application/chrome.exe"));
} else {
  candidates.push(
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  );
}
let binary;
for (const candidate of candidates.filter(Boolean)) {
  if (
    await access(candidate).then(
      () => true,
      () => false,
    )
  ) {
    binary = candidate;
    break;
  }
}
assert.ok(binary, "请用 WEB_E2E_BINARY 指定已安装的 Chrome/Chromium（浏览器），测试不会自动下载");
// 小内存服务器可显式选择整页规模；默认仍验收千条及万条，报告保留实际范围。
const appCounts = process.env.WEB_E2E_APP_COUNTS || "1000,10000";
assert.ok(["1000", "10000", "1000,10000"].includes(appCounts), "WEB_E2E_APP_COUNTS 仅支持 1000、10000 或 1000,10000");
const profile = await mkdtemp(path.join(os.tmpdir(), "homepage-web-storage-e2e-"));
const nonce = randomUUID();
const startedAt = Date.now();
let lastProgress = { label: "等待页面启动", elapsedMs: 0 };
const requestErrors = [];
// 所有诊断和配置入口共用小体积上限，避免异常页面无限写入请求体。
async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16000) throw new Error("请求体超过 16000 字节");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
let resolveReport;
const report = new Promise((resolve) => {
  resolveReport = resolve;
});
let pwaVersion = 1;
let pwaMissing = false;
let pwaOffline = false;
const pwaPrefix = `/${nonce}/pwa/`;
const releaseSources = new Map();
async function releaseSource(file) {
  const key = pwaVersion + ":" + file;
  if (!releaseSources.has(key))
    releaseSources.set(
      key,
      pwaVersion === 1
        ? execFileSync("git", ["show", "ed9f7bc:src/" + file], { cwd: root, maxBuffer: 4 * 1024 * 1024 })
        : await readFile(path.join(root, "src", file)),
    );
  return releaseSources.get(key);
}
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === `/${nonce}/progress` && req.method === "POST") {
      const progress = await readJsonBody(req);
      if (typeof progress.label !== "string" || !progress.label.trim() || progress.label.length > 400)
        throw new Error("进度阶段标签无效");
      lastProgress = { label: progress.label, elapsedMs: Date.now() - startedAt };
      console.log(`[web-storage] ${lastProgress.elapsedMs}ms ${lastProgress.label}`);
      res.end("ok");
      return;
    }
    if (url.pathname === `/${nonce}/pwa-config` && req.method === "POST") {
      const config = await readJsonBody(req);
      pwaVersion = config.version ?? pwaVersion;
      pwaMissing = config.missing ?? pwaMissing;
      pwaOffline = config.offline ?? pwaOffline;
      res.end("ok");
      return;
    }
    if (url.pathname.startsWith(pwaPrefix)) {
      res.setHeader("Cache-Control", "no-store");
      const file = url.pathname.slice(pwaPrefix.length);
      if (pwaOffline || (pwaMissing && file === "js/data-utils.js")) {
        res.writeHead(503).end("simulated unavailable");
        return;
      }
      if (file === "sw.js") {
        res.setHeader("Content-Type", "text/javascript");
        res.end(await releaseSource(file));
      } else if (file === "newtab.html") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        const html = (await releaseSource(file)).toString("utf8");
        res.end(
          html
            .replace("<html lang=", `<html data-probe-release="${pwaVersion}" lang=`)
            .replace('src="js/app.js"', 'src="/tests/web-storage-e2e/pwa-probe.js"'),
        );
      } else {
        res.setHeader(
          "Content-Type",
          file.endsWith(".js")
            ? "text/javascript"
            : file.endsWith(".css")
              ? "text/css"
              : file.endsWith(".webmanifest")
                ? "application/manifest+json"
                : "application/octet-stream",
        );
        res.end(await releaseSource(file));
      }
      return;
    }
    if (url.pathname === `/${nonce}/report` && req.method === "POST") {
      resolveReport(await readJsonBody(req));
      res.end("ok");
      return;
    }
    if (url.pathname === `/${nonce}/test`) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(
        `<!doctype html><meta charset="utf-8"><title>Homepage storage test</title><script src="/tests/web-storage-e2e/bootstrap.js"></script><script type="module" src="/tests/web-storage-e2e/runner.js"></script>`,
      );
      return;
    }
    if (url.pathname === `/${nonce}/app`) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      const html = await readFile(path.join(root, "src/newtab.html"), "utf8");
      res.end(
        html
          .replace('href="styles.css"', 'href="/src/styles.css"')
          .replace('href="manifest.webmanifest"', 'href="/src/manifest.webmanifest"')
          .replace('src="js/error-bootstrap.js"', 'src="/src/js/error-bootstrap.js"')
          .replace(
            '<script type="module" src="js/app.js"></script>',
            '<script src="/tests/web-storage-e2e/bootstrap.js"></script><script type="module" src="/tests/web-storage-e2e/app-probe.js"></script>',
          ),
      );
      return;
    }
    if (
      req.method !== "GET" ||
      !/^\/(src\/(js\/[^/]+\.js|styles\.css|manifest\.webmanifest|logo\.png)|tests\/web-storage-e2e\/(bootstrap|runner|pwa-probe|app-probe)\.js)$/.test(
        url.pathname,
      )
    ) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader(
      "Content-Type",
      url.pathname.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8",
    );
    res.end(await readFile(path.join(root, url.pathname.slice(1))));
  } catch (error) {
    // 故障注入的预期 503 在上方直接返回；这里只记录真实请求处理异常。
    const failure = {
      url: req.url,
      elapsedMs: Date.now() - startedAt,
      error: String(error.stack || error).slice(0, 2000),
    };
    requestErrors.push(failure);
    if (requestErrors.length > 5) requestErrors.shift();
    console.error("[web-storage] 请求处理失败", JSON.stringify(failure));
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
let child;
let timeout;
let output = "";
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/${nonce}/test?appCounts=${appCounts}`;
  child = spawn(
    binary,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-extensions",
      // 托管 Linux 测试只打开回环地址上的回归页面，沿用冒烟测试的启动参数。
      ...(process.platform === "linux" && process.env.WEB_E2E_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
      `--user-data-dir=${profile}`,
      url,
    ],
    { windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] },
  );
  trackChildShutdown(child);
  const capture = (chunk) => {
    // 保留启动日志的开头，浏览器崩溃时首条错误通常比末尾堆栈更有用。
    output = (output + chunk.toString()).slice(0, 6000);
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  child.once("error", (error) => resolveReport({ ok: false, error: error.message }));
  child.once("close", (code, signal) => {
    resolveReport({ ok: false, error: `浏览器在返回报告前退出（${signal ?? code}）\n${output}` });
  });
  timeout = setTimeout(
    () =>
      resolveReport({
        ok: false,
        error: `浏览器验证超时；最后阶段：${lastProgress.label}（${lastProgress.elapsedMs}ms）\n${output}`,
        lastProgress,
        elapsedMs: Date.now() - startedAt,
        requestErrors,
      }),
    150000,
  );
  const result = await report;
  assert.equal(result.ok, true, JSON.stringify({ ...result, lastProgress, requestErrors }));
  console.log(JSON.stringify({ browser: binary, ...result }, null, 2));
} finally {
  clearTimeout(timeout);
  await stopBrowser(child);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
