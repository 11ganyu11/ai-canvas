import type { ElementType } from '../../types/canvas';
import { GUIDE_ID } from '../../canvas/guide-layout';
import { missingNoBranches } from '../decision-branches';
import { MAX_CREATE_ELEMENTS } from '../tools/create-elements';
import type {
  AgentEvent,
  AgentMessage,
  AgentRunInput,
  AgentRuntime,
  CanvasContext,
  ToolCall,
} from '../protocol';

/* ============================================================== 常量 ==== */

const TYPE_NAMES: Record<ElementType, string> = {
  text: '文本',
  shape: '形状',
  note: '便签',
  connector: '连线',
};

/** 给 UI 看的工具中文名。真实实现由 ToolRegistry 提供，Mock 只兜一份常见的。 */
const TOOL_TITLES: Record<string, string> = {
  create_elements: '创建元素',
  update_elements: '修改元素',
  delete_elements: '删除元素',
  arrange_elements: '整理布局',
  connect_elements: '连接元素',
  tidy_canvas: '整理美化',
  summarize_history: '回顾改动',
};

const NO_MATCH_REPLY =
  '这句我没听懂。演示模式可以画流程图、补「否」分支、整理画布、加便签、删除选中元素、体检或回顾改动。';

const NODE_GAP = 40;

/* ============================================================ 工具 ==== */

function lastIndexOfRole(messages: readonly AgentMessage[], role: AgentMessage['role']): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === role) return i;
  }
  return -1;
}

/** 新内容放在现有内容的正下方居中，避免盖住已有的东西。 */
function placeBelow(context: CanvasContext, size: { width: number; height: number }): { x: number; y: number } {
  const contentBounds = context.summary.contentBounds;
  if (!contentBounds) {
    const { viewport } = context.summary;
    return { x: Math.round(viewport.x), y: Math.round(viewport.y) };
  }
  return {
    x: Math.round(contentBounds.x + (contentBounds.width - size.width) / 2),
    y: Math.round(contentBounds.y + contentBounds.height + NODE_GAP),
  };
}

/** 把「帮我记一下：xxx」里的正文抠出来。 */
function extractNoteText(text: string): string {
  const cleaned = text
    .replace(/^(帮我)?(记一下|记一条|备注一下|加(一个|个)?便签|新增(一个|个)?便签)[：:，,、\s]*/u, '')
    .trim();
  return (cleaned === '' ? '待办事项' : cleaned).slice(0, 60);
}

/** 真的读 context 来回答，不是套模板 —— 这就是「Agent 感知画布」的最小证明。 */
function describeCanvas(context: CanvasContext): string {
  const s = context.summary;
  if (s.elementCount === 0) return '这张画布还是空的。要我画个流程图吗？';

  const segments = (Object.keys(TYPE_NAMES) as ElementType[])
    .filter((t) => s.countsByType[t] > 0)
    .map((t) => `${s.countsByType[t]} 个${TYPE_NAMES[t]}`);

  let out = `这张画布上有 ${s.elementCount} 个元素：${segments.join('、')}。`;
  if (s.selectedCount > 0) out += `你选中了 ${s.selectedCount} 个。`;
  if (s.textDigest !== '') out += `内容大意：${s.textDigest}。`;
  if (s.truncated) out += `（还有 ${s.droppedCount} 个元素因为上下文预算没看全。）`;
  return out;
}

function followUpText(messages: readonly AgentMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]!;
    if (m.role !== 'tool') continue;
    if (!m.result.ok) return `没改成：${m.result.error.message}`;
    const body = m.result.message.replace(/[。！!]+$/u, '');
    if (m.result.patch === null) return `${body}。`;
    return `${body}。已经改好了，不满意可以点撤销。`;
  }
  return '';
}

/* ============================================================== 规则 ==== */

export interface MockRuleContext {
  mode: AgentRunInput['mode'];
  /** 用户这轮说的话。 */
  text: string;
  /** 这轮看到的画布（真实 ContextBuilder 产物）。 */
  context: CanvasContext;
  /** 取下一个工具调用 id。 */
  nextCallId: () => string;
}

function branchTargets(context: CanvasContext): string[] {
  // 预算不足时可能看不到已有的「否」连线，宁可不动也不能画重。
  if (context.summary.truncated) return [];
  const nodes = [...context.tree.roots];
  const diamonds: string[] = [];
  for (const node of nodes) {
    if (node.element.shape === 'diamond') diamonds.push(node.element.id);
    nodes.push(...node.children);
  }
  return missingNoBranches(diamonds, context.connectors ?? []);
}

