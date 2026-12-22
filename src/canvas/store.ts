/* ============================================================================
 * CanvasStore —— 画布状态机的内存实现
 * ============================================================================
 * 契约见 src/types/canvas.ts 的 CanvasStoreApi。这个文件只做三件事：
 *   1. 结构校验（业务校验归工具层，见 docs/CONTRACT.md §2-③）
 *   2. 维护 doc 的不可变更新 + z 升序不变量
 *   3. 维护撤销栈 / 操作日志
 *
 * ⚠️ 两条必须守住的规矩：
 *   - 绝不原地修改 doc 或元素对象。每次写都是新对象 —— 旧快照必须一直有效，
 *     否则「撤销」和 React 的引用比较都会失效。
 *   - undo() 通过 applyPatch 回放，而 applyPatch 不记日志。
 *     它要是记了，undo 会把自己推回撤销栈 → 无限循环。
 * ========================================================================== */
import { resolveRemoteOps } from './conflict';
import { analyzeTreeHierarchy, commonTheme, diagramThemeById, themeStyle } from './diagram-themes';
import {
  CanvasStoreError,
  DEFAULT_RELATIVE_GAP,
  ELEMENT_SIZE_DEFAULTS,
  boundsIntersect,
  createEmptyDoc,
  getElementBounds,
  invertPatch,
  isConnector,
  resolveRelativePosition,
  type ActorId,
  type AnchorSide,
  type CanvasDoc,
  type CanvasElement,
  type CanvasPatch,
  type CanvasSnapshot,
  type CanvasStoreApi,
  type CanvasStoreErrorCode,
  type ConnectorElement,
  type ConnectorEndpoint,
  type CreateElementSpec,
  type ElementId,
  type ElementPatch,
  type ElementQuery,
  type ElementRefSpec,
  type ElementStyle,
  type ElementType,
  type EndpointSpec,
  type PatchOp,
  type PatchSource,
  type RelativeDirection,
  type ShapeElement,
  type UpdateElementSpec,
  type Viewport,
  SHAPE_KINDS,
  CONNECTOR_ROUTINGS,
} from '../types/canvas';
import { fitBoxToText } from './text-metrics';

/* ------------------------------------------------------------ 常量 ---- */

const DEFAULT_MAX_HISTORY = 200;
/** 操作日志的上限。比撤销栈长 —— 它是给人和 Agent 看的履历。 */
// 新格式 `patch-<实例>-<序号>`：多台机器各自从 1 数，光看序号两张画布的
// `patch-3` 是两件不同的事，撞在一起时协作端只能选择「丢掉一个」。
const PATCH_ID_PATTERN = /^patch-(?:([a-z0-9]+)-)?(\d+)$/u;

/** 从 `patch-12` 里取出 12。不是这个形状的返回 NaN（后面会被 filter 掉）。 */
function seqOfPatchId(patch: CanvasPatch): number {
  const match = PATCH_ID_PATTERN.exec(patch.id);
  return match === null ? Number.NaN : Number(match[2]);
}

const DEFAULT_MAX_LOG = 200;

/** 单次创建的硬上限 —— 这是安全网，不是业务规则。业务上限（50）归工具层。 */
const MAX_BATCH = 200;

const KNOWN_TYPES: ReadonlySet<string> = new Set<ElementType>(['text', 'shape', 'note', 'connector']);
const KNOWN_SHAPES: ReadonlySet<string> = new Set<string>(SHAPE_KINDS);
const KNOWN_ROUTING: ReadonlySet<string> = new Set(CONNECTOR_ROUTINGS);
const KNOWN_ANCHORS: ReadonlySet<string> = new Set<AnchorSide>(['auto', 'top', 'right', 'bottom', 'left']);
const KNOWN_DIRECTIONS: ReadonlySet<string> = new Set<RelativeDirection>([
  'below',
  'above',
  'right',
  'left',
  'inside',
]);

const ID_PREFIX: Record<ElementType, string> = { text: 't', shape: 's', note: 'n', connector: 'c' };

/**
 * 这个 store 实例的短标记，拼在元素 id 与 patch id 里。
 *
 * 为什么需要：两台机器同时开画布，各自都从 `s-1` 开始编号 —— 第二个人的
 * `s-1` 在别人的画布上已经名花有主，协作时要么被丢弃、要么覆盖别人的元素。
 * 加上实例标记之后，`s-k3f9-1` 在哪儿都不会撞。
 */
function instanceTag(random: () => number = Math.random): string {
  return Math.floor(random() * 0xffffff).toString(36).padStart(4, '0').slice(-4);
}
const TYPE_CN: Record<ElementType, string> = { text: '文本', shape: '图形', note: '便签', connector: '连线' };

