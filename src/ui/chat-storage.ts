/* ============================================================================
 * 对话与 Agent 执行记录持久化 —— 按项目分开存，刷新之后还在
 * ============================================================================
 * 为什么单独一个模块：
 *   1. 课题要求「刷新页面后画布内容与 Agent 执行记录仍然可恢复」；
 *      之前只有 CanvasPatch 操作日志落盘，对话气泡、工具轨迹与 AgentSession 的
 *      messages / ExecutionRecord 全活在内存里，刷新即空。
 *   2. 多项目下必须按项目 id 隔离（`chat:<项目 id>`），切项目时不能把项目 A 的
 *      对话历史和旧元素 id 串到项目 B。
 *   3. 纯逻辑 + `DocBackend` 接口，不碰 DOM / IndexedDB 细节，可单测。
 * ========================================================================== */
import type { AgentMessage, ExecutionRecord, ToolCallView } from '../agent/protocol';
import type { Surface } from '../agent/surface/catalog';
import { parseSurface } from '../agent/surface/validate';
import type { DocBackend } from '../canvas/persistence';

export const CHAT_STORAGE_VERSION = 1 as const;
export const MAX_CHAT_BLOCKS = 200;
export const MAX_CHAT_MESSAGES = 120;
export const MAX_CHAT_HISTORY = 100;

/**
 * `turn` 是第几轮对话（每次点发送 +1）。
 * 与 `ChatPanel` 共用同一定义，保证展示结构与落盘结构完全一致。
 */
export type ChatBlock =
  | { kind: 'user'; id: number; turn: number; text: string }
  | { kind: 'agent'; id: number; turn: number; text: string }
  | { kind: 'error'; id: number; turn: number; text: string }
  | { kind: 'note'; id: number; turn: number; text: string }
  | { kind: 'surface'; id: number; turn: number; surface: Surface }
  | { kind: 'tools'; id: number; turn: number; calls: ToolCallView[] };

export interface PersistedChatState {
  version: typeof CHAT_STORAGE_VERSION;
  blocks: ChatBlock[];
  messages: AgentMessage[];
  history: ExecutionRecord[];
  turn: number;
}

export function chatKeyFor(projectId: string): string {
  return `chat:${projectId}`;
}

export function nextBlockId(blocks: readonly ChatBlock[]): number {
  let max = 0;
  for (const block of blocks) {
    if (Number.isFinite(block.id) && block.id > max) max = block.id;
  }
  return max;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T);
}

const VALID_CALL_STATUSES = new Set<ToolCallView['status']>([
  'pending_approval',
  'running',
  'succeeded',
  'failed',
  'rejected',
]);

function parseCallView(raw: unknown): ToolCallView | null {
  if (!isRecord(raw)) return null;
  if (typeof raw['callId'] !== 'string' || raw['callId'] === '') return null;
  if (typeof raw['name'] !== 'string' || raw['name'] === '') return null;
  if (typeof raw['title'] !== 'string') return null;
  const rawStatus = raw['status'];
  if (typeof rawStatus !== 'string' || !VALID_CALL_STATUSES.has(rawStatus as ToolCallView['status'])) {
    return null;
  }
  // 刷新前如果正好卡在 running / pending_approval，恢复后不能永远亮着「执行中」
  const status: ToolCallView['status'] =
    rawStatus === 'running' ? 'failed' : rawStatus === 'pending_approval' ? 'rejected' : (rawStatus as ToolCallView['status']);
  const copied = clone(raw) as unknown as ToolCallView;
  return { ...copied, status };
}

function parseBlock(raw: unknown): ChatBlock | null {
  if (!isRecord(raw)) return null;
  const kind = raw['kind'];
  const id = raw['id'];
  const turn = raw['turn'];
  if (typeof id !== 'number' || !Number.isFinite(id) || id < 0) return null;
  if (typeof turn !== 'number' || !Number.isFinite(turn) || turn < 0) return null;

  if (kind === 'user' || kind === 'agent' || kind === 'error' || kind === 'note') {
    if (typeof raw['text'] !== 'string') return null;
    return { kind, id, turn, text: raw['text'] };
  }
  if (kind === 'surface') {
    const parsed = parseSurface(raw['surface']);
    if (!parsed.ok) return null;
    return { kind: 'surface', id, turn, surface: parsed.surface };
  }
  if (kind === 'tools') {
    if (!Array.isArray(raw['calls'])) return null;
    const calls = raw['calls'].map(parseCallView).filter((c): c is ToolCallView => c !== null);
    if (calls.length === 0) return null;
    return { kind: 'tools', id, turn, calls };
  }
  return null;
}

