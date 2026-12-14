import { defaultData } from "../src/js/storage.js";
import { runBrowser } from "./run-browser-smoke.mjs";

const browsers = process.argv.slice(2);
for (const browser of browsers.length ? browsers : ["chrome", "firefox"]) {
  await runBrowser(browser, {
    fixture: defaultData(),
    bookmarks: true,
    runner: "tests/bookmark-transfer-e2e/runner.js",
    timeoutMs: 300000,
  });
}
