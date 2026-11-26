/**
 * create_elements —— 模型碰画布的第一个工具，也是用得最多的一个。
 *
 * 两条设计原则：
 *
 * 1. **错误信息是给模型看的**。每条 message 都要能回答「哪个字段错了」和「怎么改」。
 *    模型看了改不动，这一轮就白烧了 —— 所以措辞是被测试钉死的，不是随手写的。
 *
 * 2. **不替模型算坐标**。位置只有两种给法：直接给 x/y，或者给 relativeTo + direction
 *    让系统按布局算法算。模型很擅长说「在这个下面加一个」，很不擅长算「这个的底边是
 *    150，再加 40 是 190」。让它在自己擅长的那一侧工作。
 *
 * 这一层做**业务校验**（类型、文本、坐标范围、数量）；元素 id 唯一性、ref 能不能解析、
 * 连线不许连到连线上这些**结构校验**归 CanvasStore。两层都要有。
 */
import {
  DEFAULT_RELATIVE_GAP,
  type CanvasElement,
  type CreateElementSpec,
  type ElementType,
  type PatchOp,
  type PatchSource,
  SHAPE_KINDS,
} from '../../types/canvas';
import {
  failFromError,
  ok,
  type JsonSchema,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
  type ValidationIssue,
  type ValidationResult,
} from '../protocol';
import { CONNECTOR_ROUTINGS } from '../../types/canvas';
import { ARROW_MODES, arrowStyleOf, normalizeArrowMode } from '../../canvas/connector-arrow';

/* ------------------------------------------------------------- 常量 ---- */

/** 一次最多建多少个。再多就该拆成多次调用 —— 也免得模型一口气糊出 500 个元素。 */
export const MAX_CREATE_ELEMENTS = 50;

/** 坐标绝对值上限。超出去基本是模型算飞了，画布上也找不到。 */
export const COORD_LIMIT = 100_000;

const ELEMENT_TYPES = ['text', 'shape', 'note', 'connector'] as const;
const SHAPES = SHAPE_KINDS;
const ROUTINGS = CONNECTOR_ROUTINGS;
const DIRECTIONS = ['below', 'above', 'right', 'left', 'inside'] as const;

/* ------------------------------------------------------- 入参 / 出参 ---- */

export interface CreateElementsArgs {
  elements: CreateElementSpec[];
}

export interface CreatedElement {
  /** 本批内的临时名字（如果调用方给了）。 */
  ref?: string;
  /** 真实 id —— 下一轮想引用它就得用这个。 */
  id: string;
  type: ElementType;
  /** text / note 的正文，或 connector 的标签。 */
  text: string;
}

export interface CreateElementsData {
  created: CreatedElement[];
  count: number;
}

/* --------------------------------------------------------- 小工具 ---- */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

function textOf(el: CanvasElement): string {
  return el.type === 'connector' ? el.label : el.text;
}

/**
 * 几何数字统一用 OUT_OF_BOUNDS 报。含义就一句：「你给的几何数字我不能用」——
 * 可能不是有限数、可能超出范围、可能该正不正。分成三种码，界面反而要记三份。
 */
function checkGeom(
  value: unknown,
  path: string,
  label: string,
  errors: ValidationIssue[],
  opts: { positive?: boolean } = {},
): void {
  if (value === undefined) return;
  if (!isFiniteNumber(value)) {
    errors.push({
      path,
      code: 'OUT_OF_BOUNDS',
      message: `${label} 必须是有限的数字，收到 ${JSON.stringify(value)}`,
    });
    return;
  }
  if (Math.abs(value) > COORD_LIMIT) {
    errors.push({
      path,
      code: 'OUT_OF_BOUNDS',
      message: `${label} 超出可用范围（±${COORD_LIMIT}），收到 ${value}`,
    });
    return;
  }
  if (opts.positive === true && value <= 0) {
    errors.push({ path, code: 'OUT_OF_BOUNDS', message: `${label} 必须大于 0，收到 ${value}` });
  }
}

