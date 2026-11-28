import { ok, type ToolContext, type ToolDefinition, type ToolResult } from '../protocol';
import { describeSurface, SURFACE_LIMITS, type Surface } from '../surface/catalog';
import { MAX_ISSUES, parseSurface } from '../surface/validate';

/**
 * 让模型把「一堆能点的话」画成一张卡，而不是揉成一坨 Markdown。
 *
 * 什么时候值得用：
 * ①回答里本来就会跟 2-4 个「接下来可以…」—— 建议条是纯文本，卡片能带上
 *   元素引用和按钮，点一下就动手，不用再陪模型聊一轮；
 * ②给体检结论 / 方案取舍排版：结论一行、细节几行、动作按钮三个。
 *
 * 什么时候不该用：**替代正文**。一段说明性文字塞进卡片只是换了个壳，
 * 读起来更费劲。所以提示词里写的是「正文照常说，卡是补充」。
 *
 * 卡片不走画布那条路：`patch` 恒为 `null`。它不是画布上的东西，
 * 也就不该进撤销栈 —— 撤销该撤的是画布，不是聊天记录。
 */
export const RENDER_SURFACE_TOOL_NAME = 'render_surface';

export interface RenderSurfaceArgs {
  surface: Surface;
}

export interface RenderSurfaceData {
  surface: Surface;
}

export function createRenderSurfaceTool(): ToolDefinition<RenderSurfaceArgs, RenderSurfaceData> {
  return {
    name: RENDER_SURFACE_TOOL_NAME,
    title: '画一张卡片',
    description:
      '把结论 / 待办 / 可点的下一步画成一张受控卡片（只画卡，不会改动画布上的任何元素）。' +
      '适合：给建议配上按钮、把体检结论排成清单、列出几个方案让人挑。' +
      '正文该说的照常说 —— 卡片是补充，不是替代。一次回答最多一张。' +
      `组件白名单：card / row / column / text / button / chip / divider / kv / element-ref；` +
      `最多 ${SURFACE_LIMITS.components} 个组件、嵌套 ${SURFACE_LIMITS.depth} 层、一段文字 ${SURFACE_LIMITS.text} 字以内。` +
      '组件是扁平数组，靠 id 互相引用：容器用 children 列出子组件 id，root 写根组件的 id。' +
      'button 的 action 两种：{"kind":"ask","text":"…"} 等于把那句话填进输入框发出去；' +
      '{"kind":"canvas","command":"undo"} / {"kind":"canvas","command":"select","ids":["…"]} 是本地直接执行。',
    parameters: {
      type: 'object',
      properties: {
        surface: {
          type: 'object',
          description:
            '一张卡：{title?, root, components[]}。components 里每一项形如 ' +
            '{"id":"t1","component":"text","text":"…"} 或 ' +
            '{"id":"c1","component":"card","children":["t1","b1"]}。',
        },
      },
      required: ['surface'],
      additionalProperties: false,
    },
    risk: 'low',
    requiresConfirmation: false,

    validate(args: unknown, _ctx: ToolContext) {
      if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        return {
          ok: false,
          errors: [{ path: 'arguments', message: '参数得是一个对象，形如 {"surface":{…}}。' }],
        };
      }
      const raw = (args as { surface?: unknown }).surface;
      const parsed = parseSurface(raw);
      if (!parsed.ok) {
        return {
          ok: false,
          errors: parsed.issues.slice(0, MAX_ISSUES).map((issue) => ({
            path: issue.path,
            message: issue.message,
          })),
        };
      }
      return { ok: true, value: { surface: parsed.surface } };
    },

    async execute(args): Promise<ToolResult<RenderSurfaceData>> {
      // 校验已经在 validate 里做过；这里再走一遍是给「程序内部直接调 execute」留的安全带。
      const parsed = parseSurface(args.surface);
      if (!parsed.ok) {
        return {
          ok: false,
          error: { code: 'VALIDATION_FAILED', message: '这张卡的结构不对。', details: parsed.issues },
          patch: null,
          message: `画不出来：${parsed.issues[0]?.message ?? '结构不对'}。`,
        };
      }
      return ok({ surface: parsed.surface }, null, describeSurface(parsed.surface));
    },
  };
}

export const renderSurfaceTool = createRenderSurfaceTool();