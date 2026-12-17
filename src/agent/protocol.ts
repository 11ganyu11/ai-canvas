/* ============================================================================
 * 智能画布 · Agent 协议  (FROZEN CONTRACT v1)
 * ============================================================================
 * 本文件定义 Agent Runtime、Tool 协议、上下文注入与事件流。
 * 依赖方向：protocol.ts ---> canvas.ts（只许单向）
 *
 * 三条线各自的落点：
 *   A 画布工程  —— 实现 CanvasStoreApi，让工具能安全改画布
 *   B Agent工程 —— 实现 AgentRuntime + ToolRegistry + 上下文构建
 *   C 产品界面  —— 只消费 AgentEvent 流与 CanvasPatch，不碰 Runtime 内部
 *
 * 关键约定：
 *   - 工具的 execute() 不直接改画布，而是调 CanvasStoreApi 的写方法拿到 patch。
 *   - Runtime 只产出事件，不碰 DOM、不碰 store、不直接调用工具（经 Registry）。
 *   - 界面层只认 AgentEvent 和 CanvasPatch 两个东西。
 * ========================================================================== */

import type {
  ActorId,
  Bounds,
  CanvasElement,
  CanvasDoc,
  CanvasPatch,
  CanvasStoreApi,
  ElementId,
  ElementStyle,
  ElementType,
  PatchSource,
  Viewport,
} from '../types/canvas';
import type { AnalysisReport } from './analysis';
import type { AgentSkill } from './skills';

/* ============================================================ 1. 上下文 ==== */

/** 给模型的元素压缩表示。模型看到的永远是 digest，不是完整元素。 */
export interface ElementDigest {
  id: ElementId;
  type: ElementType;
  /** text / label 截断后的内容。 */
  text: string;
  bounds: Bounds;
  shape?: string;
  /** 样式只保留有语义的几项，避免把整个 style 塞进上下文。 */
  styleSummary?: { fill?: string; stroke?: string; color?: string };
  /** 该元素连出去的线数（度）。孤立节点 = 0。P1「发现孤立节点」直接用。 */
  degree: number;
  /** 该元素被截断前的原始文本长度，> text.length 说明被截了。 */
  textLength?: number;
}

/** 画布的全局概览。永远注入，不受裁剪影响。 */
export interface CanvasSummary {
  canvasId: string;
  title: string;
  elementCount: number;
  countsByType: Record<ElementType, number>;
  selectedCount: number;
  viewport: Viewport;
  /** 画布整体世界坐标范围，用于让模型知道「画布有多大」。 */
  contentBounds: Bounds | null;
  /** 所有元素文本拼接后的极简摘要，用于「这画布大概是讲什么的」。 */
  textDigest: string;
  /** 是否因为预算被裁剪过。模型应知道上下文不完整。 */
  truncated: boolean;
  /** 被裁掉多少元素，便于模型主动要求更多信息。 */
  droppedCount: number;
}

/** 用户当前选中的元素。优先级最高，永远完整注入。 */
export interface SelectedElements {
  ids: ElementId[];
  elements: ElementDigest[];
  /** 选中元素之间的连线，让模型理解「这组节点是怎么连的」。 */
  internalConnectors: Array<{ id: ElementId; from: ElementId; to: ElementId; label: string }>;
}

/** 附近元素。anchor 是被参照的元素（通常是选中元素或视口中心）。 */
export interface NearbyElements {
  anchorIds: ElementId[];
  items: Array<{
    element: ElementDigest;
    distance: number;
    relation: 'connected' | 'contained' | 'adjacent';
  }>;
}

/** 元素之间的层级 / 关系树。用于「把选中节点整理成三层结构」这类请求。 */
export interface ElementTreeNode {
  element: ElementDigest;
  relation: 'root' | 'connector' | 'containment';
  children: ElementTreeNode[];
}

export interface ElementTree {
  roots: ElementTreeNode[];
  /** 是否检测到环（连线成环时树无法完整表达，需告知模型）。 */
  hasCycle: boolean;
}

