/**
 * 快照是「别处写进来的字节」—— 读的时候不能假定它是完整 JSON。
 *
 * 抽成模块纯粹是为了能测：`server/sync.mjs` 一 import 就会 listen，
 * 而这条「坏 JSON 回 500、不要把中继打挂」的分支恰恰是最该被测的一条。
 */

/**
 * @returns 解析成功时的对象；失败返回 `null`（调用方回 500）。
 * @param raw 从快照存储里读出来的原始字符串。
 */
export function parseSnapshot(raw) {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const parsed = JSON.parse(raw);
    // 合法 JSON 但不是一个对象（比如 `"null"` / `42`）也算坏快照：
    // 客户端拿到之后会当成文档去读，`undefined.id` 一样会炸。
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}