"use strict";

/** 单文件上传允许最多 16 个额外字段，每字段 64 KiB，限制总 part 数避免无界内存增长。 */
const multipartLimits = Object.freeze({ files: 1, fields: 16, fieldSize: 64 * 1024, parts: 18 });

module.exports = { multipartLimits };
