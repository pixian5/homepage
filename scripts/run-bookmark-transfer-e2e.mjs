import { mkdir, writeFile } from "node:fs/promises";
import { defaultData } from "../src/js/storage.js";
import { runBrowser } from "./run-browser-smoke.mjs";

const browsers = process.argv.slice(2);
for (const browser of browsers.length ? browsers : ["chrome", "firefox"]) {
  await runBrowser(browser, {
    fixture: defaultData(),
    bookmarks: true,
    runner: "tests/bookmark-transfer-e2e/runner.js",
    timeoutMs: 300000,
    async afterReport(result) {
      // 保留独立报告，避免长日志在网页上被截断后无法复算中位数。
      const directory = "test-results/bookmark-transfer";
      await mkdir(directory, { recursive: true });
      await writeFile(directory + "/" + browser + ".json", JSON.stringify(result, null, 2));
    },
  });
}