/** 裁剪策略与用量。让「为什么模型没看到某个元素」可解释、可调试。 */
export interface ContextBudget {
  /** 允许注入的最大元素数。 */
  maxElements: number;
  /** 允许注入的最大字符数（估算 token 用）。 */
  maxChars: number;
  usedElements: number;
  usedChars: number;
  droppedElements: number;
  /** 裁剪优先级，按顺序取用，前面的先保。 */
  strategy: Array<'selected' | 'connected' | 'viewport' | 'keyword' | 'rest'>;
}

/** 一次 Agent 调用所看到的全部画布信息。这是「Agent 感知画布」的完整定义。 */
export interface CanvasContext {
  summary: CanvasSummary;
  selected: SelectedElements;
  nearby: NearbyElements;
  tree: ElementTree;
  budget: ContextBudget;
  /** 本轮进入预算的连线清单（含 id、起止与标签），确保占了预算的连线模型也真的看得见。 */
  connectors?: Array<{ id: ElementId; from: string; to: string; label: string }>;
  /**
   * 画布体检结论（P1「主动发现孤立节点、重复内容、层级混乱」）。
   *
   * 是可选的：构建器算得出就带上，算不出（比如手工拼的测试上下文）也不该炸。
   * 有了它，模型**不用先调一次工具**就能知道画布上有什么毛病 —— 这才是「主动」。
   */
  analysis?: AnalysisReport;
  /**
   * 用户现在真正看得见的那块世界矩形（左上角 + 尺寸）。
   *
   * 和 `summary.viewport` 不是一回事：viewport 只说相机在哪、缩放多少，
   * 不说屏幕有多宽；屏幕尺寸只有界面知道。
   * 构建器拿不到屏幕尺寸时可以省略它。
   */
  visibleBounds?: Bounds;
}

/* ========================================================== 2. 工具协议 ==== */

/** 给模型看的 JSON Schema 子集。不用第三方类型，避免和 SDK 版本绑死。 */
export interface JsonSchema {
  type: 'object';
  properties: Record<string, JsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface JsonSchemaProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  description?: string;
  enum?: string[];
  items?: JsonSchemaProperty;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  /**
   * 嵌套对象能不能带没列出来的键。
   *
   * 需要它是因为有些入参天生是「开放对象」—— 比如 update_elements 的 patch，
   * 合法字段随元素类型变化，schema 里列不全。声明成封闭的会让严格的客户端
   * 拒掉模型完全正确的输出。
   */
  additionalProperties?: boolean;
}

/** 风险等级。界面据此决定「先确认再执行」还是「自动执行可回滚」。 */
export type ToolRisk = 'low' | 'medium' | 'high';

export type ToolErrorCode =
  | 'VALIDATION_FAILED'      // 入参不合法（缺字段、类型错、枚举越界）
  | 'ELEMENT_NOT_FOUND'      // 引用了不存在的元素
  | 'DUPLICATE_ID'           // ID 重复
  | 'UNRESOLVED_REF'         // 批内 ref 解析不了（模型给了一个本批没定义过的 ref）
  | 'CYCLE_DETECTED'         // 连线端点指向了另一条连线
  | 'OUT_OF_BOUNDS'          // 坐标越界或非法数值（NaN / Infinity / 过大）
  | 'EMPTY_TEXT'             // 空文本
  | 'LIMIT_EXCEEDED'         // 一次创建 / 删除数量超限
  | 'TOOL_NOT_FOUND'         // 调用了未注册的工具
  | 'ABORTED'                // 被用户取消
  | 'INTERNAL';              // 兜底，绝不该出现

/**
 * 全部工具错误码的运行时清单。
 *
 * 为什么必须有它：`failFromError` 要把画布层抛出的 `CanvasStoreError` 转成工具错误码。
 * 以前的写法是 `(err as { code: ToolErrorCode }).code` —— **未检查的 cast**：任何带 code
 * 字段的异常都会被当成合法工具码一路传到模型面前。加了这个 Set 之后，不认识的 code
 * 一律降级成 INTERNAL，不会漏出去。
 *
 * 同时它是一道编译期护栏：下面的 satisfies 保证清单和 ToolErrorCode 不会偷偷脱节
 * （少写一个编译不过，多写一个也编译不过）。
 */