/** relativeTo 专用：只能是 {id} 或 {ref}，没有自由点的说法。 */
function checkRefSpec(value: unknown, path: string, what: string, errors: ValidationIssue[]): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    errors.push({ path, message: `${what} 必须是对象，形如 {"id":"s-1"} 或 {"ref":"a"}` });
    return;
  }
  const byId = value.id;
  const byRef = value.ref;
  if (byId === undefined && byRef === undefined) {
    errors.push({ path, message: `${what} 需要 id 或 ref 二选一：{"id":"画布上已有元素的 id"} 或 {"ref":"同一批里元素的 ref"}` });
    return;
  }
  if (byId !== undefined && byRef !== undefined) {
    errors.push({ path, message: `${what} 只能给 id 或 ref 其中一个，别同时给` });
    return;
  }
  if (byId !== undefined && !isNonEmptyString(byId)) {
    errors.push({ path, message: `${what}.id 必须是非空字符串` });
  }
  if (byRef !== undefined && !isNonEmptyString(byRef)) {
    errors.push({ path, message: `${what}.ref 必须是非空字符串` });
  }
}

/** 连线端点专用：{id} / {ref} / {x,y} 三选一 —— 比 relativeTo 多一种自由点。 */
function checkEndpointSpec(value: unknown, path: string, what: string, errors: ValidationIssue[]): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    errors.push({ path, message: `${what} 必须是对象，形如 {"id":"s-1"}、{"ref":"a"} 或 {"x":0,"y":0}` });
    return;
  }
  const hasX = value.x !== undefined;
  const hasY = value.y !== undefined;
  const hasId = value.id !== undefined;
  const hasRef = value.ref !== undefined;

  if (hasX || hasY) {
    if (hasId || hasRef) {
      errors.push({ path, message: `${what} 要么指向一个元素（id / ref），要么是一个自由点（x + y），别混着给` });
      return;
    }
    if (!hasX || !hasY) {
      errors.push({ path, message: `${what} 作为自由点必须同时给 x 和 y` });
    }
    checkGeom(value.x, `${path}.x`, `${what}.x`, errors);
    checkGeom(value.y, `${path}.y`, `${what}.y`, errors);
    return;
  }

  if (hasId && hasRef) {
    errors.push({ path, message: `${what} 只能给 id 或 ref 其中一个，别同时给` });
    return;
  }
  if (!hasId && !hasRef) {
    errors.push({
      path,
      message: `${what} 需要三选一：{"id":"画布上已有元素的 id"}、{"ref":"同一批里元素的 ref"}、{"x":0,"y":0}`,
    });
    return;
  }
  if (hasId && !isNonEmptyString(value.id)) errors.push({ path, message: `${what}.id 必须是非空字符串` });
  if (hasRef && !isNonEmptyString(value.ref)) errors.push({ path, message: `${what}.ref 必须是非空字符串` });
}

/* ----------------------------------------------------------- 校验 ---- */

