"use strict";

const { businessFields, queryRecords } = require("./parse-data.service");
const { badRequest, HttpError } = require("../lib/http-error");

/**
 * 按已选业务行重新授权，只返回标识和修改时间。兼容通用查询的输入形状，
 * 但不接受范围外的筛选或 include。每段最多 500 个不同标识，不查整表总数。
 * @param {object} auth 已认证会话，须有该表查询权限。
 * @param {object} input 表名、可见字段名、唯一一项标识清单和版本投影。
 * @returns {Promise<object>} 不带原始业务列。未授权 403，表失效 404，列变化 409，非法输入 400。
 */
async function verifySelection(auth, input) {
  const { className, exportColumns, filters, limit, select } = input;
  const condition = filters?.[0];
  const ids = condition?.value;
  if (Object.keys(input).some((key) => !["className", "exportColumns", "filters", "limit", "select"].includes(key)) ||
      !Array.isArray(exportColumns) || !exportColumns.length || exportColumns.length > 200 ||
      new Set(exportColumns).size !== exportColumns.length || exportColumns.some((key) => typeof key !== "string") ||
      !Array.isArray(select) || select.length !== 1 || select[0] !== "updatedAt" ||
      !Array.isArray(filters) || filters.length !== 1 || condition?.field !== "objectId" ||
      condition.operator !== "containedIn" || !Array.isArray(ids) || !ids.length || ids.length > 500 ||
      ids.length !== limit || new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) {
    throw badRequest("请检查导出列、标识和数量");
  }
  // 先验证清单结构与标识数量，合法请求仍要按最新授权重新核对允许导出的字段。
  const fields = await businessFields(auth, className);
  if (exportColumns.some((key) => !Object.hasOwn(fields, key) || !fields[key].isTable ||
      ["company", "ACL", "password", "sessionToken", "authData"].includes(key) ||
      fields[key].editComponent === "ElInputPassword")) {
    throw new HttpError(409, "EXPORT_FIELDS", "可导出的列已变化，请刷新后重新选择");
  }
  const { data } = await queryRecords(auth, {
    className, filters: [{ field: "objectId", operator: "containedIn", value: ids }], limit, select: ["updatedAt"],
  }, { count: false });
  return { data: data.map(({ objectId, updatedAt }) => ({ objectId, updatedAt })), count: data.length, exportVerified: true };
}
module.exports = { verifySelection };
