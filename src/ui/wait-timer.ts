/**
 * 运行中等待读数的格式化。
 *
 * 大模型首响常见 30–80 秒：「运行中 · 思考」保持不动时，界面和卡死无法区分。
 * 这里把耗时拆成秒/分，由 `WaitTimer` 每秒刷新一次。
 */

/** 毫秒 → 「12s」「1m 05s」。负数按 0 处理。 */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

/** 状态栏里的完整读数：「已等待 12s」。 */
export function elapsedLabel(ms: number): string {
  return `已等待 ${formatElapsed(ms)}`;
}