export const TOOL_ERROR_CODES = [
  'VALIDATION_FAILED',
  'ELEMENT_NOT_FOUND',
  'DUPLICATE_ID',
  'UNRESOLVED_REF',
  'CYCLE_DETECTED',
  'OUT_OF_BOUNDS',
  'EMPTY_TEXT',
  'LIMIT_EXCEEDED',
  'TOOL_NOT_FOUND',
  'ABORTED',
  'INTERNAL',
] as const satisfies readonly ToolErrorCode[];

const TOOL_ERROR_CODE_SET: ReadonlySet<string> = new Set(TOOL_ERROR_CODES);

/** 这个字符串是不是一个合法的工具错误码。给 failFromError 做真检查用。 */
export function isToolErrorCode(value: unknown): value is ToolErrorCode {
  return typeof value === 'string' && TOOL_ERROR_CODE_SET.has(value);
}

export interface ToolError {
  code: ToolErrorCode;
  /** 给模型看的错误说明：必须包含「哪个字段错了」和「怎么改」，模型才能自我修正。 */
  message: string;
  details?: unknown;
}

/** 校验结果。工具作者自己实现 validate 时返回这个形状。 */
/**
 * 一条校验错误。
 *
 * `code` 是可选的：给得出更细的码（EMPTY_TEXT / OUT_OF_BOUNDS / LIMIT_EXCEEDED）就写上，
 * 写不出就是笼统的 VALIDATION_FAILED。有了它，界面不必去 match 中文错误串，
 * 模型也能按码分支；没有它，`ToolErrorCode` 里那几个业务码就是永远产不出来的死码。
 */
export interface ValidationIssue {
  path: string;
  message: string;
  code?: ToolErrorCode;
}

export type ValidationResult<A> =
  | { ok: true; value: A }
  | { ok: false; errors: ValidationIssue[] };

/** 工具执行时能拿到的东西。注意：没有 DOM，没有 fetch，没有 prompt。 */
export interface ToolContext {
  canvas: CanvasStoreApi;
  actor: ActorId;
  signal?: AbortSignal;
  /** 用注入的时钟，方便测试时冻结时间。 */
  now(): Date;
}

/**
 * 工具执行结果。
 * 成功时 patch 就是这次改动的完整描述 —— 界面、操作日志、撤销栈全用它。
 */
export type ToolResult<R = unknown> =
  | { ok: true; data: R; patch: CanvasPatch | null; message: string; durationMs?: number }
  | { ok: false; error: ToolError; patch: null; message: string; durationMs?: number };

/**
 * 一个工具。实现放在 src/agent/tools/<name>.ts，通过 ToolRegistry 注册。
 * 不要在对话组件里写 if (toolName === 'xxx') —— 加工具不该改界面代码。
 */
export interface ToolDefinition<A = unknown, R = unknown> {
  name: string;
  /** 界面展示用的中文短名，例如「批量创建元素」。 */
  title: string;
  /** 给模型看的描述。写清楚「什么时候该用」，不只是「它能做什么」。 */
  description: string;
  parameters: JsonSchema;
  risk: ToolRisk;
  /** 修改画布的工具设为 true，在「先确认」模式中逐批等待授权。 */
  requiresConfirmation: boolean;
  /** 业务校验。返回 ok:false 时工具不会执行，错误会回给模型让它重试。 */
  validate(args: unknown, ctx: ToolContext): ValidationResult<A>;
  execute(args: A, ctx: ToolContext): Promise<ToolResult<R>>;
}

/** 一次工具调用。arguments 是从模型输出解析出来的对象，尚未校验。 */
export interface ToolCall {
  /** 模型给的调用 id，用于把 tool_call 事件和 tool_result 事件配对。 */
  id: string;
  name: string;
  arguments: unknown;
}

