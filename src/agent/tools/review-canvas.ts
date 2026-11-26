/**
 * review_canvas —— 让模型主动体检画布。
 *
 * 判断逻辑全在 `../analysis`（纯函数，能单独测）；这个文件只负责三件事：
 * 校验入参、把画布上的元素喂进去、把结论翻译成模型能读的一段话。
 *
 * 三条设计约束（和 search_elements 同源）：
 *   1. `patch` 恒为 null。只看不写的东西弹二次确认，只会训练用户闭眼点同意。
 *   2. **找不到问题不是错误**。返回 success + 空结论 + 一句人话；
 *      报错会让模型以为是自己调错了，然后反复重试同一个没有问题的画布。
 *   3. **不认识的 kinds 是错误，不是忽略**。静默忽略会让模型以为「画布没问题」，
 *      而真相只是它把筛选条件写错了。
 */

import { analyzeCanvas, renderReport, type AnalysisReport, type Finding, type FindingKind } from '../analysis';
import type { ToolContext, ToolDefinition, ToolResult, ValidationResult } from '../protocol';
import { ok } from '../protocol';

export const FINDING_KINDS: readonly FindingKind[] = [
  'isolated',
  'duplicate',
  'overlap',
  'hierarchy',
  'nearly_aligned',
];

/** 消息里最多列几条，超了就只说条数。 */
export const MESSAGE_LIST_LIMIT = 3;

export interface ReviewCanvasArgs {
  kinds?: FindingKind[];
}

export interface ReviewCanvasData extends AnalysisReport {
  /** 和 findings 同一份内容的纯文本版 —— 模型读这个比读 JSON 省 token。 */
  report: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validate(args: unknown, _ctx: ToolContext): ValidationResult<ReviewCanvasArgs> {
  if (!isPlainObject(args)) {
    return {
      ok: false,
      errors: [
        { path: '', message: '参数必须是一个对象。不带参数（传 {}）就是体检全部四类问题。' },
      ],
    };
  }

  const raw = args['kinds'];
  if (raw === undefined) return { ok: true, value: {} };

  if (!Array.isArray(raw)) {
    return {
      ok: false,
      errors: [{ path: 'kinds', message: `kinds 必须是数组，可选值：${FINDING_KINDS.join(' / ')}。` }],
    };
  }

  if (raw.length === 0) {
    return {
      ok: false,
      errors: [
        { path: 'kinds', message: 'kinds 是空的，那等于什么都不查。要么别传它（查全部），要么至少写一类。' },
      ],
    };
  }

  const picked: FindingKind[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== 'string' || !FINDING_KINDS.includes(item as FindingKind)) {
      return {
        ok: false,
        errors: [
          {
            path: `kinds[${i}]`,
            message:
              `「${String(item)}」不是能查的类别。可以填：${FINDING_KINDS.join(' / ')}。` +
              '不认识的类别不会被忽略 —— 忽略了你会以为画布没问题，其实只是筛错了。',
          },
        ],
      };
    }
    // 重复的去掉就行，不算错误。
    if (!picked.includes(item as FindingKind)) picked.push(item as FindingKind);
  }
  return { ok: true, value: { kinds: picked } };
}

function describeFinding(f: Finding): string {
  return `${f.title}（${f.elementIds.join('、')}）`;
}

function buildMessage(count: number, findings: readonly Finding[]): string {
  if (count === 0) {
    return '体检完了，画布挺干净的，没发现要改的地方。';
  }
  const head = `体检完了，发现 ${count} 处可以改进的地方：`;
  const list = findings.slice(0, MESSAGE_LIST_LIMIT).map(describeFinding).join('；');
  const more = count > MESSAGE_LIST_LIMIT ? `……还有 ${count - MESSAGE_LIST_LIMIT} 处，都在结果里。` : '';
  return `${head}${list}。${more}这些都是建议，改不改你说了算。`;
}

export function createReviewCanvasTool(): ToolDefinition<ReviewCanvasArgs, ReviewCanvasData> {
  return {
    name: 'review_canvas',
    title: '体检画布',
    description:
      '检查画布有没有明显的问题，并给出建议：孤立节点（没有任何连线的图形）、' +
      '重复内容（两处写着一样的文字）、重叠遮挡（元素压在一起看不清）、' +
      '差一点点对齐（本该齐却差了几个像素）。**只读，不会改画布上的任何东西。** ' +
      '用户问「这张画布有什么问题」「帮我看看哪里乱了」时用它；' +
      '整理完之后也可以用一次，确认问题真的没了。',
    parameters: {
      type: 'object',
      properties: {
        kinds: {
          type: 'array',
          description:
            '只看某几类问题。不填就是全查。一般是用户明确说「看看有没有重复的」时才填。',
          items: { type: 'string', enum: [...FINDING_KINDS] },
        },
      },
      required: [],
      additionalProperties: false,
    },
    risk: 'low',
    requiresConfirmation: false,
    validate,
    async execute(args, ctx): Promise<ToolResult<ReviewCanvasData>> {
      const elements = ctx.canvas.listElements();
      const report = analyzeCanvas(elements);
      const findings =
        args.kinds === undefined
          ? report.findings
          : report.findings.filter((f) => args.kinds!.includes(f.kind));

      const data: ReviewCanvasData = {
        findings,
        stats: report.stats,
        report: renderReport({ findings, stats: report.stats }),
      };
      return ok(data, null, buildMessage(findings.length, findings));
    },
  };
}

/** 默认实例。判断逻辑全在 analysis.ts，这里没有可换的零件。 */
export const reviewCanvasTool = createReviewCanvasTool();
