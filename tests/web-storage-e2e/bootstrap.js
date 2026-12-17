(() => {
  if (window !== parent) {
    // 只在完整程序探针页注入此守护；离线升级页面不注入，预期 503 不会误报。
    if (!location.pathname.endsWith("/app")) return;
    let reported = false;
    const report = (error) => {
      if (reported) return;
      reported = true;
      parent.postMessage({ kind: "app-probe", error: String(error?.stack || error).slice(0, 8000) }, location.origin);
    };
    window.addEventListener(
      "error",
      (event) => {
        if (event.target === window) report(event.error || event.message || "完整程序探针出现未捕获错误");
        else if (
          event.target instanceof HTMLScriptElement &&
          new URL(event.target.src, location.href).pathname === "/tests/web-storage-e2e/app-probe.js"
        )
          report("完整程序探针模块加载失败：" + event.target.src);
      },
      true,
    );
    window.addEventListener("unhandledrejection", (event) => {
      report(event.reason || "完整程序探针出现未处理的 Promise 拒绝");
    });
    return;
  }
  // 主协调页只报告自身异常，子页面业务故障仍由各自探针回传。
  const base = location.pathname.replace(/test$/, "");
  const originalFetch = globalThis.fetch.bind(globalThis);
  let failureReported = false;
  const send = (endpoint, value) =>
    originalFetch(base + endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    }).catch(() => {});
  window.homepageE2EProgress = (label) => send("progress", { label: String(label).slice(0, 400) });
  const reportFailure = (error) => {
    if (failureReported) return;
    failureReported = true;
    void send("report", { ok: false, error: String(error?.stack || error).slice(0, 8000) });
  };
  window.addEventListener(
    "error",
    (event) => {
      // 图片等资源错误不会导致模块协调器失效；仅捕获主窗口异常和入口模块加载错误。
      if (event.target === window) {
        reportFailure(event.error || event.message || "协调页面出现未捕获错误");
      } else if (
        event.target instanceof HTMLScriptElement &&
        new URL(event.target.src, location.href).pathname === "/tests/web-storage-e2e/runner.js"
      ) {
        reportFailure("协调页面入口模块加载失败：" + event.target.src);
      }
    },
    true,
  );
  window.addEventListener("unhandledrejection", (event) => {
    reportFailure(event.reason || "协调页面出现未处理的 Promise 拒绝");
  });
  window.addEventListener("message", (event) => {
    if (
      event.origin !== location.origin ||
      event.data?.kind !== "web-storage-progress" ||
      typeof event.data.label !== "string" ||
      ![...document.querySelectorAll("iframe")].some((frame) => frame.contentWindow === event.source)
    )
      return;
    void window.homepageE2EProgress(event.data.label);
  });
  void window.homepageE2EProgress("协调页面守护已启动");
})();
