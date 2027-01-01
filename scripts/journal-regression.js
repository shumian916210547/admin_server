"use strict";

const assert = require("node:assert/strict");
const { changeJournal } = require("../services/desk-journal");
const { changeLoad } = require("../services/desk-load");

const content = { tasks: [{ id: "a", spent: 70 }, { id: "b" }, { id: "c", spent: 0 }] };
const day = "2027-01-01", date = "2026-12-31";
/** @param {string} value 日期。@returns {boolean} 仅允许测试日，无副作用。 */
const valid = value => [day, date].includes(value);
/** @param {object} extra 覆盖命令。@returns {void} 模拟本人可见任务，错误抛出，成功替换内存数据。 */
function apply(extra) {
  changeJournal(content, content.tasks, { action: "journal", revision: 1, id: "a", day, ...extra }, valid);
}
/** @param {object} input 不合法的已授权命令。@returns {void} 验证拒绝且不部分修改。 */
function rejected(input) {
  const before = structuredClone(content);
  assert.throws(() => apply(input));
  assert.deepEqual(content, before);
}

const log = { operation: "set", minutes: 35 };
for (const minutes of [0, -1, "1", 1.3, 1441, null]) rejected({ ...log, minutes });
rejected({ ...log, day: "2027-02-29" });
rejected({ ...log, extra: true });
rejected({ ...log, operation: "assign", minutes: 71 });
apply({ ...log, operation: "assign" });
assert.deepEqual(content.tasks[0], { id: "a", spent: 70, unallocated: 35, journal: { [day]: 35 } });
rejected({ ...log, operation: "assign" });
apply({ ...log, minutes: 45 });
assert.equal(content.tasks[0].spent, 80);
assert.throws(() => changeLoad(content, content.tasks, { action: "effort", id: "a", estimate: 90, spent: 1 }, valid));
assert.equal(content.tasks[0].estimate, undefined);
changeLoad(content, content.tasks, { action: "effort", id: "a", estimate: 90, spent: 80 }, valid);
assert.equal(content.tasks[0].estimate, 90);
rejected({ ...log, id: "b", minutes: 1396 });
const move = { operation: "move", target: "b", date };
rejected({ ...move, target: "a", date: day });
rejected({ ...move, target: "missing" });
apply(move);
assert.deepEqual(content.tasks[0], { id: "a", spent: 35, estimate: 90 });
assert.equal(content.tasks[1].spent, 45);
apply({ ...move, id: "b", day: date, date: day });
apply({ id: "b", operation: "remove" });
assert.deepEqual(content.tasks[1], { id: "b" });
apply({ ...log, id: "c" });
apply({ id: "c", operation: "remove" });
assert.deepEqual(content.tasks[2], { id: "c", spent: 0 });
content.tasks[0].spent = 99999;
rejected(log);
console.log("PASS 记工簿累计划入、改写保护、跨日移记及空值恢复");
