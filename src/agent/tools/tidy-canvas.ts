import { planTidy } from '../../canvas/tidy';
import {
  fail,
  ok,
  type ToolDefinition,
  type ToolResult,
  type ValidationResult,
} from '../protocol';

/**
 * 一键整理：**按关系分组**（连在一起的、文字像的、同类同形状的），
 * 组内排成网格，组与组拉开距离。
 *
 * 和 `arrange_elements` 的分工：那个是「对齐 / 等距 / 排成一行」——
 * 在原有位置上修修补补；这个是「重新摆一遍」—— 位置关系本身就是乱的时，
 * 再对齐也还是乱的。
 */

export const TIDY_TOOL_NAME = 'tidy_canvas';

export interface TidyCanvasData {
  moved: number;
  groups: number;
  labels: string[];
}

const definition: ToolDefinition<Record<string, never>, TidyCanvasData> = {
  name: TIDY_TOOL_NAME,
  title: '一键整理',
  description:
    '把画布上相关的东西摆到一起、不相关的分开：连在一起的算一伙，文字相近的算一伙，' +
    '同类同形状的算一伙，然后每组排成网格、组与组之间留出更大的空隙。' +
    '已经整齐的时候什么都不做。改的是位置，不增不删——返回的是一条可撤销的改动记录。' +
    '用户说「整理一下」「排整齐」「看着太乱」时用这个；只让某几个元素对齐就用 arrange_elements。',
  risk: 'low',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  },

  validate(args: unknown): ValidationResult<Record<string, never>> {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      return { ok: false, errors: [{ path: 'arguments', message: '参数得是一个对象。' }] };
    }
    return { ok: true, value: {} };
  },

  async execute(_args, ctx): Promise<ToolResult<TidyCanvasData>> {
    try {
      const plan = planTidy(ctx.canvas.listElements());
      if (plan.moves.length === 0 && plan.anchors.length === 0) {
        return ok(
          { moved: 0, groups: plan.clusters.length, labels: [] },
          null,
          '画布已经很整齐了，没找到要挪的东西。',
        );
      }
      const patch = ctx.canvas.updateElements(
        [
          ...plan.moves.map((move) => ({ id: move.id, patch: { x: move.x, y: move.y } })),
          ...plan.anchors.map((anchor) => ({ id: anchor.id, patch: { from: anchor.from, to: anchor.to, ...(anchor.routing === undefined ? {} : { routing: anchor.routing }) } })),
        ],
        'agent',
      );
      const labels = plan.clusters.slice(0, 4).map((cluster) => cluster.label);
      const more = plan.clusters.length > labels.length ? `等 ${plan.clusters.length} 组` : '';
      return ok(
        { moved: plan.moves.length, groups: plan.clusters.length, labels },
        patch,
        `整理好了：把 ${plan.moves.length} 个元素重新摆过，分成 ${plan.clusters.length} 组` +
          `（${labels.join('、')}${more}）。不喜欢按一下撤销就回去了。`,
      );
    } catch (error) {
      return fail(
        'INTERNAL',
        `整理没做成：${error instanceof Error ? error.message : String(error)}`,
        { error },
      );
    }
  },
};

export const tidyCanvasTool = definition;
export function createTidyCanvasTool(): ToolDefinition<Record<string, never>, TidyCanvasData> {
  return definition;
}