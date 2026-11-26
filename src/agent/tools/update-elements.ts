/**
 * update_elements —— 改画布上已有的东西。
 *
 * 这个工具的校验层主要在**翻译模型的常见笔误**。模型改画布时最常犯的三个错：
 *
 *   1. 把 `color` / `fill` 写在 patch 顶层（正确写法是 `style: { color }`）。
 *   2. 给连线改 `text`（连线只有 `label`），或者反过来给形状改 `label`。
 *   3. 在同一批里改同一个元素两次 —— 后一次会盖掉前一次，语义含糊。
 *
 * 三条都要回「你大概想写的是……」，而不是「字段不合法」。模型看不懂就浪费一轮。
 *
 * 两层校验的边界不变：这里做业务校验（字段认不认识、这个类型有没有这个字段、
 * 数值能不能用、文本是不是空的）；元素 id 唯一性、端点能不能解析归 CanvasStore。
 */
import { COORD_LIMIT } from './create-elements';
import type {
  CanvasElement,
  ElementId,
  ElementPatch,
  PatchSource,
  UpdateElementSpec,
} from '../../types/canvas';
import { SHAPE_KINDS } from '../../types/canvas';
import {
  failFromError,
  ok,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
  type ValidationIssue,
  type ValidationResult,
} from '../protocol';
import { CONNECTOR_ROUTINGS } from '../../types/canvas';

/* ------------------------------------------------------------- 常量 ---- */

/** 一次最多改多少条。 */
export const MAX_UPDATE_ELEMENTS = 50;

/** patch 顶层允许出现的字段。多一个都要报错 —— 静默忽略等于骗模型说改成功了。 */
const PATCH_FIELDS = [
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'text',
  'label',
  'shape',
  'routing',
  'from',
  'to',
  'z',
  'style',
] as const;

/** 只有几何元素（text / shape / note）才有的字段。 */
const GEOMETRY_FIELDS = ['x', 'y', 'width', 'height', 'rotation'] as const;

/** 只有连线才有的字段。 */
const CONNECTOR_FIELDS = ['label', 'routing', 'from', 'to'] as const;

const STYLE_FIELDS = [
  'fill',
  'stroke',
  'strokeWidth',
  'opacity',
  'color',
  'fontSize',
  'fontWeight',
  'textAlign',
  'cornerRadius',
  'strokeStyle',
  'arrowStart',
  'arrowEnd',
] as const;

const SHAPES = SHAPE_KINDS;
const ROUTINGS = CONNECTOR_ROUTINGS;

/** 数值字段的上限。宽度高度比坐标小得多 —— 一亿像素宽的矩形没有意义。 */
const SIZE_LIMIT = COORD_LIMIT;

/* ------------------------------------------------------- 入参 / 出参 ---- */

export interface UpdateElementsArgs {
  updates: UpdateElementSpec[];
}

export interface UpdateElementsData {
  updated: string[];
  count: number;
}

/* ------------------------------------------------------------- 小工具 ---- */

function listFields(fields: readonly string[]): string {
  return fields.join('、');
}

function isPlainObject(v: unknown): boolean {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 顶层常见笔误 → 该写在哪。命中就给出「你大概想写的是」。 */
const TOP_LEVEL_HINTS: Record<string, string> = {
  color: 'style: { color: "#1f2937" }',
  fill: 'style: { fill: "#e0f2fe" }',
  stroke: 'style: { stroke: "#0f172a" }',
  strokeWidth: 'style: { strokeWidth: 2 }',
  fontSize: 'style: { fontSize: 16 }',
  fontWeight: 'style: { fontWeight: "bold" }',
  textAlign: 'style: { textAlign: "center" }',
  opacity: 'style: { opacity: 0.5 }',
  cornerRadius: 'style: { cornerRadius: 8 }',
  strokeStyle: 'style: { strokeStyle: "dashed" }',
  arrowStart: 'style: { arrowStart: true }',
  arrowEnd: 'style: { arrowEnd: true }',
};

function describeElement(el: CanvasElement): string {
  const names: Record<string, string> = { text: '文本', shape: '形状', note: '便签', connector: '连线' };
  return `${el.id} 是${names[el.type] ?? el.type}`;
}

/* ----------------------------------------------------------- 字段校验 ---- */

function checkPatchNumber(
  value: unknown,
  path: string,
  label: string,
  errors: ValidationIssue[],
  opts: { positive?: boolean } = {},
): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push({ path, message: `${label} 必须是数字，收到了 ${JSON.stringify(value)}。`, code: 'OUT_OF_BOUNDS' });
    return;
  }
  if (Math.abs(value) > SIZE_LIMIT) {
    errors.push({
      path,
      message: `${label} 是 ${value}，绝对值超过了 ${SIZE_LIMIT}。检查一下是不是多打了一位。`,
      code: 'OUT_OF_BOUNDS',
    });
    return;
  }
  if (opts.positive === true && value <= 0) {
    errors.push({ path, message: `${label} 必须大于 0，收到了 ${value}。`, code: 'OUT_OF_BOUNDS' });
  }
}

