/**
 * connect_elements —— 把已经存在的元素用连线接起来。
 *
 * 它跟 create_elements 里「type: connector」的分工：
 *  - create_elements ：连线可以连到**同一批新建**的元素上（用 ref）。
 *  - connect_elements：连线只能连到**画布上已经存在**的元素上（用 id）。
 *
 * 这个工具真正存在的理由，是接住模型最常犯的那个错 —— **把连线连到另一条连线上**。
 * 那个错在数据层是**静默的**：`endpointPoint()` 碰到连线目标会返回 (0,0)，
 * 画布左上角于是冒出一条飞到角落的鬼影线，而没有任何一处报错。
 * 所以必须在工具层提前拒掉，并且要把话说清楚：连线只能连到形状 / 便签 / 文本上。
 */
import type { CreateElementSpec, ElementId, PatchSource } from '../../types/canvas';
import type {
  JsonSchema,
  ToolContext,
  ToolDefinition,
  ToolResult,
  ValidationIssue,
  ValidationResult,
} from '../protocol';
import { CONNECTOR_ROUTINGS } from '../../types/canvas';
import { failFromError, ok } from '../protocol';
import { ARROW_MODES, arrowStyleOf, normalizeArrowMode, type ArrowMode } from '../../canvas/connector-arrow';

/* -------------------------------------------------------------- 常量 ---- */

export const MAX_CONNECT_ELEMENTS = 50;

const ANCHORS = ['auto', 'top', 'right', 'bottom', 'left'] as const;
const ROUTINGS = CONNECTOR_ROUTINGS;

type Anchor = (typeof ANCHORS)[number];
type Routing = 'straight' | 'orthogonal' | 'curve' | 'elbow';

/** 连线只能挂在这三类东西上。文本也算 —— 一个纯文字标题被连住是合理的。 */
const CONNECTABLE = '形状、便签或文本';

/* -------------------------------------------------------------- 类型 ---- */

export interface ConnectionEndpointSpec {
  /** 元素 id。必须是画布上**已经存在**的。 */
  id: ElementId;
  /** 挂在哪条边上。省略按 auto 自动挑最近的一边。 */
  anchor?: Anchor;
}

export interface ConnectionSpec {
  from: ConnectionEndpointSpec;
  to: ConnectionEndpointSpec;
  /** 连线上显示的文字。省略就是不显示。空字符串是合法的。 */
  label?: string;
  routing?: Routing;
  /**
   * 这条线有没有方向。默认 `end`（单箭头）—— 流程图必须有箭头才读得通；
   * 组织结构图 / 分类归属 / 思维导图分支写 `none`，否则会被误读成「流向」。
   */
  arrow?: ArrowMode;
}

export interface ConnectElementsArgs {
  connections: ConnectionSpec[];
}

export interface CreatedConnection {
  id: ElementId;
  from: ElementId;
  to: ElementId;
  label?: string;
}

export interface ConnectElementsData {
  created: CreatedConnection[];
  count: number;
}

/* ---------------------------------------------------------- 校验小工具 ---- */

