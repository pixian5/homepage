import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { defaultData } from "../src/js/storage.js";
import { measurementPlan, summarizeMeasurements, timings } from "../tests/bookmark-transfer-e2e/measurements.js";
import { runBrowser } from "./run-browser-smoke.mjs";

const browsers = process.argv.slice(2);
const baseline = process.env.BOOKMARK_TRANSFER_BASELINE;
if (baseline && !/^[a-f0-9]{40}$/.test(baseline)) throw new Error("对照版本须指定完整提交编号");
// 默认让 Chrome（谷歌浏览器）先跑对照版、Firefox（火狐浏览器）先跑当前版，平衡组顺序影响。
// 设置 BOOKMARK_TRANSFER_REVERSE=1 或 0 可在复测时强制使用相同顺序。
const forcedReverse = process.env.BOOKMARK_TRANSFER_REVERSE;
const previous = baseline ? execFileSync("git", ["show", baseline + ":src/js/bookmark-transfer.js"]) : null;
for (const browser of browsers.length ? browsers : ["chrome", "firefox"]) {
  const reverse = Boolean(baseline) && (forcedReverse === "1" || (forcedReverse !== "0" && browser === "firefox"));
  const plan = measurementPlan(baseline, reverse);
  const directory = reverse ? "test-results/bookmark-transfer-reversed" : "test-results/bookmark-transfer";
  await mkdir(directory, { recursive: true });
  for (const scenario of plan) {
    const suffix = scenario.scenario === "standard" ? "" : "-" + scenario.scenario;
    const name = browser + suffix + (scenario.baseline ? "-baseline" : "");
    console.log("[bookmarks] 开始独立测量", name, scenario);
    await runBrowser(browser, {
      baselineTransfer: scenario.baseline ? previous : null,
      config: { ...scenario, timings },
      fixture: defaultData(),
      bookmarks: true,
      runner: "tests/bookmark-transfer-e2e/runner.js",
      timeoutMs: scenario.retainedCount ? 600000 : 300000,
      async afterReport(result) {
        // 原始记录和中位数同存，避免长日志截断或不同场景互相覆盖。
        // 故障报告即使缺少完整样本也先落盘，避免摘要校验掩盖真正的浏览器错误。
        const medians = result.failure ? [] : summarizeMeasurements(scenario, result);
        await writeFile(directory + "/" + name + ".json", JSON.stringify({ ...scenario, ...result, medians }, null, 2));
        console.log(
          "[bookmarks] 移回中位数",
          name,
          medians.filter((item) => item.direction === "to_homepage"),
        );
      },
    });
  }
}
