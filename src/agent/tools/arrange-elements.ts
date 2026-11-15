/**
 * arrange_elements —— 把一组元素重新摆成整齐的布局。
 *
 * 分工：**模型决定「整理哪些、整成什么样」，这个工具负责把坐标算对。**
 * 所以这里每一条规则都必须是确定性的 —— 同样的输入必须得到同样的坐标，
 * 否则模型没法复查自己做了什么，用户也没法在撤销前预判会发生什么。
 *
 * 一条硬规则：**连线不能摆**。连线的位置是由两端元素算出来的
 * （数据里根本没有 x/y 字段，`getElementBounds` 会去解端点），
 * 所以 ids 里混进连线必须在校验期报错，并说清原因。
 */
import type { ElementId, GeometricElement, PatchSource, UpdateElementSpec } from '../../types/canvas';
import { isGeometric, unionBounds } from '../../types/canvas';
import type {
  JsonSchema,
  ToolContext,
  ToolDefinition,
  ToolResult,
  ValidationIssue,
  ValidationResult,
} from '../protocol';
import { failFromError, ok } from '../protocol';

/* -------------------------------------------------------------- 常量 ---- */

export const MAX_ARRANGE_ELEMENTS = 200;
export const DEFAULT_GAP = 40;
export const MAX_GAP = 10_000;

/** y 差在这个范围内算「同一行」，按 x 从左到右读。约等于一行文字的高度。 */
const READING_ROW_TOLERANCE = 24;

const LAYOUTS = ['row', 'column', 'grid'] as const;
const ORDERS = ['reading', 'z'] as const;

type Layout = (typeof LAYOUTS)[number];
type Order = (typeof ORDERS)[number];

/* -------------------------------------------------------------- 类型 ---- */

export interface ArrangeElementsArgs {
  /** 要摆放哪些元素。省略 = 画布上全部非连线元素。 */
  ids?: ElementId[];
  layout: Layout;
  /** 元素之间的间距。默认 40。 */
  gap?: number;
  /** 只有 grid 用。省略时按元素个数开平方自动定。 */
  columns?: number;
  /** 按什么顺序摆。默认 reading（先上后下、先左后右），也就是「用户眼里的顺序」。 */
  order?: Order;
  /** 整组从哪儿开始摆。省略 = 保持现在这组的左上角不动。 */
  origin?: { x: number; y: number };
}

export interface MoveRecord {
  id: ElementId;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

export interface ArrangeElementsData {
  moved: MoveRecord[];
  count: number;
}

/* ---------------------------------------------------------- 校验小工具 ---- */

function isObj(v: unknown): boolean {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): v is T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v);
}

/* -------------------------------------------------------------- 校验 ---- */