/** 工具注册表。加工具 = 写一个文件 + 注册，不改其它任何地方。 */
export interface ToolRegistry {
  register<A, R>(def: ToolDefinition<A, R>): void;
  unregister(name: string): void;
  get(name: string): ToolDefinition | undefined;
  list(): ToolDefinition[];
  /** 转成发给模型的 tools 数组。由 Runtime 实现，格式随供应商不同。 */
  toModelSpec(): Array<{ name: string; description: string; parameters: JsonSchema }>;
  /** 校验 + 执行 + 异常兜底。任何抛出都会被转成 ok:false，绝不冒泡到界面。 */
  invoke(call: ToolCall, ctx: ToolContext): Promise<ToolResult>;
}

/* ============================================== 3. 人工确认 / 待执行动作 ==== */

/**
 * 「先给计划、用户确认后执行」模式下的待执行单元。
 * 界面把 PendingAction 渲染成一张确认卡片：说明改什么、改几个、风险多高。
 */
export interface PendingAction {
  /** 一轮完成后的画布与净变化，供界面展示。不会写进对话或操作日志。 */
  review?: { doc: CanvasDoc; patch: CanvasPatch; steps: number; instruction: string; warnings: string[] };
  id: string;
  call: ToolCall;
  tool: { name: string; title: string; description: string; risk: ToolRisk };
  /** 人类可读的预览，例如「新建 4 个矩形和 3 条连线」。 */
  preview: string;
  /** 预估会产生几条 patch op。 */
  estimatedOps: number;
  createdAt: string;
}

/** 用户对 PendingAction 的决定。 */
export type ApprovalDecision =
  | { kind: 'approve'; actionId: string }
  /** 用户可以改完参数再执行 —— 这是「支持用户修改 Agent 方案」的落点。 */
  | { kind: 'modify'; actionId: string; arguments: unknown }
  | { kind: 'reject'; actionId: string; reason?: string };

/** 执行模式。产品可以在设置里切，也可以按风险等级自动决定。 */
export type ExecutionMode = 'plan_then_execute' | 'auto_with_rollback';

/* ============================================================ 4. 会话 ==== */

export interface UserAttachment {
  /** 发消息时用户选中了哪些元素。上下文构建据此提高优先级。 */
  selectedIds: ElementId[];
  /** 用户框选的视口范围，可选。 */
  viewport?: Viewport;
}

export type AgentMessage =
  | { role: 'user'; content: string; attachment?: UserAttachment }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; callId: string; name: string; result: ToolResult }
  | { role: 'system'; content: string };

/** 工具调用在界面上的状态，C 用来渲染那张卡片。 */
export type ToolCallView = {
  callId: string;
  name: string;
  title: string;
  arguments: unknown;
  status: 'pending_approval' | 'running' | 'succeeded' | 'failed' | 'rejected';
  preview?: string;
  result?: ToolResult;
  patch?: CanvasPatch;
};

/** 一条完整的执行记录。操作日志面板直接渲染这个数组。 */
export interface ExecutionRecord {
  id: string;
  /** 触发这次执行的用户指令。 */
  instruction: string;
  /** Agent 给出的计划（如果模型输出了）。 */
  plan?: PlanStep[];
  toolCalls: ToolCallView[];
  patches: CanvasPatch[];
  status: 'running' | 'done' | 'failed' | 'rejected' | 'aborted';
  startedAt: string;
  finishedAt?: string;
  /** 失败时的错误，界面在对话流里显示为一条可重试的提示。 */
  error?: AgentError;
}

/* ============================================================ 5. 事件流 ==== */

export interface PlanStep {
  id: string;
  text: string;
  status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';
}

export interface AgentError {
  code: 'MODEL_ERROR' | 'RATE_LIMITED' | 'TOOL_ERROR' | 'ABORTED' | 'BAD_OUTPUT' | 'NO_API_KEY';
  message: string;
  /** 界面据此给恢复路径：能不能重试、是否降级到 Mock。 */
  recoverable: boolean;
  cause?: unknown;
}