function validateOne(item: unknown, path: string, errors: ValidationIssue[]): void {
  if (!isRecord(item)) {
    errors.push({ path, message: '元素必须是对象，比如 {"type":"shape","x":0,"y":0}' });
    return;
  }

  const type = item.type;
  if (typeof type !== 'string' || !(ELEMENT_TYPES as readonly string[]).includes(type)) {
    errors.push({
      path: `${path}.type`,
      message: `type 必须是 ${ELEMENT_TYPES.join(' / ')} 之一，收到 ${JSON.stringify(type)}`,
    });
    return; // 类型都不知道，后面按类型分支的检查全做不了
  }

  if (item.ref !== undefined && !isNonEmptyString(item.ref)) {
    errors.push({ path: `${path}.ref`, message: 'ref 必须是非空字符串（它是本批内的临时名字）' });
  }

  if (type === 'connector') {
    if (item.from === undefined) {
      errors.push({
        path: `${path}.from`,
        message: '连线必须有 from —— {"id":"已有元素"}、{"ref":"同批元素"}、{"x":0,"y":0} 三选一',
      });
    } else {
      checkEndpointSpec(item.from, `${path}.from`, 'from', errors);
    }
    if (item.to === undefined) {
      errors.push({
        path: `${path}.to`,
        message: '连线必须有 to —— {"id":"已有元素"}、{"ref":"同批元素"}、{"x":0,"y":0} 三选一',
      });
    } else {
      checkEndpointSpec(item.to, `${path}.to`, 'to', errors);
    }
    if (item.routing !== undefined && !(ROUTINGS as readonly string[]).includes(String(item.routing))) {
      errors.push({
        path: `${path}.routing`,
        message: `routing 必须是 ${ROUTINGS.join(' / ')} 之一，收到 ${JSON.stringify(item.routing)}`,
      });
    }
    if (item.label !== undefined && typeof item.label !== 'string') {
      errors.push({ path: `${path}.label`, message: 'label 必须是字符串（没标签就传空字符串）' });
    }
    // arrow 是「给人看的说法」，落盘是 style 上的两个布尔。在这里就地翻译成 style，
    // 后面的 store 只认 CreateElementSpec，不认识 arrow。
    if (item.arrow !== undefined) {
      if (!(ARROW_MODES as readonly string[]).includes(String(item.arrow))) {
        errors.push({
          path: `${path}.arrow`,
          message:
            `不认识箭头方式「${String(item.arrow)}」—— 只能是 ${ARROW_MODES.join(' / ')} 之一。` +
            'end = 单箭头（流程图、有先后顺序）、both = 双箭头、none = 不画箭头（只是关联）。',
        });
      } else {
        const prevStyle = isRecord(item.style) ? item.style : {};
        item.style = { ...prevStyle, ...arrowStyleOf(normalizeArrowMode(item.arrow)) };
      }
      delete item.arrow;
    }
    return;
  }

  /* ---- 有几何的元素 ---- */

  const hasRelative = item.relativeTo !== undefined;
  const hasXY = item.x !== undefined || item.y !== undefined;
  if (hasRelative && hasXY) {
    errors.push({
      path: `${path}.relativeTo`,
      message: 'relativeTo 和 x / y 不要同时给 —— relativeTo 会覆盖 x/y，x/y 会被忽略。二选一：删掉 relativeTo，或者删掉 x 和 y。',
    });
  }
  if (!hasRelative && !hasXY) {
    errors.push({
      path: `${path}.x`,
      message: '位置必须给：要么给 x 和 y（世界坐标），要么给 relativeTo + direction 让系统算。两个都不给的话它会堆在原点。',
    });
    errors.push({ path: `${path}.y`, message: '同上 —— 没给 relativeTo 就得给 y' });
  }

  checkGeom(item.x, `${path}.x`, 'x', errors);
  checkGeom(item.y, `${path}.y`, 'y', errors);
  checkGeom(item.width, `${path}.width`, 'width', errors, { positive: true });
  checkGeom(item.height, `${path}.height`, 'height', errors, { positive: true });
  checkGeom(item.rotation, `${path}.rotation`, 'rotation', errors);
  checkGeom(item.gap, `${path}.gap`, 'gap', errors);

  if (hasRelative) {
    checkRefSpec(item.relativeTo, `${path}.relativeTo`, 'relativeTo', errors);
    if (item.direction !== undefined && !(DIRECTIONS as readonly string[]).includes(String(item.direction))) {
      errors.push({
        path: `${path}.direction`,
        message: `direction 必须是 ${DIRECTIONS.join(' / ')} 之一，收到 ${JSON.stringify(item.direction)}`,
      });
    }
  } else if (item.direction !== undefined) {
    errors.push({
      path: `${path}.direction`,
      message: 'direction 只在给了 relativeTo 时才有意义 —— 请补上 relativeTo，或者删掉 direction',
    });
  }

  if (item.shape !== undefined && !(SHAPES as readonly string[]).includes(String(item.shape))) {
    errors.push({
      path: `${path}.shape`,
      message: `shape 必须是 ${SHAPES.join(' / ')} 之一，收到 ${JSON.stringify(item.shape)}`,
    });
  }

  // 文本是「内容」而不是「选项」：text / note 必须有，shape 可以不写但写了就不能是空白。
  if (type === 'text' || type === 'note') {
    if (item.text === undefined) {
      errors.push({
        path: `${path}.text`,
        code: 'EMPTY_TEXT',
        message: `${type} 元素必须有 text，而且不能是空白 —— 空文本的元素在画布上是个看不见的幽灵。`,
      });
    } else if (!isNonEmptyString(item.text)) {
      errors.push({
        path: `${path}.text`,
        code: 'EMPTY_TEXT',
        message: 'text 不能是空白字符串。要写内容就给一段真文字。',
      });
    }
  } else if (item.text !== undefined && !isNonEmptyString(item.text)) {
    errors.push({
      path: `${path}.text`,
      code: 'EMPTY_TEXT',
      message: 'text 是空白字符串 —— shape 想要一个没标签的方块，就把 text 字段整个省略掉；想要标签，就写点真内容。',
    });
  }

  if (item.z !== undefined && !isFiniteNumber(item.z)) {
    errors.push({ path: `${path}.z`, message: `z 必须是有限数字，收到 ${JSON.stringify(item.z)}` });
  }
}