function validate(args: unknown, ctx: ToolContext): ValidationResult<ArrangeElementsArgs> {
  if (!isObj(args)) {
    return {
      ok: false,
      errors: [{ path: 'layout', message: '参数必须是一个对象，形如 { layout: "row" }。', code: 'VALIDATION_FAILED' }],
    };
  }
  const raw = args as Record<string, unknown>;
  const errors: ValidationIssue[] = [];

  /* ---- layout ---- */
  let layout: Layout | null = null;
  if (!oneOf(raw['layout'], LAYOUTS)) {
    errors.push({
      path: 'layout',
      message: `layout 必须是 ${LAYOUTS.join(' / ')} 之一，收到的是「${String(raw['layout'])}」。row 排成一行，column 排成一列，grid 排成网格。`,
      code: 'VALIDATION_FAILED',
    });
  } else {
    layout = raw['layout'];
  }

  /* ---- ids ---- */
  const rawIds = raw['ids'];
  const ids: ElementId[] = [];

  if (rawIds !== undefined) {
    if (!Array.isArray(rawIds)) {
      errors.push({ path: 'ids', message: 'ids 必须是元素 id 的数组。想整理整张画布就整个省略它。', code: 'VALIDATION_FAILED' });
    } else if (rawIds.length > MAX_ARRANGE_ELEMENTS) {
      // 先卡数量再逐条挑错，否则「第 3 个 id 不存在」会抢先报出来，模型改不到点子上。
      errors.push({
        path: 'ids',
        message: `一次最多整理 ${MAX_ARRANGE_ELEMENTS} 个元素，这次给了 ${rawIds.length} 个。请分批。`,
        code: 'LIMIT_EXCEEDED',
      });
    } else if (rawIds.length === 0) {
      errors.push({
        path: 'ids',
        message: 'ids 是空数组 —— 至少要有一个元素。想整理整张画布就整个省略 ids。',
        code: 'VALIDATION_FAILED',
      });
    } else {
      const seen = new Set<string>();
      rawIds.forEach((v, i) => {
        const id = typeof v === 'string' && v.trim() !== '' ? v : null;
        if (id === null) {
          errors.push({ path: `ids[${i}]`, message: `ids[${i}] 必须是元素的 id（非空字符串）。`, code: 'VALIDATION_FAILED' });
          return;
        }
        if (seen.has(id)) return; // 重复的自动去重，不算错
        seen.add(id);

        const el = ctx.canvas.getElement(id);
        if (el === undefined) {
          errors.push({
            path: `ids[${i}]`,
            message: `画布上没有 id 为「${id}」的元素。`,
            code: 'ELEMENT_NOT_FOUND',
          });
          return;
        }
        if (!isGeometric(el)) {
          errors.push({
            path: `ids[${i}]`,
            message: `「${id}」是连线，连线的位置由两端元素算出来（数据里没有它的 x/y），不能单独摆放。请只列形状、便签和文本 —— 想让连线跟着动，把它的两端一起列进来就行。`,
            code: 'VALIDATION_FAILED',
          });
          return;
        }
        ids.push(id);
      });
    }
  }

  /* ---- gap ---- */
  let gap = DEFAULT_GAP;
  const rawGap = raw['gap'];
  if (rawGap !== undefined) {
    const g = finiteNumber(rawGap);
    if (g === null) {
      errors.push({ path: 'gap', message: 'gap 必须是数字（元素之间的间距）。省略 = 40。', code: 'VALIDATION_FAILED' });
    } else if (g < 0) {
      errors.push({ path: 'gap', message: `gap 不能是负数（收到 ${g}）—— 负数会让元素叠在一起。想紧贴就给 0。`, code: 'VALIDATION_FAILED' });
    } else if (g > MAX_GAP) {
      errors.push({ path: 'gap', message: `gap 最大 ${MAX_GAP}（收到 ${g}）—— 再大就把元素扔到画布外面去了。`, code: 'VALIDATION_FAILED' });
    } else {
      gap = g;
    }
  }

  /* ---- columns（只有 grid 用得上，其它布局给了就当没看见） ---- */
  let columns: number | undefined;
  const rawColumns = raw['columns'];
  if (rawColumns !== undefined) {
    const c = finiteNumber(rawColumns);
    if (c === null || !Number.isInteger(c) || c < 1) {
      errors.push({
        path: 'columns',
        message: `columns 必须是大于 0 的整数（收到 ${String(rawColumns)}）。省略它就会按元素个数自动定列数。`,
        code: 'VALIDATION_FAILED',
      });
    } else {
      columns = c;
    }
  }

  /* ---- order ---- */
  let order: Order = 'reading';
  const rawOrder = raw['order'];
  if (rawOrder !== undefined) {
    if (!oneOf(rawOrder, ORDERS)) {
      errors.push({
        path: 'order',
        message: `order 必须是 ${ORDERS.join(' / ')} 之一，收到的是「${String(rawOrder)}」。省略 = reading（先上后下、先左后右）。`,
        code: 'VALIDATION_FAILED',
      });
    } else {
      order = rawOrder;
    }
  }

  /* ---- origin ---- */
  let origin: { x: number; y: number } | undefined;
  const rawOrigin = raw['origin'];
  if (rawOrigin !== undefined) {
    if (!isObj(rawOrigin)) {
      errors.push({
        path: 'origin',
        message: 'origin 必须写成 { x, y }。省略 = 保持这组元素现在的左上角不动。',
        code: 'VALIDATION_FAILED',
      });
    } else {
      const rec = rawOrigin as Record<string, unknown>;
      const x = finiteNumber(rec['x']);
      const y = finiteNumber(rec['y']);
      if (x === null) {
        errors.push({ path: 'origin.x', message: 'origin.x 必须是有限数字。', code: 'VALIDATION_FAILED' });
      }
      if (y === null) {
        errors.push({ path: 'origin.y', message: 'origin.y 必须是有限数字。', code: 'VALIDATION_FAILED' });
      }
      if (x !== null && y !== null) origin = { x, y };
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const value: ArrangeElementsArgs = { layout: layout as Layout, gap };
  if (rawIds !== undefined) value.ids = ids;
  if (columns !== undefined) value.columns = columns;
  value.order = order;
  if (origin !== undefined) value.origin = origin;
  return { ok: true, value };
}

/* -------------------------------------------------------------- 排序 ---- */

/**
 * 「阅读顺序」：先把 y 接近的归成同一行（差不超过 READING_ROW_TOLERANCE），
 * 行与行按 y 排，行内按 x 排。
 *
 * 为什么不用简单的 y-then-x：两个并排的框，y 差 3px 是很常见的，
 * 那种情况下用户的心里顺序是「从左到右」，不是「上面那个先」。
 */
function readingOrder(items: GeometricElement[]): GeometricElement[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
  const rows: GeometricElement[][] = [];

  for (const el of sorted) {
    const row = rows[rows.length - 1];
    const anchor = row?.[0];
    if (row !== undefined && anchor !== undefined && Math.abs(el.y - anchor.y) <= READING_ROW_TOLERANCE) {
      row.push(el);
    } else {
      rows.push([el]);
    }
  }

  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x || a.z - b.z));
}