function parseMessage(raw: unknown): AgentMessage | null {
  if (!isRecord(raw)) return null;
  const role = raw['role'];
  if (role === 'user') {
    if (typeof raw['content'] !== 'string') return null;
    return clone(raw) as unknown as AgentMessage;
  }
  if (role === 'assistant') {
    if (typeof raw['content'] !== 'string') return null;
    return clone(raw) as unknown as AgentMessage;
  }
  if (role === 'tool') {
    if (typeof raw['callId'] !== 'string' || typeof raw['name'] !== 'string' || !isRecord(raw['result'])) {
      return null;
    }
    return clone(raw) as unknown as AgentMessage;
  }
  return null;
}

const VALID_RECORD_STATUSES = new Set<ExecutionRecord['status']>([
  'running',
  'done',
  'failed',
  'rejected',
  'aborted',
]);

function parseRecord(raw: unknown): ExecutionRecord | null {
  if (!isRecord(raw)) return null;
  if (typeof raw['id'] !== 'string' || raw['id'] === '') return null;
  if (typeof raw['instruction'] !== 'string') return null;
  if (typeof raw['startedAt'] !== 'string') return null;
  if (!Array.isArray(raw['toolCalls']) || !Array.isArray(raw['patches'])) return null;
  const rawStatus = raw['status'];
  if (typeof rawStatus !== 'string' || !VALID_RECORD_STATUSES.has(rawStatus as ExecutionRecord['status'])) {
    return null;
  }
  const copied = clone(raw) as unknown as ExecutionRecord;
  return {
    ...copied,
    status: rawStatus === 'running' ? 'aborted' : (rawStatus as ExecutionRecord['status']),
    toolCalls: raw['toolCalls'].map(parseCallView).filter((c): c is ToolCallView => c !== null),
  };
}

/**
 * 校验本地读出的对话与执行记录。
 * 坏掉的单条记录会被跳过，整份结构不合法才返回 null —— 绝不因为旧数据把页面弄崩。
 */
export function parseChatState(raw: unknown): PersistedChatState | null {
  if (!isRecord(raw)) return null;
  if (raw['version'] !== CHAT_STORAGE_VERSION) return null;
  if (!Array.isArray(raw['blocks'])) return null;
  if (!Array.isArray(raw['messages'])) return null;
  if (!Array.isArray(raw['history'])) return null;

  const blocks = raw['blocks']
    .map(parseBlock)
    .filter((b): b is ChatBlock => b !== null)
    .slice(-MAX_CHAT_BLOCKS);
  const messages = raw['messages']
    .map(parseMessage)
    .filter((m): m is AgentMessage => m !== null)
    .slice(-MAX_CHAT_MESSAGES);
  const history = raw['history']
    .map(parseRecord)
    .filter((r): r is ExecutionRecord => r !== null)
    .slice(-MAX_CHAT_HISTORY);

  const rawTurn = raw['turn'];
  const maxTurn = blocks.reduce((acc, b) => Math.max(acc, b.turn), 0);
  const turn =
    typeof rawTurn === 'number' && Number.isFinite(rawTurn) && rawTurn >= maxTurn
      ? Math.floor(rawTurn)
      : maxTurn;

  return { version: CHAT_STORAGE_VERSION, blocks, messages, history, turn };
}

export async function loadChatState(
  backend: DocBackend,
  projectId: string,
): Promise<PersistedChatState | null> {
  let raw: unknown;
  try {
    raw = await backend.read(chatKeyFor(projectId));
  } catch {
    return null;
  }
  return parseChatState(raw);
}

export async function saveChatState(
  backend: DocBackend,
  projectId: string,
  state: PersistedChatState,
): Promise<void> {
  const clean = parseChatState(state);
  if (clean === null) return;
  try {
    await backend.write(chatKeyFor(projectId), clean);
  } catch {
    /* 存不下不影响当前会话继续使用 */
  }
}

export async function removeChatState(backend: DocBackend, projectId: string): Promise<void> {
  try {
    await backend.remove(chatKeyFor(projectId));
  } catch {
    /* 删不掉忽略 */
  }
}