function validate(args: unknown): ValidationResult<CreateElementsArgs> {
  if (!isRecord(args)) {
    return { ok: false, errors: [{ path: 'elements', message: '入参必须是一个对象，形如 {"elements":[...]}' }] };
  }
  const raw = args.elements;
  if (!Array.isArray(raw)) {
    return { ok: false, errors: [{ path: 'elements', message: 'elements 必须是数组，形如 [{"type":"shape","x":0,"y":0}]' }] };
  }
  if (raw.length === 0) {
    return { ok: false, errors: [{ path: 'elements', message: 'elements 不能是空数组 —— 至少给一个元素' }] };
  }
  if (raw.length > MAX_CREATE_ELEMENTS) {
    return {
      ok: false,
      errors: [
        {
          path: 'elements',
          code: 'LIMIT_EXCEEDED',
          message: `一次最多创建 ${MAX_CREATE_ELEMENTS} 个元素，收到 ${raw.length} 个。请拆成多次调用。`,
        },
      ],
    };
  }

  const errors: ValidationIssue[] = [];
  raw.forEach((item, i) => validateOne(item, `elements[${i}]`, errors));
  if (errors.length > 0) return { ok: false, errors };

  return { ok: true, value: { elements: raw as CreateElementSpec[] } };
}

/* --------------------------------------------------------- 模型视图 ---- */

const parameters: JsonSchema = {
  type: 'object',
  properties: {
    elements: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_CREATE_ELEMENTS,
      description:
        '要创建的元素，按数组顺序创建（z 也按这个顺序往后排）。同一个元素可以立刻被后面的元素用 ref 引用。',
      items: {
        type: 'object',
        properties: {
          ref: {
            type: 'string',
            description:
              '本批内的临时名字（比如 "start"）。只能被同一批里的 from / to / relativeTo 引用；跨调用无效，那时要用真实 id。',
          },
          type: { type: 'string', enum: [...ELEMENT_TYPES], description: '元素类型' },
          text: {
            type: 'string',
            description: 'text / note 必填且不能空白；shape 可选（当标签用）。connector 不要用这个字段，用 label。',
          },
          x: { type: 'number', description: `左上角横坐标（世界坐标，不是屏幕坐标）。和 relativeTo 二选一。范围 ±${COORD_LIMIT}。` },
          y: { type: 'number', description: '左上角纵坐标。和 relativeTo 二选一。' },
          width: { type: 'number', description: '宽（正数）。省略时按类型取默认值。' },
          height: { type: 'number', description: '高（正数）。省略时按类型取默认值。' },
          rotation: { type: 'number', description: '旋转角度（度），绕元素中心。默认 0。' },
          shape: { type: 'string', enum: [...SHAPES], description: 'type=shape 时的形状。默认 rect。' },
          relativeTo: {
            type: 'object',
            description:
              '相对某个元素定位：{"id":"画布上已有元素的 id"} 或 {"ref":"同一批里元素的 ref"}。' +
              '给了这个就不要再给 x / y，系统会按 direction + gap 算坐标。',
          },
          direction: {
            type: 'string',
            enum: [...DIRECTIONS],
            description: '相对方向。默认 below。inside 表示放到锚点内部（忽略 gap）。',
          },
          gap: { type: 'number', description: `相对定位的间距。默认 ${DEFAULT_RELATIVE_GAP}。` },
          from: { type: 'object', description: 'type=connector 时必填。{"id"} / {"ref"} / {"x","y"} 三选一。' },
          to: { type: 'object', description: 'type=connector 时必填。同上。' },
          routing: { type: 'string', enum: [...ROUTINGS], description: '连线走线方式。默认 straight。' },
          arrow: {
            type: 'string',
            description:
              '这条线有没有方向。end = 单箭头（默认，流程图/数据流用这个，表示「从 A 到 B」）/' +
              ' both = 两头都有箭头（双向关系）/' +
              ' none = 不画箭头（只表示「属于一起、有关联」：组织结构图、分类归属、思维导图分支）。',
            enum: [...ARROW_MODES],
          },
          label: { type: 'string', description: 'type=connector 的标签文字，比如流程图里分支线上的「是」。' },
          z: { type: 'number', description: '层级，越大越靠上。省略时自动排在现有元素之后。' },
        },
        required: ['type'],
      },
    },
  },
  required: ['elements'],
};