/**
 * Runtime 只产出这些事件。界面是一个 switch，不关心底层是 OpenAI、Claude 还是 Mock。
 * 顺序约定：status(thinking) → [plan] → [text_delta*] → [tool_call → tool_result]* → done
 */
export type AgentEvent =
  | { type: 'status'; status: 'thinking' | 'calling_tool' | 'streaming' | 'idle' }
  | { type: 'text_delta'; text: string }
  | { type: 'plan'; steps: PlanStep[] }
  | { type: 'tool_call'; call: ToolCall; view: ToolCallView }
  | { type: 'pending_approval'; action: PendingAction }
  | { type: 'approval_resolved'; actionId: string; decision: ApprovalDecision }
  | { type: 'tool_result'; callId: string; name: string; result: ToolResult; patch: CanvasPatch | null }
  | { type: 'message'; message: AgentMessage }
  | { type: 'error'; error: AgentError }
  | { type: 'done'; reason: 'complete' | 'aborted' | 'max_steps' | 'awaiting_approval' };

/* ======================================================= 6. Agent Runtime ==== */

export interface AgentRunInput {
  /** 会话历史。Runtime 不自己存历史，由界面层持有后传进来。 */
  messages: AgentMessage[];
  /** 本次调用看到的画布。由上下文构建器产出，Runtime 不自己读 store。 */
  context: CanvasContext;
  /** 可用工具（已由 ToolRegistry 转成模型格式）。 */
  tools: Array<{ name: string; description: string; parameters: JsonSchema }>;
  /**
   * 这一轮该照着做的「做法」（见 src/agent/skills.ts）。
   *
   * 由会话层按「用户这句话 + 画布现状」挑好再传进来 —— runtime 不认识
   * 技能库，它只负责把给定的一两份拼进提示词。Mock runtime 忽略它。
   */
  skills?: readonly AgentSkill[];
  mode: ExecutionMode;
  /** 模型调用工具的硬上限，防止无限循环。默认 8。 */
  maxToolSteps?: number;
  /**
   * 正在说话的是谁（`user:张三` 这样）。
   *
   * 多人协同时不带这个，模型就只能说「有人改了画布」—— 而日志里
   * 明明写着是谁改的。它自己读得到日志，但读不出「对面这个人是谁」。
   */
  actor?: ActorId;
  signal?: AbortSignal;
}

/**
 * 可替换的 Agent 运行时。
 * 三个实现：
 *   - OpenAICompatibleRuntime / AnthropicRuntime / GeminiRuntime（真实模型，按供应商拆文件）
 *   - MockRuntime（离线、测试、无网络兜底）
 * 界面只依赖这个接口，换供应商不改界面。
 */
export interface AgentRuntime {
  readonly id: string;
  readonly kind: 'real' | 'mock';
  readonly displayName: string;
  /** 是否具备完整能力（Mock 应当声明自己能力受限，界面可以提示用户）。 */
  readonly capabilities: { streaming: boolean; toolCalling: boolean };
  run(input: AgentRunInput): AsyncIterable<AgentEvent>;
}

/** 供应商适配器的配置。key 从环境变量注入，绝不硬编码。 */
export interface RuntimeConfig {
  provider: 'openai' | 'anthropic' | 'gemini' | 'mock' | string;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  temperature?: number;
  maxTokens?: number;
}

/* ====================================================== 7. 上下文构建契约 ==== */

/**
 * 把 store 的原始数据压成 CanvasContext。
 * 单独抽成接口是因为「怎么裁剪」是 B 的核心工作，也是 P0 明确要求的。
 */
