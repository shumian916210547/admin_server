"use strict";

const { HttpError } = require("../lib/http-error");

/** @param {object|string} value 已查询的 Parse 指针。 @returns {string|undefined} 仅在服务内做关联，不返回给客户端。 */
function id(value) { return typeof value === "string" ? value : value?.id || value?.objectId; }
/** @param {unknown} values 可能为空的指针数组。 @returns {string[]} 本地关联键，不修改原值。 */
function ids(values) { return Array.isArray(values) ? values.map(id).filter(Boolean) : []; }
/** @param {string} text 配置名称。 @returns {string} 限长的纯文本回显，不接受复杂对象。 */
function label(text) { return typeof text === "string" ? text.slice(0, 80) : "未命名"; }

/**
 * 根据企业配置快照检查动态页面开通情况，标识缺失关联、字段漂移与授权矛盾。
 * @param {object} data 服务端已隔离的配置集合。成员信息只聚合计数，不读取业务行或改变授权。
 * @returns {object} 检查状态、问题列表和非管理岗位的页面权限汇总，不作为实时鉴权依据。超出容量时拒绝不完整结论。
 */
function buildReport({ modules, routes, schemas, roles, grants, orgs, members, definitions, admins }) {
  const issues = [];
  const matrix = [];
  const endpoints = routes.filter((page) => page.pageComponent === "/Wrapper");
  const positions = roles.filter((role) => role.systemKey !== "system.administrator");
  const menuIds = new Set(modules.filter((group) => group.menu === true).flatMap((group) => ids(group.routes)));
  const index = new Map(schemas.map((schema) => [schema.name, schema]));
  const orgIds = new Set(orgs.filter((org) => org.isActive !== false).map((org) => org.id));
  const organizationMatrix = new Map(orgs.filter((org) => orgIds.has(org.id))
    .map((org) => [org.id, { name: label(org.name), members: 0, scopes: 0 }]));
  const roleIds = new Set(roles.map((role) => role.id));
  const adminsByRole = new Set(roles.filter((role) => role.systemKey === "system.administrator").map((role) => role.id));
  const checkedAt = new Date();
  const ordinary = members.filter((member) => member.isDelete !== true && !admins.has(member.id) && !adminsByRole.has(id(member.role)));
  const people = ordinary.filter((member) => !(new Date(member.frozenUntil).getTime() > checkedAt.getTime()));
  const counts = new Map();
  const pagesByClass = new Map();
  const pageById = new Map(endpoints.map((page) => [page.id, page]));
  const grantMap = new Map();
  const grantedPages = new Map();
  // 编号只在本次快照内有效。同名岗位和页面独立计算，不把后台标识、成员名单或任意链接发给浏览器。
  const pageNumbers = new Map(endpoints.map((page, index) => [page.id, index]));
  const continuity = {
    frozen: ordinary.length - people.length,
    roles: [],
    pages: endpoints.map((page) => ({ name: label(page.name), menu: menuIds.has(page.id) && page.menu === true })),
  };

  /**
   * @param {string} kind 问题类型。 @param {string} area 受控管理入口。
   * @param {string} name 配置显示名。 @param {string} reason 明确的修复建议。 @param {string} [level] 默认待核对。
   * @returns {void} 追加一条检查结果，超过 1000 条拒绝截断输出。
   */
  function add(kind, area, name, reason, level = "review") {
    if (issues.length >= 1000) throw new HttpError(422, "GOVERNANCE_SIZE", "问题超过 1000 条，请分项检查配置");
    issues.push({ kind, area, name: label(name), reason, level });
  }
  if (!orgIds.size) add("organization", "organization", "企业组织", "建立启用的根组织，才能分配业务数据范围", "block");
  for (const org of orgs) {
    if (org.isActive !== false && id(org.parent) && !orgIds.has(id(org.parent))) {
      add("parent", "organization", org.name, "上级组织不可用，请核对组织树和启用状态");
    }
  }
  let missingRole = 0;
  let missingOrg = 0;
  let missingScope = 0;
  for (const member of people) {
    const role = id(member.role);
    counts.set(role, (counts.get(role) || 0) + 1);
    if (!roleIds.has(role)) missingRole++;
    const configured = ids(member.organizationIds);
    const assignedOrgs = new Set((configured.length ? configured : [id(member.organization)]).filter((key) => orgIds.has(key)));
    if (!assignedOrgs.size) missingOrg++;
    for (const key of assignedOrgs) organizationMatrix.get(key).members++;
    for (const key of new Set(ids(member.organizationScopes))) {
      if (orgIds.has(key)) organizationMatrix.get(key).scopes++;
    }
    if (!ids(member.organizationScopes).some((key) => orgIds.has(key))) missingScope++;
  }
  if (missingRole) add("memberRole", "member", "成员岗位", `${missingRole} 人没有有效岗位，请核对授权`, "block");
  if (missingOrg) add("memberOrg", "member", "成员组织", `${missingOrg} 人没有启用的关联组织，请核对成员归属`);
  if (missingScope) add("memberScope", "member", "组织数据范围", `${missingScope} 人未显式配置有效的数据范围，请检查默认归属是否符合需要`);
  for (const page of endpoints) {
    const key = page.targetClass;
    pagesByClass.set(key, (pagesByClass.get(key) || 0) + 1);
    if (!menuIds.has(page.id) || page.menu !== true) add("menu", "module", page.name, "未关联启用的模块或菜单已隐藏，请核对导航", "block");
    if (!index.has(key)) add("target", "module", page.name, "找不到企业业务表配置，请核对路由的目标表", "block");
  }
  for (const schema of schemas) {
    const name = schema.nickName || schema.name;
    const physical = definitions.get(schema.name);
    const fields = Object.entries(schema.fields || {}).filter(([key]) =>
      !["company", "organization", "objectId", "createdAt", "updatedAt", "ACL"].includes(key));
    if (!physical || physical.company?.type !== "Pointer" || physical.company.targetClass !== "Company") {
      add("storage", "table", name, "真实表或企业归属字段缺失，请备份并核对结构", "block");
    } else {
      const mismatched = fields.filter(([key, field]) => field?.type !== physical[key]?.type || !physical[key] ||
        (["Pointer", "Relation"].includes(field?.type) && field.targetClass !== physical[key].targetClass));
      if (mismatched.length) add("drift", "table", name, `${mismatched.length} 个配置字段缺失、类型或关联目标不一致，先核对结构`, "block");
      if (physical.organization?.targetClass === "Organization" && schema.fields?.organization?.targetClass !== "Organization") {
        add("orgField", "table", name, "真实表开启组织隔离但缺少所属组织控件配置", "block");
      }
    }
    if (!fields.some(([, field]) => field?.isTable)) add("display", "table", name, "没有可见业务列，请开启表格展示", "block");
    if (!fields.some(([, field]) => field?.editComponent)) add("edit", "table", name, "没有可用编辑组件，请核对录入方式");
    if (!fields.some(([, field]) => field?.isFilter && field.editComponent)) add("filter", "table", name, "没有可用业务筛选，请检查筛选开关和组件");
    if (!pagesByClass.has(schema.name)) add("unlinked", "module", name, "没有动态业务页，请核对是否需要配置路由");
    else if (pagesByClass.get(schema.name) > 1) add("multiple", "module", name, "多个路由共享目标表，逐页核对授权差异");
  }

  // 只索引实际关联，避免对所有岗位和菜单执行笛卡尔积查询。优先级与按页权限检查一致。
  let links = 0;
  for (const record of grants) {
    const role = id(record.role);
    if (!roleIds.has(role)) continue;
    for (const key of ids(record.routes)) {
      if (!pageById.has(key)) continue;
      if (++links > 10000) throw new HttpError(422, "GOVERNANCE_LINKS", "授权关联过多，请分项检查");
      if (!grantedPages.has(role)) grantedPages.set(role, new Set());
      grantedPages.get(role).add(key);
      const pair = role + "/" + key;
      if (!grantMap.has(pair)) grantMap.set(pair, []);
      grantMap.get(pair).push(record);
    }
  }
  const assigned = new Set();
  for (const role of positions) {
    const memberCount = counts.get(role.id) || 0;
    if (!memberCount) add("unused", "position", role.name, "尚无启用成员使用此岗位");
    const roleNo = continuity.roles.length;
    continuity.roles.push({ name: label(role.name), members: memberCount });
    const selected = new Set(ids(role.module));
    if (!selected.size) add("emptyRole", "position", role.name, "未分配任何页面，请核对岗位");
    // 只展开真实勾选或有历史授权的关联，保持旧页面顺序并去重。
    const related = new Set([...selected, ...(grantedPages.get(role.id) || [])]);
    const indexes = [...related].filter((key) => pageNumbers.has(key)).map((key) => pageNumbers.get(key));
    for (const pageNo of indexes.sort((a, b) => a - b)) {
      const page = endpoints[pageNo];
      const records = grantMap.get(role.id + "/" + page.id) || [];
      if (!records.length && !selected.has(page.id)) continue;
      if (matrix.length >= 2000) throw new HttpError(422, "GOVERNANCE_MATRIX", "岗位与页面组合过多，请分项检查");
      const managed = records.filter((record) => record.positionManaged === true);
      const actions = new Set();
      for (const grant of managed.length ? managed : records) {
        const values = grant.routePermissions?.[page.id];
        const row = Array.isArray(values) ? values : grant.permissions;
        if (Array.isArray(row)) for (const code of row) actions.add(code);
      }
      const listed = selected.has(page.id);
      const query = actions.has("permission:query");
      if (listed && query) assigned.add(page.id);
      if (listed && !query) add("noQuery", "position", role.name, `已选“${label(page.name)}”但没有查询权限`, "block");
      if (!listed && actions.size) add("orphanGrant", "position", role.name, `“${label(page.name)}”存在未关联菜单的授权，请检查历史记录`);
      const write = ["insert", "edit", "remove"].filter((code) => actions.has("permission:" + code));
      if (write.length && !query) add("writeOnly", "position", role.name, `“${label(page.name)}”有写操作但无查询授权`, "block");
      matrix.push({ roleNo, pageNo, role: label(role.name), page: label(page.name), members: memberCount, listed, query, write, managed: role.positionManaged === true });
    }
  }
  for (const page of endpoints) {
    if (!assigned.has(page.id)) add("unassigned", "position", page.name, "尚无普通岗位同时拥有页面和查看权限");
  }
  return {
    checkedAt: checkedAt.toISOString(), continuity, issues, matrix, organizations: [...organizationMatrix.values()],
    coverage: { organizations: orgIds.size, tables: schemas.length, pages: endpoints.length,
      positions: positions.length, members: people.length, assigned: assigned.size, missingRole, missingOrg, missingScope },
  };
}

module.exports = { buildReport };