/* --------------------------------------------------------------- 工具 ---- */

export const createElementsTool: ToolDefinition<CreateElementsArgs, CreateElementsData> = {
  name: 'create_elements',
  title: '创建元素',
  description: [
    '在画布上创建新元素（文本 / 形状 / 便签 / 连线），一次最多 50 个。',
    '',
    '用法要点：',
    '1. 位置有两种给法，二选一：直接给 x / y（世界坐标），或者给 relativeTo + direction 交给系统算。',
    '   要说「在这个下面加一个」，就用 relativeTo —— 不要自己算坐标。',
    '2. 同一批里的元素用 ref 互相引用（连线、相对定位都行），不用等拿到真实 id。',
    '3. 想连到画布上已有的元素，用 {"id":"..."}；想连同批新建的，用 {"ref":"..."}。',
    '4. 连线用 from / to 指向元素本身，不要给连线写 x / y。',
    '',
    '返回每个新元素的真实 id 和 ref 的对应关系 —— 后续调用要引用它们时用真实 id。',
  ].join('\n'),
  parameters,
  risk: 'medium',
  /**
   * 不强制二次确认：整批创建是**一次 patch**，一键就能整批撤销，
   * 而且每建一个就弹窗会把「一句话生成流程图」这个核心体验毁掉。
   * 破坏性的 delete_elements 才是必须确认的那个。
   */
  requiresConfirmation: false,
  validate,
  async execute(args: CreateElementsArgs, ctx: ToolContext): Promise<ToolResult<CreateElementsData>> {
    try {
      const source: PatchSource = ctx.actor.startsWith('agent') ? 'agent' : 'user';
      const patch = ctx.canvas.createElements(args.elements, source);

      // patch 里的 add 顺序 == 输入顺序（store 保证），所以按下标就能把 ref 对回去。
      const added = patch.ops
        .filter((op): op is Extract<PatchOp, { kind: 'add' }> => op.kind === 'add')
        .map((op) => op.element);

      const created: CreatedElement[] = added.map((el, i) => {
        const ref = args.elements[i]?.ref;
        return ref === undefined
          ? { id: el.id, type: el.type, text: textOf(el) }
          : { ref, id: el.id, type: el.type, text: textOf(el) };
      });

      const named = created.map((c) => (c.ref === undefined ? c.id : `${c.ref} → ${c.id}`)).join('、');
      return ok({ created, count: created.length }, patch, `已创建 ${created.length} 个元素：${named}`);
    } catch (err) {
      // store 的结构校验（ref 解析不了、连线连到连线、id 撞车）在这里转成工具错误，
      // 错误码原样保留给模型，不压成笼统的 INTERNAL。
      return failFromError(err);
    }
  },
};