function isObj(v: unknown): boolean {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function nonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

function checkEndpoint(
  value: unknown,
  path: string,
  field: string,
  errors: ValidationIssue[],
): ConnectionEndpointSpec | null {
  if (!isObj(value)) {
    errors.push({
      path,
      message: `${field} 必须写成 { id: "元素的 id" }（可以再加 anchor）。`,
      code: 'VALIDATION_FAILED',
    });
    return null;
  }
  const rec = value as Record<string, unknown>;

  const id = nonEmptyString(rec['id']);
  if (id === null) {
    errors.push({
      path: `${path}.id`,
      message: `${field}.id 不能为空 —— 要连哪个元素，就写它在画布上的 id。`,
      code: 'VALIDATION_FAILED',
    });
    return null;
  }

  const ENDPOINT: ConnectionEndpointSpec = { id };

  const anchor = rec['anchor'];
  if (anchor !== undefined) {
    if (typeof anchor !== 'string' || !(ANCHORS as readonly string[]).includes(anchor)) {
      errors.push({
        path: `${path}.anchor`,
        message: `不认识锚点「${String(anchor)}」—— 只能是 ${ANCHORS.join(' / ')} 之一。不知道该挂哪边就省略它。`,
        code: 'VALIDATION_FAILED',
      });
    } else {
      ENDPOINT.anchor = anchor as Anchor;
    }
  }

  return ENDPOINT;
}

/* -------------------------------------------------------------- 校验 ---- */

function validate(args: unknown, ctx: ToolContext): ValidationResult<ConnectElementsArgs> {
  if (!isObj(args)) {
    return {
      ok: false,
      errors: [
        { path: 'connections', message: '参数必须是一个对象，形如 { connections: [...] }。', code: 'VALIDATION_FAILED' },
      ],
    };
  }
  const raw = args as Record<string, unknown>;
  const list = raw['connections'];

  if (!Array.isArray(list)) {
    return {
      ok: false,
      errors: [{ path: 'connections', message: 'connections 必须是数组。', code: 'VALIDATION_FAILED' }],
    };
  }
  if (list.length === 0) {
    return {
      ok: false,
      errors: [
        { path: 'connections', message: 'connections 至少要有一条连线 —— 空数组等于什么都没做。', code: 'VALIDATION_FAILED' },
      ],
    };
  }
  // 先卡数量再逐条挑错：否则 51 条会被「第 3 条 id 不存在」抢先报出来，模型改不到点子上。
  if (list.length > MAX_CONNECT_ELEMENTS) {
    return {
      ok: false,
      errors: [
        {
          path: 'connections',
          message: `一次最多连 ${MAX_CONNECT_ELEMENTS} 条，这次给了 ${list.length} 条。请分批调用。`,
          code: 'LIMIT_EXCEEDED',
        },
      ],
    };
  }

  const errors: ValidationIssue[] = [];
  const parsed: ConnectionSpec[] = [];
  const seen = new Map<string, number>();

  list.forEach((item, i) => {
    const base = `connections[${i}]`;
    if (!isObj(item)) {
      errors.push({
        path: base,
        message: `第 ${i + 1} 条连线必须是一个对象，形如 { from: {...}, to: {...} }。`,
        code: 'VALIDATION_FAILED',
      });
      return;
    }
    const rec = item as Record<string, unknown>;

    const hasFrom = 'from' in rec;
    const hasTo = 'to' in rec;
    if (!hasFrom) {
      errors.push({ path: `${base}.from`, message: `${base} 缺 from —— 这条线从哪儿出发？`, code: 'VALIDATION_FAILED' });
    }
    if (!hasTo) {
      errors.push({ path: `${base}.to`, message: `${base} 缺 to —— 这条线到哪儿去？`, code: 'VALIDATION_FAILED' });
    }

    const from = hasFrom ? checkEndpoint(rec['from'], `${base}.from`, 'from', errors) : null;
    const to = hasTo ? checkEndpoint(rec['to'], `${base}.to`, 'to', errors) : null;

    let label: string | undefined;
    const rawLabel = rec['label'];
    if (rawLabel !== undefined) {
      if (typeof rawLabel !== 'string') {
        errors.push({
          path: `${base}.label`,
          message: 'label 必须是字符串（连线上显示的文字）。不想要标签就整个省略它。',
          code: 'VALIDATION_FAILED',
        });
      } else {
        label = rawLabel;
      }
    }

    let routing: Routing | undefined;
    const rawRouting = rec['routing'];
    if (rawRouting !== undefined) {
      if (typeof rawRouting !== 'string' || !(ROUTINGS as readonly string[]).includes(rawRouting)) {
        errors.push({
          path: `${base}.routing`,
          message: `不认识走线方式「${String(rawRouting)}」—— 只能是 ${ROUTINGS.join(' / ')} 之一。`,
          code: 'VALIDATION_FAILED',
        });
      } else {
        routing = rawRouting as Routing;
      }
    }

    let arrow: ArrowMode | undefined;
    const rawArrow = rec['arrow'];
    if (rawArrow !== undefined && !(ARROW_MODES as readonly string[]).includes(String(rawArrow))) {
      errors.push({
        path: `${base}.arrow`,
        message:
          `不认识箭头方式「${String(rawArrow)}」—— 只能是 ${ARROW_MODES.join(' / ')} 之一。` +
          'end = 单箭头（流程图、有先后顺序）、both = 双箭头、none = 不画箭头（只是关联）。',
        code: 'VALIDATION_FAILED',
      });
    } else if (rawArrow !== undefined) {
      arrow = rawArrow as ArrowMode;
    }

    if (from === null || to === null) return;

    if (from.id === to.id) {
      errors.push({
        path: base,
        message: `不能把「${from.id}」连到它自己 —— 一条线从自己出发又回到自己，画出来也没有意义。`,
        code: 'VALIDATION_FAILED',
      });
      return;
    }

    const fromEl = ctx.canvas.getElement(from.id);
    if (fromEl === undefined) {
      errors.push({
        path: `${base}.from.id`,
        message: `画布上没有 id 为「${from.id}」的元素。先看一眼真实的 id（id 是画布给的，不是你想出来的），或者先用 create_elements 把它建出来。`,
        code: 'ELEMENT_NOT_FOUND',
      });
      return;
    }
    const toEl = ctx.canvas.getElement(to.id);
    if (toEl === undefined) {
      errors.push({
        path: `${base}.to.id`,
        message: `画布上没有 id 为「${to.id}」的元素。先看一眼真实的 id（id 是画布给的，不是你想出来的），或者先用 create_elements 把它建出来。`,
        code: 'ELEMENT_NOT_FOUND',
      });
      return;
    }

    // 这一条是这个工具存在的理由。
    if (fromEl.type === 'connector') {
      errors.push({
        path: `${base}.from.id`,
        message: `「${from.id}」是连线，连线不能连到另一条连线上。连线只能连到${CONNECTABLE}上。`,
        code: 'CYCLE_DETECTED',
      });
      return;
    }
    if (toEl.type === 'connector') {
      errors.push({
        path: `${base}.to.id`,
        message: `「${to.id}」是连线，连线不能连到另一条连线上。连线只能连到${CONNECTABLE}上。`,
        code: 'CYCLE_DETECTED',
      });
      return;
    }

    const key = `${from.id}\u0000${to.id}`;
    const first = seen.get(key);
    if (first !== undefined) {
      errors.push({
        path: base,
        message: `「${from.id} → ${to.id}」这一批里连了两次（第 ${first + 1} 条就是它）。两条线会完全重叠，删掉一条。`,
        code: 'VALIDATION_FAILED',
      });
      return;
    }
    seen.set(key, i);

    parsed.push({
      from,
      to,
      ...(label !== undefined ? { label } : {}),
      ...(routing !== undefined ? { routing } : {}),
      ...(arrow !== undefined ? { arrow } : {}),
    });
  });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { connections: parsed } };
}

