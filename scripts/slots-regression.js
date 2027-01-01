"use strict";
const assert = require("node:assert/strict");
const { changeSlots } = require("../services/desk-slots");

const day = "2027-01-01";
const content = { tasks: [{ id: "a", due: "", spent: 9 }, { id: "b" }, { id: "c", done: true }] };
/** @param {string} id 合成事项。@param {number} from 起始分钟。@param {number} to 结束分钟。@returns {object} 日时段。 */
const row = (id, from, to) => ({ id, slot: { day, from, to } });
/** @param {object[]} rows 已授权命令行。@returns {void} 模拟工作台内存操作，出错抛异常。 */
const apply = rows => changeSlots(content, content.tasks, { revision: 1, action: "slots", rows }, value => value === day);
apply([row("a", 0, 60), row("b", 60, 90)]);
const before = structuredClone(content);
for (const rows of [[row("a", 45, 61)], [row("a", -1, 60)], [row("b", 90, 1441)], [row("c", 95, 100)],
  [row("a", 0, 20), row("a", 20, 40)], [row("a", 0, 20), row("hidden", 20, 40)], [row("a", 0, 1.5)]]) {
  assert.throws(() => apply(rows));
  assert.deepEqual(content, before);
}
apply([row("a", 60, 90), row("b", 0, 60)]);
assert.equal(content.tasks[0].slot.from, 60);
apply([{ id: "a", slot: null }]);
assert.deepEqual(content.tasks[0], { id: "a", due: "", spent: 9 });
console.log("PASS 时段边界、整批互换、冲突不部分写、清除时段保留截止与工时");