/* ------------------------------------------------------------ 小工具 ---- */

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function fail(code: CanvasStoreErrorCode, message: string, details?: unknown): never {
  throw new CanvasStoreError(code, message, details);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const byZ = (a: CanvasElement, b: CanvasElement): number => {
  if (a.z !== b.z) return a.z - b.z;
  // z 相同的元素也要有【稳定】的先后：Array.prototype.sort 虽然是稳定排序，
  // 但一次撤销重放会改变数组里原来的先后（逆操作是按 op 顺序重新 add 的），
  // 两张 z 相同又重叠的卡片就会悄悄换位置 —— 用户看到的是「撤销了，画面却变了」。
  // 先按创建时间，再按 id 兜底（同一批创建的元素时间可能一模一样）。
  const byTime = (a.meta?.createdAt ?? '').localeCompare(b.meta?.createdAt ?? '');
  return byTime !== 0 ? byTime : a.id.localeCompare(b.id);
};

/** 归一化：确保 elements 有序、viewport 存在，且不动传进来的对象。 */
function normalizeDoc(input: CanvasDoc): CanvasDoc {
  return {
    ...input,
    elements: Array.isArray(input.elements) ? normalizeElements(input.elements) : [],
    viewport: isPlainObject(input.viewport)
      ? { x: input.viewport.x as number, y: input.viewport.y as number, zoom: input.viewport.zoom as number }
      : { x: 0, y: 0, zoom: 1 },
  };
}

/**
 * 加载文档时按 z 升序归一化，保留合法的连线走线方式（直线 / 圆角折线等），
 * 不再强行把 `elbow` 等折线抹成 `straight`，确保刷新前后走线一致。
 */
function normalizeElements(elements: readonly CanvasElement[]): CanvasElement[] {
  return [...elements].sort(byZ);
}

function describeTypes(elements: CanvasElement[]): string {
  const counts = new Map<ElementType, number>();
  for (const el of elements) counts.set(el.type, (counts.get(el.type) ?? 0) + 1);
  return [...counts.entries()].map(([type, n]) => `${n} 个${TYPE_CN[type]}`).join('、');
}

/* -------------------------------------------------------------- 工厂 ---- */

export interface CanvasStoreOptions {
  /** 初始文档。会浅克隆 + 按 z 归一化排序，不会改动传进来的对象。 */
  doc?: CanvasDoc;
  /** 初始操作者，默认 'user:local'。 */
  actor?: ActorId;
  /** 撤销栈上限，超出丢最旧的。默认 200。 */
  maxHistory?: number;
  /** 操作日志上限，默认 200。和撤销栈无关：pop 撤销栈不会动日志。 */
  maxLog?: number;
  /**
   * 从存储里恢复出来的操作日志。**只进日志，不进撤销栈** ——
   * 上次会话里那次改动早就撤不回去了，把它塞进撤销栈会让第一次点撤销
   * 撤掉一个用户根本不记得的操作。
   */
  log?: readonly CanvasPatch[];
}

export function createCanvasStore(options: CanvasStoreOptions = {}): CanvasStoreApi {
  const now = (): string => new Date().toISOString();

  let doc: CanvasDoc = normalizeDoc(options.doc ?? createEmptyDoc());
  let index = new Map<ElementId, CanvasElement>(doc.elements.map((el) => [el.id, el]));
  let selection: ElementId[] = [];
  let actor: ActorId = options.actor ?? 'user:local';
  // Agent 的署名。它不由 store 的使用者指定 —— Agent 只有一个，而人可以有多个。
  const AGENT_ACTOR: ActorId = 'agent:local';
  const history: CanvasPatch[] = [];
  /**
   * 重做栈：撤销把「退回去的那一笔」放这儿，重做再把它推回撤销栈。
   * **任何新的改动都要把它清空** —— 撤销之后又画了个新框，那条老路就走
   * 不回去了，留着只会让「重做」把三分钟前的东西又贴回来。
   */
  let redoStack: CanvasPatch[] = [];
  const maxHistory = Math.max(1, options.maxHistory ?? DEFAULT_MAX_HISTORY);
  const log: CanvasPatch[] = [...(options.log ?? [])];
  const maxLog = Math.max(1, options.maxLog ?? DEFAULT_MAX_LOG);
  if (log.length > maxLog) log.splice(0, log.length - maxLog);
  let idSeq = 0;
  const tag = instanceTag();
  // 编号要接着恢复回来的日志往下走。界面的「操作日志」拿 patch.id 当 React key，
  // 刷新之后从 1 重新数，就会和上次存下来的那条撞名 —— React 会报 duplicate key，
  // 而且真的可能少渲染一条。不合规的 id（人手改过）跳过不参与计算。
  let patchSeq = Math.max(0, ...log.map(seqOfPatchId).filter(Number.isFinite));

  const listeners = new Set<() => void>();
  const patchListeners = new Set<(patch: CanvasPatch) => void>();
  let snapshot: CanvasSnapshot = { doc, selection: [], actor };

  /**
   * 通知订阅者，并把快照换成新对象。
   *
   * 快照必须在这里【一次性重建并缓存】。要是 getSnapshot() 每次调用现造一个对象，
   * useSyncExternalStore 会以为状态一直在变 → 无限重渲染 → 白屏。
   *
   * 监听器抛错只吞掉，不往上抛：调用方此时状态早就改完了，通知只是善后。
   * UI 的一个 bug 不该把 Agent 的写入（及其撤销记录）一起带走。
   */
  function refresh(): void {
    snapshot = { doc, selection: [...selection], actor };
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // 见上：通知失败不影响已经落地的状态改动。
      }
    }
  }

  /**
   * 切项目：整张换掉，撤销栈清零。
   *
   * 为什么必须有这一条而不是「先全删再全加」：那样会写出几百个 op，
   * 每一条都要过校验、记日志；而且用户按一次撤销，会看到画布变回上一个项目
   * 的一部分 —— 撤到一半的混合状态，比不能撤销更糟。
   */
  function replaceDoc(next: CanvasDoc, nextLog: readonly CanvasPatch[] = []): void {
    const normalized = normalizeDoc(next);
    history.length = 0;
    redoStack.length = 0;
    log.length = 0;
    log.push(...nextLog.slice(-maxLog));
    patchSeq = Math.max(0, ...log.map(seqOfPatchId).filter(Number.isFinite));
    selection = [];
    setDoc(normalized);
  }

  /**
   * 改文档标题（项目改名用）。
   *
   * 标题不是画布内容：不进撤销栈、不产生 patch —— 否则「改个名字」会变成
   * 一步可以撤销的操作，用户在 Agent 那边点撤销，退掉的是名字，很费解。
   * 但它要落盘，所以走 `setDoc`（订阅者会重渲染 + 自动保存）。
   */
  function setDocTitle(title: string): void {
    const next = title.trim();
    if (next === '' || next === doc.title) return;
    setDoc({ ...doc, title: next, updatedAt: now() });
  }

  function setInitialDiagramTheme(id: string): void {
    if (doc.elements.length || !diagramThemeById(id) || id === doc.initialDiagramTheme) return;
    setDoc({ ...doc, initialDiagramTheme: id, updatedAt: now() });
  }

  function setDoc(next: CanvasDoc): void {
    doc = next;
    index = new Map(next.elements.map((el) => [el.id, el]));
    refresh();
  }

  function commitElements(elements: CanvasElement[]): void {
    setDoc({ ...doc, elements, updatedAt: now() });
  }

  function maxZ(): number {
    return doc.elements.reduce((m, el) => Math.max(m, el.z), -1);
  }

  function nextId(type: ElementType, taken: Set<string>): ElementId {
    for (let guard = 0; guard < 1_000_000; guard += 1) {
      idSeq += 1;
      const id = `${ID_PREFIX[type]}-${tag}-${idSeq}`;
      if (!index.has(id) && !taken.has(id)) return id;
    }
    return fail('DUPLICATE_ID', '无法生成不重复的元素 id');
  }

  /**
   * 署名跟着 `source` 走，不是「画布的主人是谁」。
   *
   * `source` 早就把「谁干的」分开了（用户 / Agent / 系统），但 `actor` 一直直接取
   * store 那一个 —— 于是 Agent 改的每一条都签着正在看画布的那个人的名字，
   * 「哪几条是 Agent 干的」在界面上永远看不出来。
   */
  function actorFor(source: PatchSource): ActorId {
    if (source === 'agent') return AGENT_ACTOR;
    if (source === 'system') return 'system';
    return actor;
  }

  function makePatch(
    ops: PatchOp[],
    source: PatchSource,
    toolCallId: string | undefined,
    summary: string,
    toolName?: string,
  ): CanvasPatch {
    patchSeq += 1;
    return {
      id: `patch-${tag}-${patchSeq}`,
      ops,
      source,
      actor: actorFor(source),
      toolCallId,
      ...(toolName === undefined ? {} : { toolName }),
      summary,
      createdAt: now(),
    };
  }

  /**
   * 撤销栈和操作日志是两件事，别混在一个数组里。
   *
   * 撤销栈是「还能退回去几步」，pop 掉就没了 —— 这是它的本分。
   * 操作日志是「这画布上发生过什么」，**只增不减**，撤销本身也要留一条。
   * 混用会出一个很怪的现象：点一次撤销，日志里那次改动跟着蒸发，
   * 界面显示「还没有改动」。用户动了两次手，日志却说无事发生。
   */
  function record(patch: CanvasPatch): void {
    redoStack = [];
    history.push(patch);
    if (history.length > maxHistory) history.splice(0, history.length - maxHistory);
    appendLog(patch);
  }

  /** 只写日志、不进撤销栈。撤销回放走这里 —— 它不该再被撤销一次。 */
  function appendLog(patch: CanvasPatch): void {
    // 日志里出现过比当前计数器更大的序号，就把计数器推到它之后。
    // 这条不只是为了「好看」：远端来的 patch 也叫 patch-7，本机接着发
    // patch-7 的话，对方会当成自己的回声丢掉 —— 那一笔改动就此消失。
    const seq = seqOfPatchId(patch);
    if (Number.isFinite(seq) && seq > patchSeq) patchSeq = seq;
    log.push(patch);
    if (log.length > maxLog) log.splice(0, log.length - maxLog);
    for (const listener of [...patchListeners]) {
      try {
        listener(patch);
      } catch {
        // 见 refresh：通知失败不影响已经落地的状态改动。
      }
    }
  }

  /** 只校验、不改写调用处的类型。
   *
   *  `isPlainObject` 是类型谓词（`v is Record<string, unknown>`），会把 `T` 收窄成
   *  `T & Record<string, unknown>`。对联合类型（EndpointSpec / ElementQuery）来说，
   *  这会让 `'x' in spec` 这类收窄退化成 `Record<'x', unknown>` 的交叉，
   *  属性推断全糊 —— tsc 因此报了 6 个错。需要「只校验、别动类型」的地方用这个。
   */
  function assertPlainObject(v: unknown, what: string): void {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      fail('VALIDATION_FAILED', `${what} 必须是对象`);
    }
  }

  function normalizeStyle(style: unknown): ElementStyle {
    if (style === undefined || style === null) return {};
    if (!isPlainObject(style)) fail('VALIDATION_FAILED', 'style 必须是对象');
    return { ...(style as ElementStyle) };
  }

  /* ------------------------------------------------ 端点 / 引用解析 ---- */

  type ElementLookup = (id: ElementId) => CanvasElement | undefined;

  /** 把 { ref } | { id } 解析成一个真实存在的元素。 */
  function resolveRefSpec(
    spec: ElementRefSpec,
    refs: Map<string, ElementId>,
    lookup: ElementLookup,
    field: string,
  ): CanvasElement {
    if (!isPlainObject(spec)) fail('VALIDATION_FAILED', `${field} 必须是 { id } 或 { ref }`);
    let elementId: ElementId;
    if ('ref' in spec) {
      if (typeof spec.ref !== 'string' || spec.ref === '') {
        fail('VALIDATION_FAILED', `${field}.ref 必须是非空字符串`);
      }
      const resolved = refs.get(spec.ref);
      if (resolved === undefined) {
        fail('UNRESOLVED_REF', `${field} 引用了本批不存在的 ref「${spec.ref}」`, { ref: spec.ref });
      }
      elementId = resolved;
    } else {
      if (typeof spec.id !== 'string' || spec.id === '') fail('VALIDATION_FAILED', `${field} 缺少 id`);
      elementId = spec.id;
    }
    const el = lookup(elementId);
    if (!el) fail('ELEMENT_NOT_FOUND', `${field} 指向的元素不存在：${elementId}`, { elementId });
    return el;
  }

  /** 解析 createElements 里的连线端点。 */
  function resolveNewEndpoint(
    spec: EndpointSpec | undefined,
    field: 'from' | 'to',
    refs: Map<string, ElementId>,
    lookup: ElementLookup,
  ): ConnectorEndpoint {
    if (spec === undefined) fail('VALIDATION_FAILED', `连线必须有 ${field} 端点`);
    assertPlainObject(spec, `${field} 端点`);
    // 用 `in` 收窄时只能查一个字段：TS 对 `'x' in spec || 'y' in spec` 会把不含该属性的
    // 联合成员补成 `Record<'y', unknown>`，之后 spec.x 就不再被认成 number。
    if ('x' in spec) {
      if (!isFiniteNumber(spec.x) || !isFiniteNumber(spec.y)) {
        fail('VALIDATION_FAILED', `${field} 的自由端点需要有限的 x / y`, { spec });
      }
      return { kind: 'point', x: spec.x, y: spec.y };
    }
    if ('y' in spec) {
      // 只给 y 不给 x：形状不对。给一句说人话的错，别掉到「必须有 id 或 ref」上去。
      fail('VALIDATION_FAILED', `${field} 的自由端点必须同时给 x 和 y`, { spec });
    }
    const anchor = (spec.anchor ?? 'auto') as AnchorSide;
    if (!KNOWN_ANCHORS.has(anchor)) {
      fail('VALIDATION_FAILED', `${field}.anchor 不认识：${JSON.stringify(spec.anchor)}`);
    }
    let elementId: ElementId;
    // 给模型看的称呼。模型只知道它发过来的 ref，不认识我们生成的 c-1；
    // 错误信息里直接写「c-1」它接不上话，所以 ref 情况下把两个都报出来。
    let label: string;
    if ('ref' in spec) {
      if (typeof spec.ref !== 'string' || spec.ref === '') {
        fail('VALIDATION_FAILED', `${field}.ref 必须是非空字符串`);
      }
      const resolved = refs.get(spec.ref);
      if (resolved === undefined) {
        fail('UNRESOLVED_REF', `${field} 引用了本批不存在的 ref「${spec.ref}」`, { ref: spec.ref });
      }
      elementId = resolved;
      label = `${spec.ref}（本批新建，真实 id ${resolved}）`;
    } else {
      if (typeof spec.id !== 'string' || spec.id === '') fail('VALIDATION_FAILED', `${field} 缺少 id`);
      elementId = spec.id;
      label = elementId;
    }
    const target = lookup(elementId);
    if (!target) fail('ELEMENT_NOT_FOUND', `${field} 指向的元素不存在：${label}`, { elementId });
    if (isConnector(target)) {
      fail('CYCLE_DETECTED', `${field} 指向了连线「${label}」—— 连线不能连到另一条连线上`, { elementId });
    }
    return { kind: 'element', elementId, anchor };
  }

  /** 校验 updateElements 传进来的端点值（已经是 ConnectorEndpoint 形状）。 */
  function validateEndpointValue(ep: unknown, field: string, selfId: ElementId): ConnectorEndpoint {
    if (!isPlainObject(ep)) fail('VALIDATION_FAILED', `${field} 必须是端点对象`);
    if (ep.kind === 'point') {
      if (!isFiniteNumber(ep.x) || !isFiniteNumber(ep.y)) {
        fail('VALIDATION_FAILED', `${field} 的自由端点需要有限的 x / y`);
      }
      return { kind: 'point', x: ep.x, y: ep.y };
    }
    if (ep.kind !== 'element') {
      fail('VALIDATION_FAILED', `${field}.kind 必须是 'element' 或 'point'`);
    }
    if (typeof ep.elementId !== 'string' || ep.elementId === '') {
      fail('VALIDATION_FAILED', `${field}.elementId 必须是非空字符串`);
    }
    if (ep.elementId === selfId) fail('VALIDATION_FAILED', `${field} 不能指向连线自己`);
    const anchor = (ep.anchor ?? 'auto') as AnchorSide;
    if (!KNOWN_ANCHORS.has(anchor)) {
      fail('VALIDATION_FAILED', `${field}.anchor 不认识：${JSON.stringify(ep.anchor)}`);
    }
    const target = index.get(ep.elementId);
    if (!target) fail('ELEMENT_NOT_FOUND', `${field} 指向的元素不存在：${ep.elementId}`);
    if (isConnector(target)) {
      fail('CYCLE_DETECTED', `${field} 指向了连线「${ep.elementId}」—— 连线不能连到另一条连线上`);
    }
    return { kind: 'element', elementId: ep.elementId, anchor };
  }

  /* ---------------------------------------------------------- 创建 ---- */

  function createElements(
    specs: CreateElementSpec[],
    source: PatchSource = 'user',
    toolCallId?: string,
    toolName?: string,
  ): CanvasPatch {
    if (!Array.isArray(specs) || specs.length === 0) {
      fail('VALIDATION_FAILED', 'createElements 需要至少一个元素 spec');
    }
    if (specs.length > MAX_BATCH) {
      fail('VALIDATION_FAILED', `一次最多创建 ${MAX_BATCH} 个元素，收到 ${specs.length} 个（业务上限 50 由工具层把关）`);
    }

    const ts = now();
    const taken = new Set<string>();
    const refs = new Map<string, ElementId>();
    const created: CanvasElement[] = [];
    let nextZ = maxZ() + 1;

    const lookup: ElementLookup = (id) => index.get(id) ?? created.find((el) => el.id === id);

    for (const spec of specs) {
      if (!isPlainObject(spec)) fail('VALIDATION_FAILED', '元素 spec 必须是对象');
      const rawType = spec.type;
      if (typeof rawType !== 'string' || !KNOWN_TYPES.has(rawType)) {
        fail('VALIDATION_FAILED', `未知元素类型：${JSON.stringify(rawType)}`, { spec });
      }
      const type = rawType as ElementType;

      if (spec.ref !== undefined) {
        if (typeof spec.ref !== 'string' || spec.ref === '') fail('VALIDATION_FAILED', 'ref 必须是非空字符串');
        if (refs.has(spec.ref)) fail('DUPLICATE_ID', `同一批里 ref 重复：「${spec.ref}」`, { ref: spec.ref });
      }

      const id = nextId(type, taken);
      taken.add(id);
      if (spec.ref !== undefined) refs.set(spec.ref, id);

      let z: number;
      if (spec.z === undefined) {
        z = nextZ;
        nextZ += 1;
      } else {
        if (!isFiniteNumber(spec.z)) fail('VALIDATION_FAILED', `z 必须是有限数，收到 ${String(spec.z)}`);
        z = spec.z;
        nextZ = Math.max(nextZ, z + 1);
      }

      const meta = { createdAt: ts, updatedAt: ts, createdBy: actor, updatedBy: actor };
      const style = normalizeStyle(spec.style);

      if (type === 'connector') {
        const from = resolveNewEndpoint(spec.from, 'from', refs, lookup);
        const to = resolveNewEndpoint(spec.to, 'to', refs, lookup);
        const routing = (spec.routing ?? 'straight') as ConnectorElement['routing'];
        if (!KNOWN_ROUTING.has(routing)) {
          fail('VALIDATION_FAILED', `未知 routing：${JSON.stringify(spec.routing)}`);
        }
        const label = spec.label ?? '';
        if (typeof label !== 'string') fail('VALIDATION_FAILED', 'label 必须是字符串');
        created.push({ id, type: 'connector', z, style, meta, from, to, routing, label });
        continue;
      }

      /* ---- 有几何的元素 ---- */
      const defaults = ELEMENT_SIZE_DEFAULTS[type];
      const requestedWidth = spec.width ?? defaults.width;
      const requestedHeight = spec.height ?? defaults.height;
      // 先校验调用方给的数，再谈「装不装得下」—— 宽高是 0 是入参错误，
      // 不是「字太多」，这两种情况不能混成一条消息。
      if (!isFiniteNumber(requestedWidth) || requestedWidth <= 0) {
        fail('VALIDATION_FAILED', `width 必须是正数，收到 ${String(spec.width)}`, { spec });
      }
      if (!isFiniteNumber(requestedHeight) || requestedHeight <= 0) {
        fail('VALIDATION_FAILED', `height 必须是正数，收到 ${String(spec.height)}`, { spec });
      }
      // 文字装不下就把框撑开（只放大不缩小）：模型和人都会写「收集数据」
      // 却给 70 宽的框，字从框里溢出来比框大一圈难看多了。
      const fitted = fitBoxToText(
        { width: requestedWidth, height: requestedHeight },
        typeof spec.text === 'string' ? spec.text : undefined,
        spec.style?.fontSize,
      );
      const width = fitted.width;
      const height = fitted.height;
      const rotation = spec.rotation ?? 0;
      if (!isFiniteNumber(rotation)) fail('VALIDATION_FAILED', `rotation 必须是有限数，收到 ${String(spec.rotation)}`);

      let x = spec.x ?? 0;
      let y = spec.y ?? 0;

      if (spec.relativeTo !== undefined) {
        // 给了 relativeTo 就以它为准，spec 里的 x / y 被忽略。
        const anchorEl = resolveRefSpec(spec.relativeTo, refs, lookup, 'relativeTo');
        if (isConnector(anchorEl)) {
          fail('VALIDATION_FAILED', 'relativeTo 不能指向连线 —— 连线的位置是派生值，请指向它两端的节点', {
            id: anchorEl.id,
          });
        }
        const direction = (spec.direction ?? 'below') as RelativeDirection;
        if (!KNOWN_DIRECTIONS.has(direction)) {
          fail('VALIDATION_FAILED', `未知 direction：${JSON.stringify(spec.direction)}`);
        }
        const gap = spec.gap ?? DEFAULT_RELATIVE_GAP;
        if (!isFiniteNumber(gap) || gap < 0) {
          fail('VALIDATION_FAILED', `gap 必须是非负数，收到 ${String(spec.gap)}`);
        }
        // 布局算法住在契约层（canvas.ts 的纯函数），store 只负责编排。
        const pos = resolveRelativePosition(getElementBounds(anchorEl), { width, height }, direction, gap);
        x = pos.x;
        y = pos.y;
      } else {
        if (!isFiniteNumber(x)) fail('VALIDATION_FAILED', `x 必须是有限数，收到 ${String(spec.x)}`, { spec });
        if (!isFiniteNumber(y)) fail('VALIDATION_FAILED', `y 必须是有限数，收到 ${String(spec.y)}`, { spec });
      }

      const text = spec.text ?? '';
      if (typeof text !== 'string') fail('VALIDATION_FAILED', 'text 必须是字符串');

      let linkProjectId: string | undefined;
      if (spec.linkProjectId !== undefined) {
        if (typeof spec.linkProjectId !== 'string') {
          fail('VALIDATION_FAILED', 'linkProjectId 必须是字符串');
        }
        const trimmed = spec.linkProjectId.trim();
        if (trimmed !== '') linkProjectId = trimmed;
      }
      const linkField = linkProjectId === undefined ? {} : { linkProjectId };

      if (type === 'shape') {
        const shape = (spec.shape ?? 'rect') as ShapeElement['shape'];
        if (!KNOWN_SHAPES.has(shape)) fail('VALIDATION_FAILED', `未知 shape：${JSON.stringify(spec.shape)}`);
        created.push({ id, type: 'shape', z, style, meta, shape, x, y, width, height, rotation, text, ...linkField });
      } else if (type === 'text') {
        created.push({ id, type: 'text', z, style, meta, x, y, width, height, rotation, text, ...linkField });
      } else {
        created.push({ id, type: 'note', z, style, meta, x, y, width, height, rotation, text, ...linkField });
      }
    }

    // 全部校验通过，才一次性提交 —— 失败就整批回滚，不留半成品。
    // 仅整张图使用同一主题时，新元素继承主题。显式设置的外观优先。
    const theme = doc.elements.length ? commonTheme(doc.elements) : diagramThemeById(doc.initialDiagramTheme);
    if (theme) {
      const graph = analyzeTreeHierarchy([...doc.elements, ...created]);
      for (const el of created) {
        const inherited = themeStyle(el, theme, graph);
        if (el.style.fill && !el.style.color) delete inherited.color;
        el.style = { ...inherited, ...el.style };
      }
    }
    const ops: PatchOp[] = created.map((element) => ({ kind: 'add', element }));
    commitElements([...doc.elements, ...created].sort(byZ));
    const patch = makePatch(ops, source, toolCallId, `创建 ${created.length} 个元素：${describeTypes(created)}`, toolName);
    record(patch);
    return patch;
  }

  /* ---------------------------------------------------------- 更新 ---- */

  function applyPatchToElement(before: CanvasElement, rawPatch: ElementPatch): CanvasElement {
    if (!isPlainObject(rawPatch)) fail('VALIDATION_FAILED', 'update 的 patch 必须是对象');
    const p = rawPatch;
    const meta = { ...before.meta, updatedAt: now(), updatedBy: actor };

    if (before.type === 'connector') {
      const next: ConnectorElement = { ...before, meta };
      // 几何字段对连线毫无意义 —— 显式传了就拒绝，不静默忽略。
      for (const key of ['x', 'y', 'width', 'height', 'rotation', 'text', 'shape', 'linkProjectId']) {
        if (p[key] !== undefined) fail('VALIDATION_FAILED', `连线没有 ${key} 字段`);
      }
      if (p.from !== undefined) next.from = validateEndpointValue(p.from, 'from', before.id);
      if (p.to !== undefined) next.to = validateEndpointValue(p.to, 'to', before.id);
      if (p.routing !== undefined) {
        if (typeof p.routing !== 'string' || !KNOWN_ROUTING.has(p.routing)) {
          fail('VALIDATION_FAILED', `未知 routing：${JSON.stringify(p.routing)}`);
        }
        next.routing = p.routing as ConnectorElement['routing'];
      }
      if (p.label !== undefined) {
        if (typeof p.label !== 'string') fail('VALIDATION_FAILED', 'label 必须是字符串');
        next.label = p.label;
      }
      if (p.z !== undefined) {
        if (!isFiniteNumber(p.z)) fail('VALIDATION_FAILED', 'z 必须是有限数');
        next.z = p.z;
      }
      if (p.style !== undefined) next.style = normalizeStyle(p.style);
      return next;
    }

    /* ---- 有几何的元素 ---- */
    for (const key of ['from', 'to', 'routing', 'label']) {
      if (p[key] !== undefined) fail('VALIDATION_FAILED', `几何元素没有 ${key} 字段`);
    }

    const geom = { x: before.x, y: before.y, width: before.width, height: before.height, rotation: before.rotation };
    let text = before.text;
    let z = before.z;
    let style = before.style;
    let shape: ShapeElement['shape'] | undefined = before.type === 'shape' ? before.shape : undefined;
    let linkProjectId = before.linkProjectId;

    for (const key of ['x', 'y', 'rotation'] as const) {
      const v = p[key];
      if (v === undefined) continue;
      if (!isFiniteNumber(v)) fail('VALIDATION_FAILED', `${key} 必须是有限数，收到 ${String(v)}`);
      geom[key] = v;
    }
    for (const key of ['width', 'height'] as const) {
      const v = p[key];
      if (v === undefined) continue;
      if (!isFiniteNumber(v) || v <= 0) fail('VALIDATION_FAILED', `${key} 必须是正数，收到 ${String(v)}`);
      geom[key] = v;
    }
    if (p.text !== undefined) {
      if (typeof p.text !== 'string') fail('VALIDATION_FAILED', 'text 必须是字符串');
      text = p.text;
    }
    if (p.z !== undefined) {
      if (!isFiniteNumber(p.z)) fail('VALIDATION_FAILED', 'z 必须是有限数');
      z = p.z;
    }
    if (p.style !== undefined) style = normalizeStyle(p.style);
    if (p.shape !== undefined) {
      if (before.type !== 'shape') fail('VALIDATION_FAILED', '只有 shape 元素有 shape 字段');
      if (typeof p.shape !== 'string' || !KNOWN_SHAPES.has(p.shape)) {
        fail('VALIDATION_FAILED', `未知 shape：${JSON.stringify(p.shape)}`);
      }
      shape = p.shape as ShapeElement['shape'];
    }
    if (p.linkProjectId !== undefined) {
      if (p.linkProjectId === null) {
        linkProjectId = undefined;
      } else if (typeof p.linkProjectId === 'string') {
        const trimmed = p.linkProjectId.trim();
        linkProjectId = trimmed === '' ? undefined : trimmed;
      } else {
        fail('VALIDATION_FAILED', 'linkProjectId 必须是字符串或 null');
      }
    }

    const base = {
      id: before.id,
      z,
      style,
      meta,
      ...geom,
      text,
      ...(linkProjectId === undefined ? {} : { linkProjectId }),
    };
    if (before.type === 'shape') return { ...base, type: 'shape', shape: shape ?? 'rect' };
    if (before.type === 'text') return { ...base, type: 'text' };
    return { ...base, type: 'note' };
  }

  function updateElements(
    specs: UpdateElementSpec[],
    source: PatchSource = 'user',
    toolCallId?: string,
    toolName?: string,
  ): CanvasPatch {
    if (!Array.isArray(specs) || specs.length === 0) {
      fail('VALIDATION_FAILED', 'updateElements 需要至少一个 spec');
    }
    if (specs.length > MAX_BATCH) {
      fail('VALIDATION_FAILED', `一次最多更新 ${MAX_BATCH} 个元素，收到 ${specs.length} 个`);
    }

    const ops: PatchOp[] = [];
    const next: CanvasElement[] = [];
    const touched = new Set<ElementId>();

    for (const spec of specs) {
      if (!isPlainObject(spec)) fail('VALIDATION_FAILED', 'update spec 必须是对象');
      if (typeof spec.id !== 'string' || spec.id === '') fail('VALIDATION_FAILED', 'update spec 缺少 id');
      const before = index.get(spec.id);
      if (!before) fail('ELEMENT_NOT_FOUND', `要更新的元素不存在：${spec.id}`, { id: spec.id });
      if (touched.has(spec.id)) fail('DUPLICATE_ID', `同一个元素在批里被更新了两次：${spec.id}`);
      touched.add(spec.id);

      const after = applyPatchToElement(before, spec.patch);
      ops.push({ kind: 'update', before, after });
      next.push(after);
    }

    const replaced = new Map(next.map((el) => [el.id, el]));
    commitElements(doc.elements.map((el) => replaced.get(el.id) ?? el));
    const patch = makePatch(ops, source, toolCallId, `更新 ${next.length} 个元素：${describeTypes(next)}`, toolName);
    record(patch);
    return patch;
  }

  /* ---------------------------------------------------------- 删除 ---- */

  function deleteElements(
    ids: ElementId[],
    source: PatchSource = 'user',
    toolCallId?: string,
    toolName?: string,
  ): CanvasPatch {
    if (!Array.isArray(ids) || ids.length === 0) fail('VALIDATION_FAILED', 'deleteElements 需要至少一个 id');

    const targets = new Set<ElementId>();
    for (const id of ids) {
      if (typeof id !== 'string' || id === '') fail('VALIDATION_FAILED', 'id 必须是非空字符串');
      if (!index.has(id)) fail('ELEMENT_NOT_FOUND', `要删除的元素不存在：${id}`, { id });
      targets.add(id);
    }

    // 级联：挂在这些元素上的连线一起删。
    // 否则会留下指向虚空的线 —— endpointPoint() 对找不到的目标静默返回 (0,0)，
    // 画面上就是一条飞到左上角、还不报错的鬼影线。
    const doomed = new Set(targets);
    for (const el of doc.elements) {
      if (!isConnector(el)) continue;
      const a = el.from.kind === 'element' ? el.from.elementId : undefined;
      const b = el.to.kind === 'element' ? el.to.elementId : undefined;
      if ((a !== undefined && targets.has(a)) || (b !== undefined && targets.has(b))) doomed.add(el.id);
    }

    const removed = doc.elements.filter((el) => doomed.has(el.id));
    const ops: PatchOp[] = removed.map((element) => ({ kind: 'remove', element }));
    // 先清掉被删元素的选中态，再触发 commitElements → refresh()，
    // 保证 React 快照里不会残留已删除元素的幽灵选中 ID。
    selection = selection.filter((id) => !doomed.has(id));
    commitElements(doc.elements.filter((el) => !doomed.has(el.id)));

    const cascaded = removed.length - targets.size;
    const suffix = cascaded > 0 ? `（含 ${cascaded} 个级联删除的连线）` : '';
    const patch = makePatch(
      ops,
      source,
      toolCallId,
      `删除 ${removed.length} 个元素：${describeTypes(removed)}${suffix}`,
      toolName,
    );
    record(patch);
    return patch;
  }

  /* -------------------------------------------------- 原语：应用 patch ---- */

  function applyOps(ops: PatchOp[]): void {
    // 用 Map 批量合并增删改，循环结束后再统一排一次 z 序，
    // 避免导入/快照/大批量撤销时的 O(N² log N) 拷贝排序卡顿。
    const map = new Map<ElementId, CanvasElement>(index);
    let changed = false;

    for (const op of ops) {
      if (op.kind === 'add') {
        if (map.has(op.element.id)) {
          fail('DUPLICATE_ID', `要添加的元素 id 已存在：${op.element.id}`, { id: op.element.id });
        }
        map.set(op.element.id, op.element);
        changed = true;
      } else if (op.kind === 'remove') {
        // 幂等：删一个已经不在的元素不算错 —— 撤销要能容错。
        if (map.delete(op.element.id)) {
          changed = true;
        }
      } else {
        if (!map.has(op.after.id)) {
          fail('ELEMENT_NOT_FOUND', `要更新的元素不存在：${op.after.id}`, { id: op.after.id });
        }
        map.set(op.after.id, op.after);
        changed = true;
      }
    }

    if (changed) commitElements([...map.values()].sort(byZ));
  }

  function applyPatch(patch: CanvasPatch): void {
    if (!isPlainObject(patch) || !Array.isArray(patch.ops)) {
      fail('VALIDATION_FAILED', 'applyPatch 需要一个带 ops 数组的 patch', { patch });
    }
    applyOps(patch.ops);
  }

  /**
   * 应用一个【自己产生】的 patch：和 applyPatch 的区别是它会进撤销栈和操作日志。
   *
   * 为什么需要它：批量导入那种「一次换掉整张画布」的操作，如果走底层 applyPatch，
   * 界面上承诺的「不想要了就按撤销」是假的 —— 按下去什么都不会发生，
   * 而且日志里也查不到这次导入，用户会觉得画布是被什么东西吞掉了。
   */
  function applyUserPatch(patch: CanvasPatch): void {
    if (!isPlainObject(patch) || !Array.isArray(patch.ops)) {
      fail('VALIDATION_FAILED', 'applyUserPatch 需要一个带 ops 数组的 patch', { patch });
    }
    applyOps(patch.ops);
    record(patch);
  }

  /**
   * @param options.force 跳过硬碰硬的时间比较，整条照单全收。
   *   房间快照要用它 —— 快照代表「房间里的真相」，它的时间戳可能比本机
   *   正在画的东西旧，但那时候用户刚进房间，本来就该以房间为准。
   */
  function applyRemotePatch(patch: CanvasPatch, options: { force?: boolean } = {}): void {
    if (!isPlainObject(patch) || !Array.isArray(patch.ops)) {
      fail('VALIDATION_FAILED', 'applyRemotePatch 需要一个带 ops 数组的 patch', { patch });
    }
    // 元素级的「最后写入者胜」：两个人同时拖同一个框时只应用时间更新的那一版，
    // 另一版悄悄丢掉 —— 不然画面抖一下，用户会以为自己的拖动没生效。
    const { ops, skipped } = resolveRemoteOps(doc.elements, patch.ops, options);
    if (ops.length === 0 && skipped > 0) return;
    applyOps(ops);
    // 进日志、不进撤销栈：别人做的事我这边看得见，但按撤销退不回去。
    // 这一点和 undo() 正好相反（撤销进日志、不进撤销栈）。
    // 只记真正生效的那些 op —— 日志里写着「同步了 5 个元素」而实际只变了 1 个，
    // 事后排查会一头雾水。
    appendLog(ops.length === patch.ops.length ? patch : { ...patch, ops });
  }

  function undo(): CanvasPatch | null {
    const last = history.pop();
    if (!last) return null;
    const inverse = invertPatch(last);
    // 走 applyOps 而不是 applyPatch 的公开语义 —— 这次回放【不进撤销栈】
    // （不然撤销本身能被撤销，按两下就原地打转）。
    // 但日志要留痕：撤销也是一次改动。
    applyOps(inverse.ops);
    appendLog(inverse);
    redoStack.push(last);
    return inverse;
  }

  /**
   * 重做：把刚撤销的那一笔原样放回去。
   * 它自己也是一次改动 —— 进撤销栈（不然重做之后撤销键就没反应了），
   * 也进日志（让「改了什么」对得上）。但**不再产生重做项**，否则
   * 撤销/重做按两下就开始原地打转。
   */
  function redo(): CanvasPatch | null {
    const patch = redoStack.pop();
    if (!patch) return null;
    applyOps(patch.ops);
    // 重做要**换一个新 id**：老 id 早就广播过了，协作端会当成回声丢掉，
    // 日志里也会出现两条同 id 的记录（事后对不上账）。
    const fresh: CanvasPatch = { ...patch, id: `patch-${tag}-${(patchSeq += 1)}` };
    history.push(fresh);
    if (history.length > maxHistory) history.splice(0, history.length - maxHistory);
    appendLog(fresh);
    return fresh;
  }

  /* ------------------------------------------------------------ 查询 ---- */

  function queryElements(query: ElementQuery): CanvasElement[] {
    assertPlainObject(query, 'query');
    const lookup: ElementLookup = (id) => index.get(id);
    let out = doc.elements;

    if (query.ids) {
      const set = new Set(query.ids);
      out = out.filter((el) => set.has(el.id));
    }
    if (query.types) {
      const set = new Set<ElementType>(query.types);
      out = out.filter((el) => set.has(el.type));
    }
    if (typeof query.keyword === 'string' && query.keyword !== '') {
      // 关键词检索是 P0 的检索入口：大小写不敏感的子串匹配，匹配 text / label / id。
      const needle = query.keyword.toLowerCase();
      out = out.filter((el) => {
        const haystack = [el.id, isConnector(el) ? el.label : el.text];
        return haystack.some((t) => typeof t === 'string' && t.toLowerCase().includes(needle));
      });
    }
    if (query.within) {
      const box = query.within;
      out = out.filter((el) => boundsIntersect(getElementBounds(el, lookup), box));
    }
    if (query.nearElementId !== undefined) {
      const anchorId = query.nearElementId;
      const anchor = index.get(anchorId);
      if (!anchor) return []; // 查询不该炸界面：锚点没了就返回空
      const anchorBounds = getElementBounds(anchor, lookup);
      const linked = new Set<ElementId>();
      for (const el of doc.elements) {
        if (!isConnector(el)) continue;
        const a = el.from.kind === 'element' ? el.from.elementId : undefined;
        const b = el.to.kind === 'element' ? el.to.elementId : undefined;
        if (a === anchorId) {
          linked.add(el.id);
          if (b !== undefined) linked.add(b);
        }
        if (b === anchorId) {
          linked.add(el.id);
          if (a !== undefined) linked.add(a);
        }
      }
      out = out.filter(
        (el) =>
          el.id !== anchorId && (linked.has(el.id) || boundsIntersect(getElementBounds(el, lookup), anchorBounds)),
      );
    }
    if (query.limit !== undefined) {
      const n = isFiniteNumber(query.limit) ? Math.max(0, Math.floor(query.limit)) : 0;
      out = out.slice(0, n);
    }

    return out;
  }

  /* -------------------------------------------------------- UI 与环境 ---- */

  function setSelection(ids: ElementId[]): void {
    if (!Array.isArray(ids)) fail('VALIDATION_FAILED', 'setSelection 需要数组');
    const next: ElementId[] = [];
    for (const id of ids) {
      // 选中态是 UI 状态，不因为传了过期 id 就炸 —— 界面在删除后可能还拿着旧引用。
      if (typeof id !== 'string' || !index.has(id) || next.includes(id)) continue;
      next.push(id);
    }
    selection = next;
    refresh();
  }

  function setViewport(viewport: Viewport): void {
    if (!isPlainObject(viewport)) fail('VALIDATION_FAILED', 'setViewport 需要 Viewport 对象');
    if (
      !isFiniteNumber(viewport.x) ||
      !isFiniteNumber(viewport.y) ||
      !isFiniteNumber(viewport.zoom) ||
      viewport.zoom <= 0
    ) {
      fail('VALIDATION_FAILED', 'viewport 需要有限的 x / y 和正的 zoom', { viewport });
    }
    // 视口属于 doc（要持久化），但不产生 patch、不进撤销栈。
    setDoc({ ...doc, viewport: { x: viewport.x, y: viewport.y, zoom: viewport.zoom }, updatedAt: now() });
  }

  function setActor(next: ActorId): void {
    if (typeof next !== 'string' || next === '') fail('VALIDATION_FAILED', 'actor 必须是非空字符串');
    actor = next;
    // actor 不在 doc 里，所以 setDoc 不会帮我们通知；但它进快照，得手动刷。
    refresh();
  }

  /* -------------------------------------------------------------- 出口 ---- */

  return {
    getDoc: () => doc,
    getElement: (id) => index.get(id),
    // 一律返回副本，外部改不动内部状态。
    listElements: () => [...doc.elements],
    queryElements,
    getSelection: () => [...selection],
    getHistory: () => [...history],
    getRedoHistory: () => [...redoStack],
    getLog: () => [...log],

    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        // Set.delete 是幂等的，所以退订两次不会把别人的订阅一起退掉。
        listeners.delete(listener);
      };
    },
    onPatch: (listener) => {
      patchListeners.add(listener);
      return () => {
        patchListeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,

    createElements,
    updateElements,
    deleteElements,
    setSelection,
    replaceDoc,
    setDocTitle,
    setInitialDiagramTheme,
    setViewport,
    setActor,
    getActor: () => actor,

    undo,
    redo,
    applyPatch,
    applyUserPatch,
    applyRemotePatch,
  };
}