/* -------------------------------------------------------------- 执行 ---- */

/**
 * 校验阶段只留了端点 id，anchor 得重新从原始入参里读出来。
 * 与其在校验时把整条 spec 存下来（会和上面的错误路径互相干扰），
 * 不如让 execute 拿着已经验过的 id 重新组一遍 —— 这里再也不敢出错，因为都验过了。
 */
function rebuild(args: ConnectElementsArgs): CreateElementSpec[] {
  return args.connections.map((c) => {
    const spec: CreateElementSpec = {
      type: 'connector',
      from: { id: c.from.id, anchor: c.from.anchor ?? 'auto' },
      to: { id: c.to.id, anchor: c.to.anchor ?? 'auto' },
    };
    if (c.label !== undefined) spec.label = c.label;
    // 2026-12-01：AI 画的线要和手动画的一模一样 —— 不写 routing（store 默认 straight，
    // 归一化也兜底成 straight），默认箭头也不写 style（渲染层缺省就是单箭头）。
    // 这样两条路径产出的数据形状一致，同一张图上不会有「看得出来的两种线」。
    const mode = normalizeArrowMode(c.arrow);
    if (mode !== 'end') spec.style = arrowStyleOf(mode);
    return spec;
  });
}

function describeConnections(created: CreatedConnection[]): string {
  if (created.length === 0) return '没有连上任何东西。';
  const parts = created.map((c) => `${c.from} → ${c.to}${c.label ? `「${c.label}」` : ''}`);
  return `连好了 ${created.length} 条线：${parts.join('、')}。`;
}