function orderElements(items: GeometricElement[], order: Order): GeometricElement[] {
  if (order === 'z') return [...items].sort((a, b) => a.z - b.z);
  return readingOrder(items);
}

/* ---------------------------------------------------------- 坐标计算 ---- */

interface Placement {
  id: ElementId;
  x: number;
  y: number;
}

function layoutRow(items: GeometricElement[], gap: number, startX: number, startY: number): Placement[] {
  let cursor = startX;
  return items.map((el) => {
    const placed: Placement = { id: el.id, x: cursor, y: startY };
    cursor += el.width + gap;
    return placed;
  });
}

function layoutColumn(items: GeometricElement[], gap: number, startX: number, startY: number): Placement[] {
  let cursor = startY;
  return items.map((el) => {
    const placed: Placement = { id: el.id, x: startX, y: cursor };
    cursor += el.height + gap;
    return placed;
  });
}

function layoutGrid(
  items: GeometricElement[],
  gap: number,
  startX: number,
  startY: number,
  requested: number | undefined,
): Placement[] {
  const n = items.length;
  const columns = Math.max(1, Math.min(requested ?? Math.ceil(Math.sqrt(n)), n));
  const rows = Math.ceil(n / columns);

  // 列宽取该列最宽的元素，行高取该行最高的元素 —— 否则高矮不齐的框会互相压。
  const colWidth = Array.from({ length: columns }, () => 0);
  const rowHeight = Array.from({ length: rows }, () => 0);
  items.forEach((el, i) => {
    const c = i % columns;
    const r = Math.floor(i / columns);
    colWidth[c] = Math.max(colWidth[c] ?? 0, el.width);
    rowHeight[r] = Math.max(rowHeight[r] ?? 0, el.height);
  });

  const colX: number[] = [];
  let cursorX = startX;
  for (let c = 0; c < columns; c += 1) {
    colX.push(cursorX);
    cursorX += (colWidth[c] ?? 0) + gap;
  }

  const rowY: number[] = [];
  let cursorY = startY;
  for (let r = 0; r < rows; r += 1) {
    rowY.push(cursorY);
    cursorY += (rowHeight[r] ?? 0) + gap;
  }

  return items.map((el, i) => ({
    id: el.id,
    x: colX[i % columns] ?? startX,
    y: rowY[Math.floor(i / columns)] ?? startY,
  }));
}

/* -------------------------------------------------------------- 执行 ---- */

function describeMoves(moved: MoveRecord[]): string {
  if (moved.length === 0) return '没有需要移动的元素 —— 它们已经在正确的位置上了。';
  return `整理好了：移动了 ${moved.length} 个元素。不满意可以点撤销，位置会一模一样地还原。`;
}