function checkStyle(value: unknown, path: string, errors: ValidationIssue[]): void {
  if (!isPlainObject(value)) {
    errors.push({ path, message: `style 必须是对象，形如 style: { fill: "#e0f2fe" }。`, code: 'VALIDATION_FAILED' });
    return;
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if ((STYLE_FIELDS as readonly string[]).includes(key)) continue;
    errors.push({
      path: `${path}.${key}`,
      message: `style 里没有「${key}」这个字段。可用：${listFields(STYLE_FIELDS)}。`,
      code: 'VALIDATION_FAILED',
    });
  }
}

/* --------------------------------------------------------------- 工具 ---- */

export const updateElementsTool: ToolDefinition<UpdateElementsArgs, UpdateElementsData> = {
  name: 'update_elements',
  title: '修改元素',
  description:
    '修改画布上已有元素的属性：位置尺寸、文字、样式、连线的端点。' +
    '**颜色这类样式要写在 style 里**（style: { fill, stroke, color, fontSize … }），不要直接写在顶层。' +
    '**形状和便签上的文字用 text，连线上的文字用 label** —— 连线没有 text，形状没有 label。' +
    `一次最多改 ${MAX_UPDATE_ELEMENTS} 条，同一个元素在一批里只能出现一次。` +
    'id 必须是上下文里真实存在的元素 id。不确定目标长什么样，就先看上下文里给的 bounds 和 text。',
  risk: 'medium',
  // 不需要二次确认：update 的 patch 存了 before/after 全量快照，撤销是精确还原。
  requiresConfirmation: false,

  parameters: {
    type: 'object',
    properties: {
      updates: {
        type: 'array',
        description: `要改的内容，最多 ${MAX_UPDATE_ELEMENTS} 条。每条是 { id, patch }，patch 里只写要改的字段。`,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '要改的元素 id，来自上下文。' },
            patch: {
              type: 'object',
              description:
                '要改的字段。可用：' +
                'x / y / width / height / rotation（几何）、text（形状便签的文字）、' +
                'label（连线上的文字）、shape（rect/ellipse/diamond）、routing（连线的走线方式）、' +
                'from / to（连线的两端）、z（层级）、style（样式对象）。',
              additionalProperties: true,
            },
          },
          required: ['id', 'patch'],
        },
      },
    },
    required: ['updates'],
    additionalProperties: false,
  },

  validate(args: unknown, ctx: ToolContext): ValidationResult<UpdateElementsArgs> {
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      return {
        ok: false,
        errors: [
          {
            path: 'updates',
            message: '参数必须是一个对象，形如 { updates: [{ id: "s1", patch: { text: "新文字" } }] }。',
            code: 'VALIDATION_FAILED',
          },
        ],
      };
    }

    const raw = (args as { updates?: unknown }).updates;

    if (raw === undefined) {
      return {
        ok: false,
        errors: [{ path: 'updates', message: '缺少 updates。要改哪些元素，就放进这个数组。', code: 'VALIDATION_FAILED' }],
      };
    }
    if (!Array.isArray(raw)) {
      return {
        ok: false,
        errors: [
          {
            path: 'updates',
            message: 'updates 必须是数组，形如 [{ id: "s1", patch: { text: "新文字" } }]。',
            code: 'VALIDATION_FAILED',
          },
        ],
      };
    }
    if (raw.length === 0) {
      return {
        ok: false,
        errors: [{ path: 'updates', message: 'updates 是空的。至少要给一条，否则这次调用什么也不会发生。', code: 'VALIDATION_FAILED' }],
      };
    }
    if (raw.length > MAX_UPDATE_ELEMENTS) {
      return {
        ok: false,
        errors: [
          {
            path: 'updates',
            message: `一次最多改 ${MAX_UPDATE_ELEMENTS} 个元素，你给了 ${raw.length} 个。拆成多次调用。`,
            code: 'LIMIT_EXCEEDED',
          },
        ],
      };
    }

    const errors: ValidationIssue[] = [];
    const updates: UpdateElementSpec[] = [];
    const seen = new Set<string>();

    for (let i = 0; i < raw.length; i += 1) {
      const item: unknown = raw[i];
      const base = `updates[${i}]`;

      if (!isPlainObject(item)) {
        errors.push({ path: base, message: `第 ${i} 条不是对象，应该是 { id, patch }。`, code: 'VALIDATION_FAILED' });
        continue;
      }

      const entry = item as { id?: unknown; patch?: unknown };
      const rawId = entry.id;

      if (typeof rawId !== 'string' || rawId.trim() === '') {
        errors.push({
          path: `${base}.id`,
          message: `第 ${i} 条的 id 不是有效的元素 id（收到了 ${JSON.stringify(rawId)}）。用上下文里给的那个。`,
          code: 'VALIDATION_FAILED',
        });
        continue;
      }
      const id: ElementId = rawId;

      const el = ctx.canvas.getElement(id);
      if (el === undefined) {
        errors.push({
          path: `${base}.id`,
          message: `画布上没有 ${id} 这个元素。先用上下文里给出的 id 确认一遍。`,
          code: 'ELEMENT_NOT_FOUND',
        });
        continue;
      }

      if (seen.has(id)) {
        errors.push({
          path: `${base}.id`,
          message:
            `${id} 在这一批里出现了两次。同一个元素只改一次 —— ` +
            '把两处改动合并进同一个 patch，否则后一次会盖掉前一次。',
          code: 'VALIDATION_FAILED',
        });
        continue;
      }
      seen.add(id);

      const rawPatch = entry.patch;
      if (rawPatch === undefined) {
        errors.push({ path: `${base}.patch`, message: `第 ${i} 条缺少 patch。要改什么就写在里面。`, code: 'VALIDATION_FAILED' });
        continue;
      }
      if (!isPlainObject(rawPatch)) {
        errors.push({ path: `${base}.patch`, message: 'patch 必须是对象，形如 { text: "新文字" }。', code: 'VALIDATION_FAILED' });
        continue;
      }

      const patch = rawPatch as Record<string, unknown>;
      const keys = Object.keys(patch);
      if (keys.length === 0) {
        errors.push({
          path: `${base}.patch`,
          message: 'patch 是空的 —— 没有任何要改的东西。至少给一个字段，或者干脆别调用这个工具。',
          code: 'VALIDATION_FAILED',
        });
        continue;
      }

      const isConnector = el.type === 'connector';

      /* 1. 认不认识这个字段 */
      for (const key of keys) {
        if ((PATCH_FIELDS as readonly string[]).includes(key)) continue;
        const hint = TOP_LEVEL_HINTS[key];
        errors.push({
          path: `${base}.patch.${key}`,
          message:
            hint === undefined
              ? `patch 里没有「${key}」这个字段。可用字段：${listFields(PATCH_FIELDS)}。`
              : `patch 里没有「${key}」这个字段 —— 样式要写在 style 里。你大概想写：${hint}。`,
          code: 'VALIDATION_FAILED',
        });
      }

      /* 2. 这个类型有没有这个字段 */
      if (isConnector) {
        for (const key of GEOMETRY_FIELDS) {
          if (!(key in patch)) continue;
          errors.push({
            path: `${base}.patch.${key}`,
            message:
              `${describeElement(el)}，连线没有 ${key} —— 它的位置由两端决定。` +
              '要动连线请用 from / to / routing / label。',
            code: 'VALIDATION_FAILED',
          });
        }
        if ('shape' in patch) {
          errors.push({
            path: `${base}.patch.shape`,
            message: `${describeElement(el)}，连线没有 shape。shape 只对形状元素有意义。`,
            code: 'VALIDATION_FAILED',
          });
        }
        if ('text' in patch) {
          errors.push({
            path: `${base}.patch.text`,
            message: `${describeElement(el)}，连线没有 text。连线上想显示文字请用 label。`,
            code: 'VALIDATION_FAILED',
          });
        }
      } else {
        for (const key of CONNECTOR_FIELDS) {
          if (!(key in patch)) continue;
          const better = key === 'label' ? '形状上的文字请用 text。' : `${key} 是连线专有的字段。`;
          errors.push({
            path: `${base}.patch.${key}`,
            message: `${describeElement(el)}，形状没有 ${key}。${better}`,
            code: 'VALIDATION_FAILED',
          });
        }
        if ('shape' in patch && el.type !== 'shape') {
          errors.push({
            path: `${base}.patch.shape`,
            message: `${describeElement(el)}，只有形状元素有 shape 这个字段。`,
            code: 'VALIDATION_FAILED',
          });
        }
      }

      /* 3. 值能不能用 */
      for (const key of ['x', 'y'] as const) {
        if (key in patch) checkPatchNumber(patch[key], `${base}.patch.${key}`, key, errors);
      }
      for (const key of ['width', 'height'] as const) {
        if (key in patch) checkPatchNumber(patch[key], `${base}.patch.${key}`, key, errors, { positive: true });
      }
      if ('rotation' in patch) checkPatchNumber(patch.rotation, `${base}.patch.rotation`, 'rotation', errors);
      if ('z' in patch) checkPatchNumber(patch.z, `${base}.patch.z`, 'z', errors);

      if ('shape' in patch && !(SHAPES as readonly unknown[]).includes(patch.shape)) {
        errors.push({
          path: `${base}.patch.shape`,
          message: `不认识的形状「${String(patch.shape)}」。可用：${listFields(SHAPES)}。`,
          code: 'VALIDATION_FAILED',
        });
      }
      if ('routing' in patch && !(ROUTINGS as readonly unknown[]).includes(patch.routing)) {
        errors.push({
          path: `${base}.patch.routing`,
          message: `不认识的走线方式「${String(patch.routing)}」。可用：${listFields(ROUTINGS)}。`,
          code: 'VALIDATION_FAILED',
        });
      }
      for (const key of ['from', 'to'] as const) {
        if (key in patch && !isPlainObject(patch[key])) {
          errors.push({
            path: `${base}.patch.${key}`,
            message: `${key} 必须是对象，形如 { kind: "element", elementId: "s1" } 或 { kind: "point", x: 0, y: 0 }。`,
            code: 'VALIDATION_FAILED',
          });
        }
      }
      if ('style' in patch) checkStyle(patch.style, `${base}.patch.style`, errors);

      /* 4. 文本不能改成空的（形状除外 —— 形状可以没有文字） */
      if ('text' in patch && el.type !== 'shape') {
        const value = patch.text;
        if (typeof value !== 'string') {
          errors.push({
            path: `${base}.patch.text`,
            message: `text 必须是字符串，收到了 ${JSON.stringify(value)}。`,
            code: 'VALIDATION_FAILED',
          });
        } else if (value.trim() === '') {
          errors.push({
            path: `${base}.patch.text`,
            message: `${describeElement(el)}，把它的文字改成空的会让这一块变成看不见的空壳。要么写点真内容，要么用 delete_elements 删掉它。`,
            code: 'EMPTY_TEXT',
          });
        }
      }

      updates.push({ id, patch: patch as ElementPatch });
    }

    if (errors.length > 0) return { ok: false, errors };
    return { ok: true, value: { updates } };
  },

  async execute(args: UpdateElementsArgs, ctx: ToolContext): Promise<ToolResult<UpdateElementsData>> {
    try {
      const source: PatchSource = ctx.actor.startsWith('agent') ? 'agent' : 'user';
      const patch = ctx.canvas.updateElements(args.updates, source);
      const updated = args.updates.map((u) => u.id);

      return ok(
        { updated, count: updated.length },
        patch,
        `改好了 ${updated.length} 个元素：${updated.join('、')}。`,
      );
    } catch (err) {
      return failFromError(err);
    }
  },
};
