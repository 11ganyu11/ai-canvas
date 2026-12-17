import { buildBeautifySpecs } from '../../canvas/tidy';
import { GUIDE_ID } from '../../canvas/guide-layout';
import {
  fail,
  ok,
  type ToolDefinition,
  type ToolResult,
  type ValidationResult,
} from '../protocol';

/**
 * 一键整理：**按关系分组**（连在一起的、文字像的、同类同形状的），
 * 思维导图排成横向树 + 柔和彩色分支曲线，流程图排成竖向分层 + 圆角折线，无连线便签排成网格。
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
    '把画布上相关的东西摆到一起并做视觉精排：思维导图按横向树居中对齐并套用柔和彩色分支曲线，' +
    '流程图按竖向分层居中并配圆角折线，散落便签按网格排齐。' +
    '已经整齐的时候什么都不做。只整理位置和样式，不增不删——返回的是一条可撤销的改动记录。' +
    '用户说「整理一下」「排整齐」「看着太乱」或者刚建完思维导图/流程图需要精确排版时用这个；' +
    '只让某几个元素对齐就用 arrange_elements。',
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
      if (ctx.canvas.getDoc().id === GUIDE_ID) {
        return ok({ moved: 0, groups: 0, labels: [] }, null,
          '使用指南有固定的练习布局。可点击「恢复指南布局」让练习归位，或在普通画布中使用整理美化。');
      }
      const { specs, plan } = buildBeautifySpecs(ctx.canvas.listElements());
      if (specs.length === 0) {
        return ok(
          { moved: 0, groups: plan.clusters.length, labels: [] },
          null,
          '画布已经很整齐了，没找到要挪的东西。',
        );
      }
      const patch = ctx.canvas.updateElements(specs, 'agent');
      const labels = plan.clusters.slice(0, 4).map((cluster) => cluster.label);
      const more = plan.clusters.length > labels.length ? `等 ${plan.clusters.length} 组` : '';
      return ok(
        { moved: plan.moves.length, groups: plan.clusters.length, labels },
        patch,
        `整理并美化好了：调整了 ${specs.length} 处（挪动 ${plan.moves.length} 个元素，分成 ${plan.clusters.length} 组：` +
          `${labels.join('、')}${more}）。不喜欢按一下撤销就回去了。`,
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