async function execute(args: ArrangeElementsArgs, ctx: ToolContext): Promise<ToolResult<ArrangeElementsData>> {
  const source: PatchSource = ctx.actor.startsWith('agent') ? 'agent' : 'user';
  try {
    const all = ctx.canvas.listElements();
    if (args.ids === undefined && all.length === 0) {
      return ok({ moved: [], count: 0 }, null, '画布是空的，没什么可整理的。');
    }

    const picked: GeometricElement[] = [];
    if (args.ids === undefined) {
      for (const el of all) if (isGeometric(el)) picked.push(el);
    } else {
      for (const id of args.ids) {
        const el = ctx.canvas.getElement(id);
        if (el !== undefined && isGeometric(el)) picked.push(el);
      }
    }

    if (picked.length === 0) {
      return ok({ moved: [], count: 0 }, null, '选中的元素里没有可以摆放的（连线不能单独摆放）。');
    }

    const items = orderElements(picked, args.order ?? 'reading');
    const gap = args.gap ?? DEFAULT_GAP;

    const byId = new Map(all.map((el) => [el.id, el]));
    const lookup = (id: ElementId) => byId.get(id);
    // items 一定非空（上面两个分支都返回过了），unionBounds 不会给 null。
    const group = unionBounds(items, lookup) ?? { x: 0, y: 0, width: 0, height: 0 };
    const startX = args.origin?.x ?? group.x;
    const startY = args.origin?.y ?? group.y;

    const placements =
      args.layout === 'row'
        ? layoutRow(items, gap, startX, startY)
        : args.layout === 'column'
          ? layoutColumn(items, gap, startX, startY)
          : layoutGrid(items, gap, startX, startY, args.columns);

    // 只对真的动了的元素发 update —— 否则撤销栈里会塞满没意义的记录，
    // 「移动了 N 个」这句话也会变成假话。
    const moved: MoveRecord[] = [];
    const specs: UpdateElementSpec[] = [];
    const origins = new Map(items.map((el) => [el.id, el]));

    for (const p of placements) {
      const el = origins.get(p.id);
      if (el === undefined) continue;
      if (el.x === p.x && el.y === p.y) continue;
      moved.push({ id: p.id, from: { x: el.x, y: el.y }, to: { x: p.x, y: p.y } });
      specs.push({ id: p.id, patch: { x: p.x, y: p.y } });
    }

    if (specs.length === 0) {
      return ok({ moved, count: 0 }, null, describeMoves(moved));
    }

    const patch = ctx.canvas.updateElements(specs, source);
    return ok({ moved, count: moved.length }, patch, describeMoves(moved));
  } catch (err) {
    return failFromError(err);
  }
}

/* ------------------------------------------------------------ 工具定义 ---- */

const parameters: JsonSchema = {
  type: 'object',
  properties: {
    ids: {
      type: 'array',
      description:
        '要摆放哪些元素。省略 = 整理画布上全部非连线元素。' +
        '不要列连线 —— 连线的位置由两端算出来，它的 x/y 不能单独改；把连线的两端列进来，线会跟着动。',
      items: { type: 'string' },
      maxItems: MAX_ARRANGE_ELEMENTS,
    },
    layout: {
      type: 'string',
      description: 'row 排成一行 / column 排成一列 / grid 排成网格。',
      enum: [...LAYOUTS],
    },
    gap: {
      type: 'number',
      description: `元素之间的间距，默认 ${DEFAULT_GAP}。想紧贴就给 0。`,
      minimum: 0,
      maximum: MAX_GAP,
    },
    columns: {
      type: 'integer',
      description: '只有 layout: "grid" 用得上：排几列。省略时按元素个数自动定。',
      minimum: 1,
    },
    order: {
      type: 'string',
      description:
        '按什么顺序摆。reading（默认）= 先上后下、先左后右，也就是用户眼里的顺序；z = 按图层顺序。',
      enum: [...ORDERS],
    },
    origin: {
      type: 'object',
      description: '整组从哪儿开始摆。省略 = 保持这组元素现在的左上角不动（原地整理）。',
      required: ['x', 'y'],
      properties: {
        x: { type: 'number', description: '左上角的 x。' },
        y: { type: 'number', description: '左上角的 y。' },
      },
      additionalProperties: false,
    },
  },
  required: ['layout'],
  additionalProperties: false,
};

export const arrangeElementsTool: ToolDefinition<ArrangeElementsArgs, ArrangeElementsData> = {
  name: 'arrange_elements',
  title: '整理元素',
  description:
    '把一组元素重新摆成整齐的布局 —— 用来整理乱掉的画布，或者把刚生成的一堆节点排好。' +
    'layout 三选一：row 排成一行、column 排成一列、grid 排成网格。' +
    '默认按用户眼里的顺序（reading）摆，省略 origin 就原地整理，整组的左上角不动。' +
    '重要：**连线不能摆**。连线的位置是由两端元素算出来的，把连线的 id 传进来会报错；' +
    '想让连线跟着动，把它的两端一起列进来就行。它只改坐标，不删不建，随时可以一键撤销。',
  parameters,
  risk: 'low',
  requiresConfirmation: false,
  validate,
  execute,
};
