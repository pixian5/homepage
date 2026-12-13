// 实际相邻版本的全部模块经产品服务工作线程缓存，数据使用隔离测试存储。
try {
  await import(new URL("js/app.js", location.href));
  const deadline = Date.now() + 15000;
  while (document.documentElement.dataset.homepageReady !== "true" && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20));
  if (document.documentElement.dataset.homepageReady !== "true") throw new Error("实际发布模块未完成初始化");
  document.documentElement.dataset.release = document.documentElement.dataset.probeRelease;
} catch (error) {
  document.documentElement.dataset.failure = error.message;
}
