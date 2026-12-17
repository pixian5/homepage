// 同一种场景的每个版本都启动独立临时资料。两组 400 条测试采用相同轮数和相反顺序。
export function measurementPlan(baseline, reverse = false) {
  const revisions = baseline ? [baseline, null] : [null];
  if (reverse) revisions.reverse();
  function group(scenario, counts, rounds, retainedCount, order = revisions) {
    return order.map((revision, index) => ({
      scenario,
      counts,
      rounds,
      retainedCount,
      baseline: revision,
      position: index + 1,
    }));
  }
  return [
    ...group("standard", [100, 400, 1000], 3, 0),
    ...(baseline ? group("400-first", [400], 5, 0) : []),
    ...(baseline ? group("400-second", [400], 5, 0, [...revisions].reverse()) : []),
    ...group("retained", [1000], 7, 10000),
  ];
}

export const timings = [
  "createMs",
  "restoreTitleMs",
  "journalMs",
  "readMs",
  "removeMs",
  "receiptWaitMs",
  "saveHomeMs",
  "removalPhaseMs",
  "removalReadMs",
  "remainingCheckMs",
  "remainingReadMs",
  "remainingScanMs",
];

// 单程原始记录先核对规模、方向、轮次，再按各自场景计算中位数，避免将两种运行顺序混在一起。
export function summarizeMeasurements({ counts, rounds, retainedCount, baseline }, { measurements, retainedChecks }) {
  const medians = [];
  if (measurements.length !== counts.length * rounds * 2) throw new Error("往返测量样本总数异常");
  const recoveryChecks = retainedCount && !baseline ? 4 : 0;
  if (retainedCount && retainedChecks.length !== measurements.length + 4 + recoveryChecks)
    throw new Error("保留书签核验阶段不完整");
  for (const count of counts) {
    for (const direction of ["to_browser", "to_homepage"]) {
      const samples = measurements.filter((item) => item.count === count && item.direction === direction);
      if (samples.length !== rounds || samples.some((sample, i) => sample.round !== i + 1))
        throw new Error("往返测量轮次异常 " + count + " " + direction);
      const summary = { count, direction, rounds };
      for (const field of [
        "elapsedMs",
        ...timings,
        "journalWrites",
        "storageWrites",
        "journalBytes",
        "listenerAdds",
        "listenerRemoves",
        "receipts",
      ]) {
        const values = samples.map((sample) => sample[field]);
        if (values.some((value) => !Number.isFinite(value) || value < 0)) throw new Error("计量字段异常 " + field);
        values.sort((a, b) => a - b);
        summary[field] = values[Math.floor(rounds / 2)];
        summary[field + "Min"] = values[0];
        summary[field + "Max"] = values.at(-1);
      }
      medians.push(summary);
    }
  }
  return medians;
}
