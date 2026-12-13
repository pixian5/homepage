// 仅供隔离网页回归，通过真实服务工作线程读取同一版本的模块。
try {
  const { release } = await import(new URL("js/app.js", location.href));
  document.documentElement.dataset.release = String(release);
} catch (error) {
  document.documentElement.dataset.failure = error.message;
}
