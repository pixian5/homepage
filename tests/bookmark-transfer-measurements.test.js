import assert from "node:assert/strict";
import test from "node:test";
import { measurementPlan, summarizeMeasurements, timings } from "./bookmark-transfer-e2e/measurements.js";

const baseline = "a".repeat(40);

function makeReport(rounds = 3) {
  const measurements = [];
  for (let round = 1; round <= rounds; round++) {
    for (const direction of ["to_browser", "to_homepage"]) {
      const value = round * 10 + (direction === "to_homepage" ? 1 : 0);
      measurements.push({
        round,
        count: 100,
        direction,
        ...Object.fromEntries(
          [
            "elapsedMs",
            ...timings,
            "journalWrites",
            "storageWrites",
            "journalBytes",
            "listenerAdds",
            "listenerRemoves",
            "receipts",
          ].map((field) => [field, value]),
        ),
      });
    }
  }
  return { measurements, retainedChecks: [] };
}

test("性能测量计划为两种 400 条顺序生成配对的新旧版本", () => {
  const normal = measurementPlan(baseline);
  assert.deepEqual(
    normal.map(({ scenario, baseline: revision }) => [scenario, revision]),
    [
      ["standard", baseline],
      ["standard", null],
      ["400-first", baseline],
      ["400-first", null],
      ["400-second", null],
      ["400-second", baseline],
      ["retained", baseline],
      ["retained", null],
    ],
  );
  const reversed = measurementPlan(baseline, true);
  assert.deepEqual(
    reversed.slice(2, 6).map(({ baseline: revision }) => revision),
    [null, baseline, baseline, null],
  );
  assert.deepEqual(
    normal.filter((item) => item.scenario === "retained").map((item) => [item.baseline, item.rounds]),
    [
      [baseline, 7],
      [null, 7],
    ],
  );
  assert.deepEqual(
    reversed.filter((item) => item.scenario === "retained").map((item) => [item.baseline, item.rounds]),
    [
      [null, 7],
      [baseline, 7],
    ],
  );
});

test("性能摘要按方向复算中位数并拒绝缺失或无效样本", () => {
  const report = makeReport();
  const medians = summarizeMeasurements({ counts: [100], rounds: 3, retainedCount: 0 }, report);
  assert.equal(medians.length, 2);
  assert.equal(medians.find((item) => item.direction === "to_browser").elapsedMs, 20);
  assert.equal(medians.find((item) => item.direction === "to_homepage").elapsedMs, 21);
  assert.equal(medians.find((item) => item.direction === "to_browser").elapsedMsMin, 10);
  assert.equal(medians.find((item) => item.direction === "to_browser").elapsedMsMax, 30);

  const missingRound = makeReport();
  missingRound.measurements[2].round = 1;
  assert.throws(() => summarizeMeasurements({ counts: [100], rounds: 3, retainedCount: 0 }, missingRound), /轮次异常/);

  const invalidValue = makeReport();
  invalidValue.measurements[0].removeMs = Number.NaN;
  assert.throws(
    () => summarizeMeasurements({ counts: [100], rounds: 3, retainedCount: 0 }, invalidValue),
    /计量字段异常/,
  );
});

test("万条保留书签场景要求每个阶段都完成逐项核验", () => {
  const report = makeReport();
  assert.throws(
    () => summarizeMeasurements({ counts: [100], rounds: 3, retainedCount: 10000 }, report),
    /保留书签核验阶段不完整/,
  );
  report.retainedChecks = Array.from({ length: report.measurements.length + 4 }, (_, index) => String(index));
  assert.equal(
    summarizeMeasurements({ counts: [100], rounds: 3, retainedCount: 10000, baseline: true }, report).length,
    2,
  );
  report.retainedChecks = Array.from({ length: report.measurements.length + 8 }, (_, index) => String(index));
  assert.equal(summarizeMeasurements({ counts: [100], rounds: 3, retainedCount: 10000 }, report).length, 2);
});
