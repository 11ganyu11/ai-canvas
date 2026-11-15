/**
 * delete_elements —— 唯一一个会**毁掉用户东西**的工具。
 *
 * 三条设计原则：
 *
 * 1. **必须二次确认**（`requiresConfirmation: true`）。别的工具可以靠「一键撤销」兜底，
 *    删除不行：用户看到画布上的东西消失了，那个惊吓已经发生了。
 *
 * 2. **一个 id 不存在，整批不执行。** 删一半是最糟的结果 —— 用户以为删干净了，
 *    其实还记得哪些没删。宁可让模型重来一轮。
 *
 * 3. **连坐必须说出来。** 删掉一个形状时挂在它上面的连线会一起走（这是 CanvasStore
 *    的约定，否则会留下端点指向空气的鬼影线）。但用户不知道这件事，所以结果消息里
 *    必须明说「连带删掉了哪几条线」。
 */
import type { CanvasElement, ElementId, PatchSource } from '../../types/canvas';
import {
  failFromError,
  ok,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
  type ValidationIssue,
  type ValidationResult,
} from '../protocol';

/* ------------------------------------------------------------- 常量 ---- */

/** 一次最多删多少个。再多就该拆成多次调用。 */
export const MAX_DELETE_ELEMENTS = 50;

/** 消息里回显元素文本时截多长。够模型认出来就行，不用把整段便签抄回去。 */
const LABEL_MAX_CHARS = 20;

/* ------------------------------------------------------- 入参 / 出参 ---- */

export interface DeleteElementsArgs {
  ids: ElementId[];
}

export interface DeleteElementsData {
  /** 真的被删掉的（输入去重后，保持输入顺序）。 */
  deleted: string[];
  /** 被连坐删掉的连线。用户需要知道它们也走了。 */
  cascaded: string[];
  count: number;
}

/* ------------------------------------------------------------- 小工具 ---- */

function makeLabel(el: CanvasElement): string {
  const raw = el.type === 'connector' ? el.label : el.text;
  const text = raw.trim();
  if (text === '') return el.id;
  const shown = text.length > LABEL_MAX_CHARS ? `${text.slice(0, LABEL_MAX_CHARS)}…` : text;
  return `${el.id}「${shown}」`;
}

function joinIds(items: readonly string[]): string {
  return items.join('、');
}

/* --------------------------------------------------------------- 工具 ---- */

