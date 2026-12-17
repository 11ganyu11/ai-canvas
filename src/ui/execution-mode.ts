import type { ExecutionMode } from '../agent/protocol';

/**
 * 「自动执行 / 先确认」这个开关也要记住 —— 和模型配置一样，只存在这台浏览器里。
 *
 * 为什么要单独一个模块而不是塞进 `ModelConfig`：`ModelConfig` 是「用哪个模型」的配置，
 * 执行方式是「Agent 能不能直接改我的画布」，两件事的风险等级都不一样。
 * 混在一起的话，用户换模型时顺手把审批关掉是看不出差别的。
 */
export const EXECUTION_MODE_KEY = 'ai-canvas.mode.v1';

/**
 * 默认自动执行。
 *
 * 理由：这是新产品里更常见的默认，用户第一次点「画一个流程图」就该看到东西出现；
 * 高风险的操作仍然可以在界面上切成「先确认」。反过来默认先确认的话，
 * 第一次使用就会撞上一个确认卡片 —— 而用户还不知道这个 Agent 靠不靠谱。
 */
export const DEFAULT_EXECUTION_MODE: ExecutionMode = 'auto_with_rollback';

/**
 * 把 localStorage 里读到的任意东西收成一个合法的 ExecutionMode。
 *
 * 一定要回落：不认识的值要是漏过去，`needsApproval` 会拿它跟 `'plan_then_execute'` 比，
 * 结果是**悄悄变成自动执行** —— 用户以为自己开着审批，实际没有。
 */
export function normalizeExecutionMode(raw: unknown): ExecutionMode {
  return raw === 'plan_then_execute' || raw === 'auto_with_rollback' ? raw : DEFAULT_EXECUTION_MODE;
}

/** 显示给用户看的一句话说明。 */
export function describeExecutionMode(mode: ExecutionMode): string {
  return mode === 'plan_then_execute' ? '整轮预览后只确认一次，可一次撤销。查询直接执行。' : '自动执行（随时可撤销）';
}

export function loadExecutionMode(): ExecutionMode {
  try {
    return normalizeExecutionMode(localStorage.getItem(EXECUTION_MODE_KEY));
  } catch {
    // 读不出来（禁用了存储）就用默认值。
    return DEFAULT_EXECUTION_MODE;
  }
}

export function saveExecutionMode(mode: ExecutionMode): void {
  try {
    localStorage.setItem(EXECUTION_MODE_KEY, mode);
  } catch {
    // 存不下（隐私模式、配额满）不该让界面崩掉，这次会话里仍然是生效的。
  }
}