export interface ContextBuilder {
  /**
   * 告诉构建器「用户的屏幕现在有多大」（CSS 像素）。
   *
   * 不知道这个，模型就只能猜「画布右边」是哪儿 —— 它会把新元素摆在
   * 现有内容最右侧再加一点，而那一点常常已经在屏幕外面了。
   * 界面在 ResizeObserver 里调它，构建器下次 build() 就用新值。
   */
  setCanvasSize(size: { width: number; height: number }): void;
  build(input: {
    store: CanvasStoreApi;
    /** 本轮用户消息，用于关键词检索加权。 */
    query?: string;
    budget?: Partial<Pick<ContextBudget, 'maxElements' | 'maxChars' | 'strategy'>>;
  }): CanvasContext;
}

/** 元素检索。P0 是关键词，P1 挑战可换成向量检索 —— 接口不变。 */
export interface ElementRetriever {
  readonly kind: 'keyword' | 'semantic' | 'hybrid';
  /**
   * 找元素。
   *
   * `signal` 传进来的话，向量那一路要能被打断 —— 一批要等 30 秒，
   * 用户点了「停止」还得等一整批，体感就是卡住。
   */
  search(query: string, store: CanvasStoreApi, limit?: number, signal?: AbortSignal): Promise<ElementDigest[]>;
}

/* ======================================================== 8. 便捷工具 ==== */

export function ok<R>(data: R, patch: CanvasPatch | null, message: string): ToolResult<R> {
  return { ok: true, data, patch, message };
}

export function fail(code: ToolErrorCode, message: string, details?: unknown): ToolResult<never> {
  return { ok: false, error: { code, message, details }, patch: null, message };
}

/** 从 store 抛出的错误转成 ToolResult。工具的 catch 块统一用它。 */
export function failFromError(err: unknown): ToolResult<never> {
  if (err instanceof Error && 'code' in err) {
    const raw = (err as { code?: unknown }).code;
    // 只放行认识的码。以前这里是盲 cast，任何带 code 的异常都能冒充工具错误码。
    if (isToolErrorCode(raw)) {
      return fail(raw, err.message, (err as { details?: unknown }).details);
    }
  }
  return fail('INTERNAL', err instanceof Error ? err.message : String(err));
}

/** 元素 → digest。B 的上下文构建器与 C 的预览卡片共用同一个压缩口径。 */
export function toDigest(
  el: CanvasElement,
  opts: {
    bounds: Bounds;
    degree?: number;
    maxTextChars?: number;
  },
): ElementDigest {
  const maxChars = opts.maxTextChars ?? 120;
  const raw = el.type === 'connector' ? el.label : el.text;
  const text = raw.length > maxChars ? `${raw.slice(0, maxChars)}…` : raw;
  const style: ElementDigest['styleSummary'] = {};
  if (el.style.fill) style.fill = el.style.fill;
  if (el.style.stroke) style.stroke = el.style.stroke;
  if (el.style.color) style.color = el.style.color;

  const digest: ElementDigest = {
    id: el.id,
    type: el.type,
    text,
    bounds: opts.bounds,
    degree: opts.degree ?? 0,
  };
  if (el.type === 'shape') digest.shape = el.shape;
  if (Object.keys(style).length > 0) digest.styleSummary = style;
  if (raw.length > maxChars) digest.textLength = raw.length;
  return digest;
}

/** 供界面显示：一句话描述一个 patch 改了什么。操作日志和确认卡片都用它。 */
export function describePatch(patch: CanvasPatch): string {
  const added = patch.ops.filter((o) => o.kind === 'add').length;
  const removed = patch.ops.filter((o) => o.kind === 'remove').length;
  const updated = patch.ops.filter((o) => o.kind === 'update').length;
  const parts: string[] = [];
  if (added) parts.push(`新增 ${added}`);
  if (updated) parts.push(`修改 ${updated}`);
  if (removed) parts.push(`删除 ${removed}`);
  return parts.length ? `${parts.join(' · ')}（${patch.source === 'agent' ? 'Agent' : '用户'}）` : '无改动';
}

export type { CanvasElement, CanvasPatch, CanvasStoreApi, ElementId, ElementStyle, ElementType, PatchSource };