export interface MockRule {
  /** 规则名，调试和测试用。 */
  name: string;
  /** 命中条件。别用 /g 标志（内部会去掉，但没必要）。 */
  match: RegExp;
  /** 先说的话。给函数就可以引用 context。 */
  reply: string | ((ctx: MockRuleContext) => string);
  /** 规划步骤。只在 plan_then_execute 模式下会真的发出去。 */
  plan?: string[] | ((ctx: MockRuleContext) => string[]);
  /** 要发起的工具调用。不给就是不调工具，纯回答。 */
  calls?: (ctx: MockRuleContext) => ToolCall[];
}

export interface MockRuntimeOptions {
  /** 替换默认规则表（给了就完全替换）。 */
  rules?: MockRule[];
  /** 每个 text_delta 的字符数。默认 6。 */
  chunkSize?: number;
  /** 每个 delta 之间的延迟毫秒。默认 0（测试可控）；界面想要打字机效果传 10-20。 */
  delayMs?: number;
}

/** 默认规则表：让整条链路在没网、没 API Key 的时候也能真的跑起来。 */
export function defaultMockRules(): MockRule[] {
  return [
    {
      // 排在「便签」前面：「把这张便签删掉」里既有「便签」又有「删掉」，
      // 而规则是按顺序第一条命中算数 —— 放后面就永远轮不到它。
      name: 'delete',
      match: /删掉|删除|去掉|移除/,
      reply: (ctx) => {
        const targets = ctx.context.selected.elements;
        if (targets.length === 0) {
          return '先点选要删的那个元素，再跟我说一遍 —— 我不猜你要删哪个。';
        }
        const what = targets.length === 1 ? '你选中的这一个' : `你选中的 ${targets.length} 个`;
        return ctx.mode === 'plan_then_execute'
          ? `将删除${what}，确认整轮方案后生效。`
          : `正在删除${what}。`;
      },
      calls: (ctx) => {
        const ids = ctx.context.selected.ids;
        if (ids.length === 0) return [];
        return [
          {
            id: ctx.nextCallId(),
            name: 'delete_elements',
            arguments: { ids },
          },
        ];
      },
    },
    {
      name: 'branches',
      match: /(?:补|加|添加|完善).{0,20}(?:否[」”"']?\s*分支|判断分支)|否[」”"']?\s*分支.{0,8}(?:补|加)/u,
      reply: ({ context }) => {
        if (context.summary.truncated) return '这张画布较大，无法核对所有连线。为避免重复添加，已保留原图。';
        const count = branchTargets(context).length;
        return count ? `为 ${count} 个判断节点补上「否」分支。` : '没有需要补「否」分支的判断节点，画布保持不变。';
      },
      calls: ({ context, nextCallId }) => {
        const targets = branchTargets(context);
        const calls: ToolCall[] = [];
        const batch = Math.floor(MAX_CREATE_ELEMENTS / 2);
        for (let i = 0; i < targets.length; i += batch) {
          const elements = targets.slice(i, i + batch).flatMap((id, j) => [
            { ref: 'no' + j, type: 'shape', shape: 'rect', text: '条件未满足', width: 160, height: 60,
              relativeTo: { id }, direction: 'right', gap: 90 },
            { type: 'connector', from: { id, anchor: 'right' }, to: { ref: 'no' + j, anchor: 'left' },
              routing: 'straight', label: '否' },
          ]);
          calls.push({ id: nextCallId(), name: 'create_elements', arguments: { elements } });
        }
        return calls;
      },
    },
    {
      name: 'tidy',
      match: /整理|美化|排整齐|间距拉开|重叠的东西排开|按刚才这几条把画布修一下/u,
      reply: '我会按连线关系整理布局，保留原有内容。',
      calls: ({ nextCallId }) => [{ id: nextCallId(), name: 'tidy_canvas', arguments: {} }],
    },
    {
      name: 'history',
      match: /改动历史|回顾改动|最近的改动/u,
      reply: '我来查一下这张画布的操作记录。',
      calls: ({ nextCallId }) => [{ id: nextCallId(), name: 'summarize_history', arguments: {} }],
    },
    {
      name: 'flowchart',
      match: /流程图|流程|步骤|画个图/,
      reply: '好，我先按「开始 → 判断 → 结束」搭一条主流程，你可以在上面接着改。',
      plan: ['搭主干：开始 / 判断 / 结束', '用连线串起来', '标出「是」分支'],
      calls: (ctx) => {
        const start = placeBelow(ctx.context, { width: 160, height: 60 });
        return [
          {
            id: ctx.nextCallId(),
            name: 'create_elements',
            arguments: {
              elements: [
                {
                  ref: 'start',
                  type: 'shape',
                  shape: 'ellipse',
                  x: start.x,
                  y: start.y,
                  width: 160,
                  height: 60,
                  text: '开始',
                },
                // 下面两个只给 relativeTo —— 模型算不准坐标，让 store 去算。
                {
                  ref: 'check',
                  type: 'shape',
                  shape: 'diamond',
                  width: 160,
                  height: 80,
                  text: '条件满足？',
                  relativeTo: { ref: 'start' },
                  direction: 'below',
                },
                {
                  ref: 'end',
                  type: 'shape',
                  shape: 'rect',
                  width: 160,
                  height: 60,
                  text: '结束',
                  relativeTo: { ref: 'check' },
                  direction: 'below',
                },
                {
                  type: 'connector',
                  from: { ref: 'start', anchor: 'bottom' },
                  to: { ref: 'check', anchor: 'top' },
                  routing: 'straight',
                },
                {
                  type: 'connector',
                  from: { ref: 'check', anchor: 'bottom' },
                  to: { ref: 'end', anchor: 'top' },
                  routing: 'straight',
                  label: '是',
                },
              ],
            },
          },
        ];
      },
    },
    {
      name: 'note',
      match: /便签|记一下|记一条|备注/,
      reply: '好，给你贴一张便签。',
      calls: (ctx) => {
        const size = { width: 200, height: 120 };
        return [
          {
            id: ctx.nextCallId(),
            name: 'create_elements',
            arguments: {
              elements: [{ type: 'note', text: extractNoteText(ctx.text), ...placeBelow(ctx.context, size) }],
            },
          },
        ];
      },
    },
    {
      name: 'surface',
      match: /卡片|体检|问题清单|列一下建议|建议卡/,
      reply: '不塞一段话了，直接给你一张卡：查到几处待改，每条都能点。',
      calls: (ctx) => {
        const findings = ctx.context.analysis?.findings ?? [];
        const rows: string[] = [];
        const components: Array<Record<string, unknown>> = [];

        findings.slice(0, 3).forEach((finding, index) => {
          const n = index + 1;
          rows.push(`f-${n}`);
          components.push({ id: `f-${n}`, component: 'row', children: [`f-${n}-text`, `f-${n}-btn`] });
          components.push({ id: `f-${n}-text`, component: 'text', text: finding.title });
          components.push({
            id: `f-${n}-btn`,
            component: 'button',
            label: '选中这几处',
            // 元素 id 是工具口径的（`e1` / `c2`），这里的卡片只负责喊一声
            action: { kind: 'canvas', command: 'select', ids: finding.elementIds.slice(0, 12) },
          });
        });
        if (rows.length === 0) {
          rows.push('clean');
          components.push({ id: 'clean', component: 'text', text: '没查出问题 —— 这张图画得挺干净。', tone: 'ok' });
        }

        rows.push('sep');
        components.push({ id: 'sep', component: 'divider' });
        rows.push('act');
        components.push({ id: 'act', component: 'row', children: ['act-fix', 'act-undo'] });
        const canTidy = ctx.context.summary.canvasId !== GUIDE_ID && ctx.context.summary.elementCount > 1;
        components.push({
          id: 'act-fix',
          component: 'button',
          tone: 'ok',
          label: canTidy ? '整理画布布局' : '查看画布概况',
          action: { kind: 'ask', text: canTidy ? '整理一下画布布局' : '说说画布上有什么' },
        });
        components.push({
          id: 'act-undo',
          component: 'button',
          label: '撤销一步',
          action: { kind: 'canvas', command: 'undo' },
        });
        components.push({ id: 'root', component: 'card', text: '画布体检', children: rows });

        return [
          {
            id: ctx.nextCallId(),
            name: 'render_surface',
            arguments: { surface: { title: '画布体检', root: 'root', components } },
          },
        ];
      },
    },
    {
      name: 'inspect',
      match: /有什么|画布上|看看|总结|分析|讲什么|在说什么|多乱/,
      reply: (ctx) => describeCanvas(ctx.context),
    },
  ];
}

/* ============================================================ Runtime ==== */

/**
 * 离线 Mock Runtime。
 *
 * 它不是「假装会思考」：它读真实的 `CanvasContext`、发真实的 tool call、看真实的工具结果，
 * 事件顺序和真实 Runtime 完全一致。所以接真实模型时，上面所有代码一行都不用改。
 */
export function createMockRuntime(options: MockRuntimeOptions = {}): AgentRuntime {
  const rules = options.rules ?? defaultMockRules();
  const chunkSize = Math.max(1, options.chunkSize ?? 6);
  const delayMs = Math.max(0, options.delayMs ?? 0);

  let runSeq = 0;

  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  async function* streamText(text: string): AsyncGenerator<AgentEvent> {
    for (let i = 0; i < text.length; i += chunkSize) {
      yield { type: 'text_delta', text: text.slice(i, i + chunkSize) };
      if (delayMs > 0) await sleep(delayMs);
    }
  }

  return {
    id: 'mock-agent',
    kind: 'mock',
    displayName: 'Mock Agent（离线规则）',
    capabilities: { streaming: true, toolCalling: true },

    async *run(input: AgentRunInput): AsyncGenerator<AgentEvent> {
      const aborted = (): boolean => input.signal?.aborted === true;
      runSeq += 1;
      let callSeq = 0;
      const nextCallId = (): string => {
        callSeq += 1;
        return `call-${runSeq}-${callSeq}`;
      };

      yield { type: 'status', status: 'thinking' };
      if (aborted()) {
        yield { type: 'done', reason: 'aborted' };
        return;
      }

      const lastUser = lastIndexOfRole(input.messages, 'user');
      const lastTool = lastIndexOfRole(input.messages, 'tool');
      const userMessage = lastUser >= 0 ? input.messages[lastUser]! : undefined;
      const userText = userMessage?.role === 'user' ? userMessage.content : '';

      /* ---- 情况一：刚拿到工具结果，该收尾了 ---- */
      if (lastTool > lastUser) {
        const text = followUpText(input.messages);
        yield* streamText(text);
        if (aborted()) {
          yield { type: 'done', reason: 'aborted' };
          return;
        }
        yield { type: 'message', message: { role: 'assistant', content: text } };
        yield { type: 'done', reason: 'complete' };
        return;
      }

      /* ---- 情况二：按用户这轮说的话挑规则 ---- */
      // 明确的便签命令中，冒号后的文字是内容，不能把「删除」「流程」等当作另一条命令。
      const intent = /^(帮我)?(记一下|记一条|备注一下|加(一个|个)?便签|新增(一个|个)?便签)[：:]/u.exec(userText);
      const command = !options.rules && intent ? intent[0] : userText;
      const rule = rules.find((r) => new RegExp(r.match.source, r.match.flags.replace(/g/gu, '')).test(command));

      const ctx: MockRuleContext = { text: userText, context: input.context, nextCallId, mode: input.mode };

      if (rule?.plan !== undefined && input.mode === 'plan_then_execute') {
        const steps = typeof rule.plan === 'function' ? rule.plan(ctx) : rule.plan;
        yield {
          type: 'plan',
          steps: steps.map((text, i) => ({
            id: `step-${i + 1}`,
            text,
            status: i === 0 ? ('in_progress' as const) : ('pending' as const),
          })),
        };
      }

      const reply = rule === undefined ? NO_MATCH_REPLY : typeof rule.reply === 'function' ? rule.reply(ctx) : rule.reply;
      yield* streamText(reply);
      if (aborted()) {
        yield { type: 'done', reason: 'aborted' };
        return;
      }

      const available = new Set(input.tools.map((t) => t.name));
      const calls = (rule?.calls?.(ctx) ?? []).filter((c) => available.has(c.name));

      if (calls.length > 0) {
        yield { type: 'status', status: 'calling_tool' };
        for (const call of calls) {
          if (aborted()) {
            yield { type: 'done', reason: 'aborted' };
            return;
          }
          yield {
            type: 'tool_call',
            call,
            view: {
              callId: call.id,
              name: call.name,
              title: TOOL_TITLES[call.name] ?? call.name,
              arguments: call.arguments,
              // 审批与否由 session 决定 —— runtime 手里没有 registry，不知道 requiresConfirmation。
              status: 'running',
            },
          };
        }
      }

      const message: AgentMessage =
        calls.length > 0
          ? { role: 'assistant', content: reply, toolCalls: calls }
          : { role: 'assistant', content: reply };

      yield { type: 'message', message };
      yield { type: 'done', reason: 'complete' };
    },
  };
}
