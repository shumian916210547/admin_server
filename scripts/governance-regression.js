"use strict";
const assert = require("node:assert/strict");
const { buildReport } = require("../services/governance.service");

const snapshot = {
  modules: [], routes: [{ id: "p", name: "库存", pageComponent: "/Wrapper", menu: true, targetClass: "Book" }],
  roles: [{ id: "r", name: "审计", module: ["p"] }],
  orgs: [{ id: "o", name: "门店" }, { id: "old", isActive: false }],
  schemas: [{ name: "Book", fields: { quantity: { type: "Number" } } }],
  definitions: new Map([["Book", { company: { type: "Pointer", targetClass: "Company" }, quantity: { type: "String" } }]]),
  members: [{ id: "a", role: "r" }, { id: "b", organizationIds: ["o", "o"], role: "r", organizationScopes: ["o", "o"] },
    { id: "c", organization: "o", organizationIds: ["old"] }, { id: "d", isDelete: true }],
  admins: new Set(["a"]),
  grants: [{ role: "r", routes: ["p"], permissions: ["permission:query"] },
    { role: "r", routes: ["p"], permissions: ["permission:query"], routePermissions: { p: ["permission:remove"] }, positionManaged: true }],
};
const result = buildReport(snapshot);
assert.deepEqual(result.organizations, [{ name: "门店", members: 1, scopes: 1 }]);
assert.equal(result.coverage.missingOrg, 1);
assert.equal(result.coverage.missingScope, 1);
assert.equal(result.matrix[0].query, false);
assert.deepEqual(result.matrix[0].write, ["remove"]);
assert.equal(result.matrix[0].members, 1);
for (const kind of ["drift", "menu", "noQuery", "writeOnly", "unassigned", "memberRole", "display", "filter", "edit"]) {
  assert(result.issues.some((item) => item.kind === kind), kind);
}
const restored = buildReport({ ...snapshot, grants: snapshot.grants.slice(0, 1), modules: [{ menu: true, routes: ["p"] }] });
assert.equal(restored.coverage.assigned, 1);
assert(!restored.issues.some((item) => ["menu", "noQuery", "writeOnly", "unassigned"].includes(item.kind)));
assert.throws(() => buildReport({ ...snapshot, grants: [{ role: "r", routes: Array(10001).fill("p") }] }),
  { code: "GOVERNANCE_LINKS" });
console.log("PASS 企业配置检查、成员去重、按页优先级与容量边界");
const today = buildReport({ ...snapshot, members: [...snapshot.members,
  { id: "e", role: "r", frozenUntil: new Date(Date.now() + 60000) }, { id: "f", role: "r", frozenUntil: new Date(1) }] });
assert.equal(today.continuity.frozen, 1);
assert.equal(today.continuity.roles[0].members, 2);
assert.equal(today.matrix[0].members, 2);
assert.equal(today.continuity.pages[0].menu, false);
const moved = buildReport({ ...snapshot, schemas: [{ name: "Book", fields: { item: { type: "Pointer", targetClass: "Goods" } } }],
  definitions: new Map([["Book", { company: { type: "Pointer", targetClass: "Company" }, item: { type: "Pointer", targetClass: "Customer" } }]]) });
assert(moved.issues.some((item) => item.kind === "drift"));
const many = Array.from({ length: 500 }, (_, i) => String(i));
let reads = 0;
const report = buildReport({ ...snapshot, modules: [{ menu: true, routes: many }],
  grants: many.map((n) => ({ role: "role" + n, routes: [n], permissions: ["permission:query"] })),
  routes: many.map((n) => ({ ...snapshot.routes[0], get id() { reads++; return n; } })),
  roles: many.map((n) => ({ id: "role" + n, name: "同名", module: [n,n] })),
});
assert.equal(report.matrix.length, 500);
assert.equal(report.matrix[499].pageNo,499);
assert.equal(report.matrix[499].roleNo,499);
assert(reads < 10000);
console.log("PASS 冻结排除、过期冻结恢复、指针目标漂移、500 岗 × 500 页稀疏配置的页面标识访问次数", reads);
