import type { ToolCallView } from '../agent/protocol';

/**
 * 「Agent 执行轨迹」那张黑底卡片的数据。
 *
 * 为什么要有它：工具卡片是**结果**（成没成功、改了什么），用户还想看**过程**
 * —— 它此刻在读画布、在算坐标、在等你确认。过程是流式的、一条接一条，
 * 攒成一张窄卡片比每步一张白卡好读得多：视线不用跟着跳，一眼看到「走到第几步」。
 *
 * 纯函数，不碰 React：输入一串工具调用，输出该显示的几条。
 */

export type TraceState = 'waiting' | 'running' | 'done' | 'failed' | 'skipped';

export interface TraceStep {
  /** React key，同时也是「这是第几步」的稳定标识 */
  id: string;
  /** 方括号里那截：工具名，如 `create_elements` */
  tag: string;
  /** 后面那句人话 */
  text: string;
  state: TraceState;
}

/** 卡片上最多显示几步。再多就「…还有 N 步」，不然一张卡片能把对话框占满。 */
export const TRACE_LIMIT = 4;

/** 一行最多这么多个字。工具的结果消息可以很长（体检报告那种），
 *  原样铺进来一条就能占半屏，节奏全没了 —— 想看全文去下面那张结果卡。 */
export const TRACE_TEXT_LIMIT = 72;

export function shorten(text: string, limit = TRACE_TEXT_LIMIT): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  if (!Number.isFinite(limit) || limit < 1 || flat.length <= limit) return flat;
  return `${flat.slice(0, Math.floor(limit))}…`;
}

const STATE_OF: Record<ToolCallView['status'], TraceState> = {
  pending_approval: 'waiting',
  running: 'running',
  succeeded: 'done',
  failed: 'failed',
  rejected: 'skipped',
};

function verbOf(call: ToolCallView): string {
  switch (call.status) {
    case 'pending_approval':
      return '等你确认';
    case 'running':
      return '正在执行';
    case 'rejected':
      return '你跳过了';
    case 'failed':
      return '失败了';
    default:
      return '完成了';
  }
}

/**
 * 一步一句话。
 * 优先用工具给的 `preview`（「正在创建 3 个元素」这种），没有再退回标题 ——
 * 只写「运行中」等于什么都没说。
 */
export function describeStep(call: ToolCallView): string {
  if (call.status === 'succeeded' && call.result !== undefined && call.result.message !== '') {
    return call.result.message;
  }
  if ((call.status === 'failed' || call.status === 'rejected') && call.result !== undefined) {
    return call.result.message;
  }
  const detail = call.preview ?? call.title;
  return `${verbOf(call)}：${detail}`;
}

export function traceStep(call: ToolCallView): TraceStep {
  return {
    id: call.callId,
    tag: call.name,
    text: shorten(describeStep(call)),
    state: STATE_OF[call.status],
  };
}

/** 只留最后几步，顺序不变（最早的在最上面）。 */
export function traceSteps(calls: readonly ToolCallView[], limit = TRACE_LIMIT): TraceStep[] {
  if (!Number.isFinite(limit) || limit < 1) return calls.map(traceStep);
  return calls.slice(Math.max(0, calls.length - Math.floor(limit))).map(traceStep);
}

/** 卡片标题。`total` 是这一步之前一共走了多少步，`shown` 是卡片上显示几条。 */
export function traceHeadline(total: number, shown: number): string {
  if (shown >= total) return `Agent 执行轨迹（${total} 步）`;
  return `Agent 执行轨迹（最近 ${shown} 步 / 共 ${total} 步）`;
}

/** 还有几步没显示出来。 */
export function hiddenStepCount(total: number, shown: number): number {
  return Math.max(0, total - shown);
}