export const deleteElementsTool: ToolDefinition<DeleteElementsArgs, DeleteElementsData> = {
  name: 'delete_elements',
  title: '删除元素',
  description:
    '从画布上删除元素。删掉形状或便签时，挂在它上面的连线会被一起删掉 —— 一条连不到东西的线没有意义。' +
    `一次最多删 ${MAX_DELETE_ELEMENTS} 个。` +
    'ids 必须是上下文里真实存在的元素 id，删之前先确认一遍：只要有一个 id 不存在，整批都不会执行。' +
    '用户虽然可以撤销，但东西从画布上消失的惊吓是撤不回来的，所以宁可先问一句。',
  risk: 'high',
  // 高风险 + 破坏性 —— 这一条不是靠撤销兜底，是真的要停下来等用户点头。
  requiresConfirmation: true,

  parameters: {
    type: 'object',
    properties: {
      ids: {
        type: 'array',
        items: { type: 'string', description: '要删除的元素 id。' },
        description:
          `要删除的元素 id 列表，最多 ${MAX_DELETE_ELEMENTS} 个。` +
          '必须都真实存在于画布上（直接用上下文里给的 id，不要自己编）。只要有一个不存在，整批都不会执行。',
      },
    },
    required: ['ids'],
    additionalProperties: false,
  },

  validate(args: unknown, ctx: ToolContext): ValidationResult<DeleteElementsArgs> {
    const errors: ValidationIssue[] = [];

    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      return {
        ok: false,
        errors: [{ path: 'ids', message: '参数必须是一个对象，形如 { ids: ["s1"] }。', code: 'VALIDATION_FAILED' }],
      };
    }

    const raw = (args as { ids?: unknown }).ids;

    if (raw === undefined) {
      return {
        ok: false,
        errors: [{ path: 'ids', message: '缺少 ids。要删哪些元素，就把它们的 id 放进这个数组。', code: 'VALIDATION_FAILED' }],
      };
    }
    if (!Array.isArray(raw)) {
      return {
        ok: false,
        errors: [{ path: 'ids', message: 'ids 必须是字符串数组，形如 ["s1", "n1"]。', code: 'VALIDATION_FAILED' }],
      };
    }
    if (raw.length === 0) {
      return {
        ok: false,
        errors: [{ path: 'ids', message: 'ids 是空的。至少要给一个 id，否则这次调用什么也不会发生。', code: 'VALIDATION_FAILED' }],
      };
    }

    const seen = new Set<string>();
    const ids: ElementId[] = [];

    for (let i = 0; i < raw.length; i += 1) {
      const value: unknown = raw[i];
      if (typeof value !== 'string' || value.trim() === '') {
        errors.push({
          path: `ids[${i}]`,
          message: `第 ${i} 个不是有效的元素 id（收到了 ${JSON.stringify(value)}）。id 是非空字符串，用上下文里给的那个。`,
          code: 'VALIDATION_FAILED',
        });
        continue;
      }
      // 重复的 id 不算错 —— 模型顺手写重了不该浪费一轮。
      if (seen.has(value)) continue;
      seen.add(value);
      ids.push(value);
    }

    if (errors.length > 0) return { ok: false, errors };

    if (ids.length > MAX_DELETE_ELEMENTS) {
      return {
        ok: false,
        errors: [
          {
            path: 'ids',
            message: `一次最多删 ${MAX_DELETE_ELEMENTS} 个元素，你给了 ${ids.length} 个。拆成多次调用。`,
            code: 'LIMIT_EXCEEDED',
          },
        ],
      };
    }

    const missing = ids.filter((id) => ctx.canvas.getElement(id) === undefined);
    if (missing.length > 0) {
      return {
        ok: false,
        errors: [
          {
            path: 'ids',
            message:
              `画布上没有这些元素：${joinIds(missing)}。` +
              '先用当前上下文里给出的 id 确认一遍 —— 可能是拼错了，也可能它已经被删掉了。',
            code: 'ELEMENT_NOT_FOUND',
          },
        ],
      };
    }

    return { ok: true, value: { ids } };
  },

  async execute(args: DeleteElementsArgs, ctx: ToolContext): Promise<ToolResult<DeleteElementsData>> {
    try {
      const source: PatchSource = ctx.actor.startsWith('agent') ? 'agent' : 'user';
      const patch = ctx.canvas.deleteElements(args.ids, source);

      // patch 的 remove op 带着被删元素的完整快照，所以标签能从这儿拿 ——
      // 不用在删除前先读一遍画布（那是两次状态读取，中间可能变）。
      const removed = patch.ops.flatMap((op) => (op.kind === 'remove' ? [op.element] : []));
      const removedById = new Map(removed.map((el) => [el.id, el]));
      const requested = new Set<string>(args.ids);

      const deleted = args.ids;
      const cascaded = removed.filter((el) => !requested.has(el.id)).map((el) => el.id);

      const deletedLabels = deleted.map((id) => {
        const el = removedById.get(id);
        return el === undefined ? id : makeLabel(el);
      });
      const cascadedLabels = cascaded.map((id) => {
        const el = removedById.get(id);
        return el === undefined ? id : makeLabel(el);
      });

      let message = `删掉了 ${deleted.length} 个元素：${joinIds(deletedLabels)}`;
      if (cascaded.length > 0) {
        message += `；连带删掉了 ${cascaded.length} 条挂在它们上面的连线：${joinIds(cascadedLabels)}`;
      }
      message += '。';

      return ok({ deleted, cascaded, count: deleted.length }, patch, message);
    } catch (err) {
      return failFromError(err);
    }
  },
};
