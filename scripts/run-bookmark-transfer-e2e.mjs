import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { defaultData } from "../src/js/storage.js";
import { runBrowser } from "./run-browser-smoke.mjs";

const browsers = process.argv.slice(2);
const baseline = process.env.BOOKMARK_TRANSFER_BASELINE;
if (baseline && !/^[a-f0-9]{40}$/.test(baseline)) throw new Error("对照版本须指定完整提交编号");
// 调换运行次序复测时保留两套原始数据，方便排查机器负载与预热影响。
const reverse = baseline && process.env.BOOKMARK_TRANSFER_REVERSE === "1";
const revisions = baseline ? [baseline, null] : [null];
if (reverse) revisions.reverse();
for (const browser of browsers.length ? browsers : ["chrome", "firefox"]) {
  for (const revision of revisions) {
    await runBrowser(browser, {
      baselineTransfer: revision ? execFileSync("git", ["show", revision + ":src/js/bookmark-transfer.js"]) : null,
      config: { baseline: revision },
      fixture: defaultData(),
      bookmarks: true,
      runner: "tests/bookmark-transfer-e2e/runner.js",
      timeoutMs: 300000,
      async afterReport(result) {
        // 保留独立报告，避免长日志在网页上被截断后无法复算中位数。
        const directory = reverse ? "test-results/bookmark-transfer-reversed" : "test-results/bookmark-transfer";
        await mkdir(directory, { recursive: true });
        await writeFile(
          directory + "/" + browser + (revision ? "-baseline" : "") + ".json",
          JSON.stringify(result, null, 2),
        );
      },
    });
  }
}
