"use strict";

const assert = require("node:assert/strict");
const { projection, calculate } = require("../services/report-rules");

/** @param {string} mode 试算。@param {Array[]} rows 测试投影。@param {object} [extra] 附加列及阈值。@returns {object} 已校验的总计，不连接数据库。 */
function summary(mode, rows, extra = {}) {
  const rule = { mode, key: "number", group: null, ...extra };
  projection(rule);
  return calculate(rule, { rows }).total;
}
const pair = { second: "basis" };
const rows = [[0], [1], [2], [3], [null]];
assert.deepEqual(summary("distribution", rows).outputs, [0, 0, 1, 3, 3, 3]);
assert.deepEqual(summary("concentration", [[80], [19], [1], [-1]]).outputs, [100, 80, 1, 100 / 3]);
assert.deepEqual(summary("concentration", [[0]]).outputs, [0, null, null, null]);
assert.deepEqual(summary("flows", [[0.1], [0.2], [-0.3], [0]]).outputs, [0.3, 0.3, 0, 0.6, 1]);
assert.deepEqual(summary("specification", rows, { low: 1, high: 2 }).outputs, [1, 2, 1, 50]);
assert.deepEqual(summary("sellThrough", [[0, 5], [10, 0], [2, 3], [-2, 3], [0, null]], pair),
  { count: 5, samples: 3, invalid: 1, missing: 1, outputs: [12, 8, 60, 1] });
assert.deepEqual(summary("cartons", [[14, 6], [5, 3], [1, 0], [0.2, 1]], pair).outputs, [3, 4, 5, 5]);
assert.deepEqual(summary("inspection", [[8, 1], [2, 0], [0, 0], [3, 4], [1.5, 0]], pair),
  { count: 5, samples: 2, missing: 0, invalid: 3, outputs: [10, 1, 9, 1, 100000] });
assert.deepEqual(summary("clearance", [[5, 3], [5, 7], [10, 10]], pair).outputs, [1, 2, 2, 18, 90]);
assert.deepEqual(summary("roundTrip", [[0.2, 0.3], [2, 0], [2, 3], [0, 0]], { ...pair, tolerance: 0.1 }).outputs,
  [2, 2, 1, 2, 50]);
for (const [mode, extra] of [["cartons", {}], ["flows", pair], ["specification", { low: 2, high: 1 }],
  ["inspection", { second: "number" }], ["roundTrip", { ...pair, tolerance: -1 }]]) {
  assert.throws(() => summary(mode, [], extra), { status: 400 });
}
assert.throws(() => summary("cartons", [[Number.MAX_SAFE_INTEGER, 1], [1, 1]], pair), { status: 422 });
const grouped = calculate({ mode: "flows", group: "status", key: "x" }, { rows: [[0, false], [null, true], [3, null]] });
assert.equal(grouped.groups[1].outputs, null);
assert.deepEqual(grouped.total.outputs, [3, 0, 3, 3, 1]);
console.log("PASS 运营报表九类业务口径、边界、整件精度、无样本及分组");