async function execute(
  args: ConnectElementsArgs,
  ctx: ToolContext,
): Promise<ToolResult<ConnectElementsData>> {
  const source: PatchSource = ctx.actor.startsWith('agent') ? 'agent' : 'user';
  try {
    const patch = ctx.canvas.createElements(rebuild(args), source);

    // store 保证 add op 的顺序 == 输入顺序，所以按下标就能把 from/to 对回去。
    const created: CreatedConnection[] = [];
    for (const op of patch.ops) {
      if (op.kind !== 'add') continue;
      const el = op.element;
      if (el.type !== 'connector') continue;
      const from = el.from.kind === 'element' ? el.from.elementId : '';
      const to = el.to.kind === 'element' ? el.to.elementId : '';
      created.push({ id: el.id, from, to, ...(el.label ? { label: el.label } : {}) });
    }

    return ok({ created, count: created.length }, patch, describeConnections(created));
  } catch (err) {
    return failFromError(err);
  }
}

/* ------------------------------------------------------------ 工具定义 ---- */

const parameters: JsonSchema = {
  type: 'object',
  properties: {
    connections: {
      type: 'array',
      description:
        '要连的线。每一条写 { from, to, label?, arrow? }，from / to 是 { id, anchor? }。' +
        'arrow 默认 end（单箭头）：流程图、有先后的流程必须用箭头；' +
        '组织结构图、分类归属、思维导图分支这种「只是有关联、没有方向」的写 none。' +
        'from 和 to 都必须是画布上已经存在的元素 id（不是 ref，也不是你自己想出来的 id）。',
      minItems: 1,
      maxItems: MAX_CONNECT_ELEMENTS,
      items: {
        type: 'object',
        required: ['from', 'to'],
        properties: {
          from: {
            type: 'object',
            description: `连线从哪个元素出发。{ id: "已有元素的 id", anchor?: "auto"|"top"|"right"|"bottom"|"left" }。禁止指向连线 —— 连线只能连到${CONNECTABLE}上。`,
            required: ['id'],
            properties: {
              id: { type: 'string', description: '画布上已有元素的 id。' },
              anchor: {
                type: 'string',
                description: '挂在这个元素的哪条边上。省略 = auto（自动挑最近的一边）。',
                enum: [...ANCHORS],
              },
            },
          },
          to: {
            type: 'object',
            description: `连线到哪个元素。格式同 from。同样禁止指向连线。`,
            required: ['id'],
            properties: {
              id: { type: 'string', description: '画布上已有元素的 id。' },
              anchor: {
                type: 'string',
                description: '挂在这个元素的哪条边上。省略 = auto。',
                enum: [...ANCHORS],
              },
            },
          },
          label: {
            type: 'string',
            description: '写在连线上的文字（比如分支上的「是」「否」）。省略 = 不显示文字，空字符串也合法。',
          },
          routing: {
            type: 'string',
            description:
              '走线方式。现在新画的线一律是直线（straight），这个参数只为兼容旧调用保留：' +
              '写了也会被忽略，不会再画出折线。',
            enum: [...ROUTINGS],
          },
          arrow: {
            type: 'string',
            description:
              '这条线有没有方向。end = 单箭头（默认，表示「从 A 流向 B」，流程图/数据流用这个）/' +
              ' both = 两头都有箭头（双向关系）/' +
              ' none = 不画箭头（只表示「属于一起、有关联」，组织结构图、分类归属、思维导图分支用这个）。',
            enum: [...ARROW_MODES],
          },
        },
        additionalProperties: false,
      },
    },
  },
  required: ['connections'],
  additionalProperties: false,
};

export const connectElementsTool: ToolDefinition<ConnectElementsArgs, ConnectElementsData> = {
  name: 'connect_elements',
  title: '连接元素',
  description:
    '把画布上**已经存在**的元素用连线接起来。它和 create_elements 的分工是：' +
    '要给一批新建的元素连线，就在 create_elements 里写 type: "connector" 并用 ref 指过去；' +
    '要把已有的两个东西连起来，才用这个工具。' +
    'from / to 必须写**已经存在的元素 id**（形状、便签、文本）。' +
    '重要：连线不能连到另一条连线上 —— 那样连出来的线会跑到画布角落去，而且不会报错。' +
    '要连到已有的元素上，先确认它是不是一条线。',
  parameters,
  risk: 'low',
  requiresConfirmation: false,
  validate,
  execute,
};
