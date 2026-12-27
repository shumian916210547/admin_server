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
