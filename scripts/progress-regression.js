"use strict";

const assert = require("node:assert/strict");
const { progress, markCompletion } = require("../services/desk-progress");
const task = { id: "a", title: "回访", priority: "normal", page: null, due: "", spent: 30, done: false };
const content = { tasks: [task] };
const day = "2027-01-01", later = "2027-01-04";

/** @param {object} cmd 已授权操作。@returns {void} 内存修改或抛错，不使用数据库。 */
function run(cmd) {
  progress(content, content.tasks, { id: "a", revision: 1, ...cmd }, value => [day, later].includes(value));
}
const first = { title: "登记", done: false }, last = { title: "确认", done: true };
for (const steps of [[first, first], [{ ...first, title: " " }], [null], [{ ...first, done: 1 }], Array(13).fill(first)]) {
  assert.throws(() => run({ action: "steps", steps }));
}
run({ action: "steps", steps: [first, last] });
assert.throws(() => run({ action: "promoteStep", index: 1 }));
assert.throws(() => markCompletion([{ ...task, done: true }], new Set()));
run({ action: "promoteStep", index: 0 });
assert.deepEqual(task.steps, [last]);
const child = content.tasks[1];
assert.equal(child.title, "登记");
assert.equal(child.spent, undefined);
assert.equal(child.id === task.id, false);
const follow = { action: "follow", day, reason: "未齐", next: "联系仓管", kind: "waiting" };
assert.throws(() => run({ ...follow, id: "other" }));
assert.throws(() => run({ ...follow, day: "" }));
assert.throws(() => run({ ...follow, next: "" }));
run(follow);
assert.throws(() => run({ action: "deferFollow", day }));
run({ action: "deferFollow", day: later });
assert.equal(task.follow.deferrals, 1);
assert.throws(() => markCompletion([{ ...task, done: true }], new Set()));
run({ action: "resolveFollow" });
task.done = true;
const legacy = { id: "old", done: true };
markCompletion([legacy, task], new Set(["old"]));
assert.equal(legacy.completedAt, undefined);
assert(Number.isFinite(Date.parse(task.completedAt)));
content.tasks[0] = { ...task, done: false };
markCompletion(content.tasks, new Set(["a"]));
assert.equal(content.tasks[0].completedAt, undefined);
console.log("PASS 步骤拆分、跟进延期与关闭、完成限制、旧记录及重开");
