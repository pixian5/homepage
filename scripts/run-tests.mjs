import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const env = { ...process.env };
const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") || "PATH";
const prefixes = [];
const venv = path.join(root, ".venv", process.platform === "win32" ? "Scripts" : "bin");
const python = path.join(venv, process.platform === "win32" ? "python.exe" : "python");
if (existsSync(python)) {
  // 优先使用项目虚拟环境，不安装或污染系统 Python。
  env.HOMEPAGE_PYTHON = python;
  prefixes.push(venv);
}
if (process.platform === "win32") {
  // 系统 bash.exe 可能是 WSL 启动器；测试需要的是随 Git 安装的实际 Bash。
  const result = spawnSync("where.exe", ["git"], { encoding: "utf8", windowsHide: true });
  const gitPaths = (result.stdout || "").trim().split(/\r?\n/);
  for (const git of gitPaths) {
    const bin = path.resolve(path.dirname(git), "../bin");
    if (existsSync(path.join(bin, "bash.exe"))) {
      prefixes.push(bin);
      break;
    }
  }
}
env[pathKey] = [...prefixes, env[pathKey]].filter(Boolean).join(path.delimiter);
const result = spawnSync(process.execPath, ["--test", ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: "inherit",
  windowsHide: true,
});
if (result.error) console.error("[tests] 测试进程启动失败", result.error.message);
process.exit(result.status ?? 1);
