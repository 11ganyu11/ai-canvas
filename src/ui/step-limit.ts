import { MAX_TOOL_STEPS, MIN_TOOL_STEPS } from '../agent/session';

/**
 * 「一轮最多跑几步」这个设置也要记住 —— 和模型配置、执行方式一样，只存在这台浏览器里。
 *
 * 为什么要单独一个模块：它调的是**成本**，不是权限。执行方式决定「Agent 能不能
 * 不问我直接改」，步数上限决定「它一次能干多少活」。用户看着一张复杂流程图
 * 画到一半停下时，想调的是后者，不该顺手把审批也关掉。
 */
export const STEP_LIMIT_KEY = 'ai-canvas.steps.v1';

/**
 * 默认 30 步。
 *
 * 原来是 8 —— 那够防死循环，但不够画一张流程图：建 4 个节点 + 3 条连线，
 * 模型很自然会拆成「建节点 → 连线 → 排版 → 补文字」好几轮，8 步会在中途停下。
 * 30 步覆盖「一句话生成一张中等流程图 + 自我纠正几次」。
 */
export const DEFAULT_STEP_LIMIT = 30;

/** 界面上的档位。最后一个给愿意等的人 —— 它只影响能跑多久，不影响能改多危险。 */
export const STEP_LIMIT_CHOICES: readonly number[] = [10, 30, 60, 120];

/**
 * 把 localStorage 里读到的任意东西收成一个合法的步数。
 *
 * 一定要回落：读出一个 `NaN` 或者 `0`，`s.steps >= s.maxToolSteps` 会立刻成立，
 * Agent 一步都不跑就停 —— 用户会以为它坏了。读出一个 `Infinity` 则相反，
 * 闸门形同虚设。两种都要挡掉。
 */
export function normalizeStepLimit(raw: unknown): number {
  const value = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  // 小于 1 的一律当没写。存在存储里的 0 或负数不是「用户想要 1 步」，
  // 是有人改坏了 —— 夹到 1 会让 Agent 一步都不跑就停，用户以为它坏了。
  if (!Number.isFinite(value) || value < MIN_TOOL_STEPS) return DEFAULT_STEP_LIMIT;
  return Math.min(MAX_TOOL_STEPS, Math.floor(value));
}

/** 显示给用户看的一句话说明。 */
export function describeStepLimit(steps: number): string {
  return `最多 ${steps} 步`;
}

export function loadStepLimit(): number {
  try {
    return normalizeStepLimit(localStorage.getItem(STEP_LIMIT_KEY));
  } catch {
    // 读不出来（禁用了存储）就用默认值。
    return DEFAULT_STEP_LIMIT;
  }
}

export function saveStepLimit(steps: number): void {
  try {
    localStorage.setItem(STEP_LIMIT_KEY, String(normalizeStepLimit(steps)));
  } catch {
    // 存不下（隐私模式、配额满）不该让界面崩掉，这次会话里仍然是生效的。
  }
}
