import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";

const bootstrap = readFileSync(new URL("./web-storage-e2e/bootstrap.js", import.meta.url), "utf8");

function createProbe({ child = false, pathname = child ? "/session/app" : "/session/test" } = {}) {
  const listeners = new Map();
  const requests = [];
  const messages = [];
  const childWindow = {};
  const window = {
    addEventListener(type, listener) {
      const group = listeners.get(type) || [];
      group.push(listener);
      listeners.set(type, group);
    },
  };
  class Script {
    constructor(src) {
      this.src = src;
    }
  }
  const context = vm.createContext({
    window,
    parent: child ? { postMessage: (message, origin) => messages.push({ message, origin }) } : window,
    location: {
      origin: "http://127.0.0.1:1234",
      href: "http://127.0.0.1:1234" + pathname,
      pathname,
    },
    document: { querySelectorAll: () => [{ contentWindow: childWindow }] },
    HTMLScriptElement: Script,
    URL,
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return { ok: true };
    },
  });
  new vm.Script(bootstrap).runInContext(context);
  return {
    window,
    requests,
    messages,
    childWindow,
    script: (src) => new Script(src),
    dispatch: (type, event) => {
      for (const listener of listeners.get(type) || []) listener(event);
    },
  };
}

describe("网页存储端到端诊断守护", () => {
  it("转发同源且属于当前子页的阶段，拒绝异源和未知窗口", () => {
    const probe = createProbe();
    const event = {
      origin: "http://127.0.0.1:1234",
      source: probe.childWindow,
      data: { kind: "web-storage-progress", label: "万条书签恢复完成" },
    };
    probe.dispatch("message", event);
    probe.dispatch("message", { ...event, origin: "https://untrusted.invalid" });
    probe.dispatch("message", { ...event, source: {} });
    assert.deepEqual(
      probe.requests.map((request) => request.body.label),
      ["协调页面守护已启动", "万条书签恢复完成"],
    );
    assert.equal(probe.requests[1].url, "/session/progress");
  });

  it("主窗口异常和未处理拒绝均能回报失败，重复事件只报一次", () => {
    for (const kind of ["error", "unhandledrejection"]) {
      const probe = createProbe();
      const event =
        kind === "error"
          ? { target: probe.window, error: new Error("主页面运行失败") }
          : { reason: new Error("异步流程失败") };
      probe.dispatch(kind, event);
      probe.dispatch(kind, event);
      const reports = probe.requests.filter((request) => request.url === "/session/report");
      assert.equal(reports.length, 1);
      assert.equal(reports[0].body.ok, false);
      assert.match(reports[0].body.error, kind === "error" ? /主页面运行失败/ : /异步流程失败/);
    }
  });

  it("模块入口加载失败立即上报，图片和其它资源失败不误报", () => {
    const probe = createProbe();
    probe.dispatch("error", { target: { src: "/image.png" } });
    probe.dispatch("error", { target: probe.script("/unrelated.js") });
    assert.equal(probe.requests.length, 1);
    probe.dispatch("error", { target: probe.script("/tests/web-storage-e2e/runner.js") });
    assert.match(probe.requests[1].body.error, /入口模块加载失败/);
  });

  it("完整程序子页模块加载错误回给父页，不干扰离线升级的预期故障", () => {
    const probe = createProbe({ child: true });
    probe.dispatch("error", { target: probe.script("/tests/web-storage-e2e/app-probe.js") });
    assert.equal(probe.messages.length, 1);
    assert.equal(probe.messages[0].message.kind, "app-probe");
    assert.match(probe.messages[0].message.error, /模块加载失败/);
    assert.equal(probe.messages[0].origin, "http://127.0.0.1:1234");
    assert.equal(probe.requests.length, 0);
    const pwa = createProbe({ child: true, pathname: "/session/pwa/newtab.html" });
    pwa.dispatch("error", { target: pwa.window, error: new Error("预期资源 503") });
    assert.equal(pwa.messages.length, 0);
  });
});
