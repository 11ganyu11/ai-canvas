import { MAX_HISTORY_LIMIT, renderHistory, summarizeHistory } from '../history';
import type { HistoryReport } from '../history';
import { ok, type JsonSchema, type ToolContext, type ToolDefinition, type ToolResult, type ValidationResult } from '../protocol';

/**
 * 读画布的操作日志，压成一段可以直接拿去写汇报的东西。
 *
 * 为什么要有这个工具：P1 有一条「基于画布历史做版本总结/汇报文案」。
 * 分工是这样的 —— **我们把事实摆整齐，模型负责写成给人看的散文**。
 * 让工具自己吐一段润色好的汇报是错的：模型的文风受提示词控制，
 * 工具的文案只会在每次提问里重复一遍，还改不动。
 *
 * 日志是 append-only 的（`store.getLog()`），撤销自己也留一条，
 * 所以它是一份**诚实**的履历，不是「只记好消息的宣传稿」。
 */

/** 一次最多列多少条。再多只是浪费 token —— 模型不会逐条念 200 行。 */
export const MAX_HISTORY_RESULTS = MAX_HISTORY_LIMIT;

export interface SummarizeHistoryArgs {
  /** 最多列多少条，默认 30。 */
  limit?: number;
}

export interface SummarizeHistoryData extends HistoryReport {
  /** 给人看的那段纯文本。模型可以直接引用或者改写它。 */
  report: string;
}

const PARAMETERS: JsonSchema = {
  type: 'object',
  properties: {
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_HISTORY_RESULTS,
      description: `最多列多少条改动记录，默认 30，上限 ${MAX_HISTORY_RESULTS}。`,
    },
  },
  required: [],
  additionalProperties: false,
};

function buildMessage(data: SummarizeHistoryData): string {
  const { stats } = data;
  if (stats.total === 0) return '这张画布还没有任何改动记录，没什么可总结的。';

  const parts: string[] = [];
  if (stats.bySource.agent > 0) parts.push(`Agent ${stats.bySource.agent} 次`);
  if (stats.bySource.user > 0) parts.push(`用户 ${stats.bySource.user} 次`);
  if (stats.bySource.system > 0) parts.push(`撤销等系统改动 ${stats.bySource.system} 次`);

  const span =
    stats.firstClock === '' || stats.lastClock === ''
      ? ''
      : `，从 ${stats.firstClock} 到 ${stats.lastClock}`;

  const tail =
    stats.shown < stats.total ? ` 这里只列了最新的 ${stats.shown} 次，总共 ${stats.total} 次。` : '';

  return `一共 ${stats.total} 次改动：${parts.join('、')}${span}。${tail}`;
}

export const summarizeHistoryTool: ToolDefinition<SummarizeHistoryArgs, SummarizeHistoryData> = {
  name: 'summarize_history',
  title: '总结改动历史',
  description:
    '读这张画布的操作日志，拿到「谁在什么时候改了什么」。**只看不改，不会动画布上的任何东西。**' +
    '用户说「总结一下」「刚才都改了什么」「写个汇报」的时候用它。' +
    '它给的是事实清单，汇报文案由你来写。',
  parameters: PARAMETERS,
  risk: 'low',
  requiresConfirmation: false,

  validate(args: unknown): ValidationResult<SummarizeHistoryArgs> {
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      return {
        ok: false,
        errors: [
          {
            path: '',
            message: '入参必须是一个对象。不带参数调用是合法的（就是 {}），表示看最近的改动。',
          },
        ],
      };
    }
    const rec = args as Record<string, unknown>;

    if (rec['limit'] === undefined) return { ok: true, value: {} };

    const limit = rec['limit'];
    if (typeof limit !== 'number' || !Number.isInteger(limit)) {
      return { ok: false, errors: [{ path: 'limit', message: 'limit 必须是整数。' }] };
    }
    if (limit < 1) {
      return {
        ok: false,
        errors: [{ path: 'limit', message: `limit 至少是 1，你给的是 ${limit}。` }],
      };
    }
    if (limit > MAX_HISTORY_RESULTS) {
      return {
        ok: false,
        errors: [
          {
            path: 'limit',
            code: 'LIMIT_EXCEEDED',
            message: `一次最多看 ${MAX_HISTORY_RESULTS} 条，你给了 ${limit}。`,
          },
        ],
      };
    }
    return { ok: true, value: { limit } };
  },

  async execute(
    args: SummarizeHistoryArgs,
    ctx: ToolContext,
  ): Promise<ToolResult<SummarizeHistoryData>> {
    // 每次都现读：同一轮里连着问两次，应该能看到中间新发生的改动。
    const report = summarizeHistory(ctx.canvas.getLog(), args.limit);
    const data: SummarizeHistoryData = { ...report, report: renderHistory(report) };
    return ok(data, null, buildMessage(data));
  },
};
