import { renderSkills, type AgentSkill } from '../skills';
import type {
  AgentError,
  AgentEvent,
  AgentMessage,
  AgentRunInput,
  AgentRuntime,
  CanvasContext,
  ElementDigest,
  ElementTreeNode,
  JsonSchema,
  RuntimeConfig,
  ToolCall,
  ToolCallView,
} from '../protocol';
import type { AnalysisReport } from '../analysis';
import { joinUrl, upstreamFor } from './upstream';

/* ============================================================== 常量 ==== */

/** 没配 baseUrl 时的默认值。 */
export const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

/**
 * 提示词里最多列几条体检结论。
 * 再多也不会让模型更主动，只会挤掉真正该说的话 —— 想全看的模型可以自己调 review_canvas。
 */
export const PROMPT_ANALYSIS_LIMIT = 3;

/**
 * 剩几步的时候提醒模型收尾。
 *
 * 不说的话，模型会一直开新的头，然后被闸门硬生生截断 —— 用户看到的是
 * 「话说到一半没了」。提前一句，它能自己决定先做完哪件、把没做的讲清楚。
 */
export const LOW_STEP_WARNING = 3;

/** 除了这些，别的都用不到 —— 少读一个字段就少一个版本差异。 */
const LIVENESS = 20_000;

/* ========================================================= 提示词 ==== */

const TYPE_LABEL: Record<string, string> = {
  text: '文本',
  shape: '形状',
  note: '便签',
  connector: '连线',
};

const SHAPE_LABEL: Record<string, string> = {
  rect: '矩形',
  rounded: '圆角矩形',
  ellipse: '椭圆',
  diamond: '菱形',
  triangle: '三角形',
  hexagon: '六边形',
  cylinder: '圆柱',
};

/** 一个元素写成一行。id 放最前面并加方括号，模型引用时照着抄就行。 */
function digestBody(d: ElementDigest): string {
  const parts: string[] = [`[${d.id}]`, TYPE_LABEL[d.type] ?? d.type];
  if (d.shape !== undefined) parts.push(SHAPE_LABEL[d.shape] ?? d.shape);
  if (d.text !== '') parts.push(`「${d.text}」`);
  // 连线的位置由两端算出来，写它的 bounding box 只会让人困惑。
  if (d.type !== 'connector') {
    parts.push(`位置 ${Math.round(d.bounds.x)},${Math.round(d.bounds.y)}`);
    parts.push(`尺寸 ${Math.round(d.bounds.width)}×${Math.round(d.bounds.height)}`);
  }
  if (d.degree > 0) parts.push(`连着 ${d.degree} 条线`);
  return parts.join(' ');
}

/**
 * 把上下文里出现的元素列成清单，树用缩进表达层级。
 *
 * ⚠️ 这一节不是装饰。第一次接真模型时，它想用 relativeTo 把新节点放到已有节点
 * 下面，于是**猜**了一个 id「title」，整批创建失败。原因不是模型笨 ——
 * 是提示词里从头到尾没出现过任何元素 id。模型看不见的东西，它就只能编。
 */
/**
 * 把体检结论渲染成提示词里的几行。
 * 没有结论就返回空数组 —— 干净画布不该被硬塞一段「你很干净」的废话。
 */
function renderAnalysis(report: AnalysisReport | undefined): string[] {
  if (report === undefined || report.findings.length === 0) return [];
  const shown = report.findings.slice(0, PROMPT_ANALYSIS_LIMIT);
  const lines = shown.map((f, i) => {
    const tag = f.severity === 'warn' ? '建议改' : '可以看看';
    return `${i + 1}. [${tag}] ${f.title}（${f.elementIds.join('、')}）${f.suggestion}`;
  });
  if (report.findings.length > shown.length) {
    lines.push(
      `一共 ${report.findings.length} 处，上面是最值得先看的 ${shown.length} 处，` +
        '其余的用 review_canvas 看。',
    );
  }
  return lines;
}

function renderElementList(context: CanvasContext): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();

  const walk = (nodes: readonly ElementTreeNode[], depth: number): void => {
    for (const node of nodes) {
      if (!seen.has(node.element.id)) {
        seen.add(node.element.id);
        lines.push(`${'  '.repeat(depth)}- ${digestBody(node.element)}`);
      }
      walk(node.children, depth + 1);
    }
  };
  walk(context.tree.roots, 0);

  // 树没覆盖到的（附近的、选中的）补在后面，同一个元素只列一次。
  for (const item of context.nearby.items) {
    if (seen.has(item.element.id)) continue;
    seen.add(item.element.id);
    lines.push(`- ${digestBody(item.element)}`);
  }
  for (const element of context.selected.elements) {
    if (seen.has(element.id)) continue;
    seen.add(element.id);
    lines.push(`- ${digestBody(element)}`);
  }
  for (const conn of context.connectors ?? []) {
    if (seen.has(conn.id)) continue;
    seen.add(conn.id);
    const labelPart = conn.label === '' ? '' : `「${conn.label}」`;
    lines.push(`- [${conn.id}] 连线 ${conn.from}→${conn.to}${labelPart}`);
  }

  if (context.tree.hasCycle) {
    lines.push('（有的连线绕成了环，上面的缩进没有把所有关系都表达出来）');
  }

  return lines;
}

/**
 * 把裁剪过的 CanvasContext 拼成系统提示。
 *
 * 这个函数是「Agent 能不能看见画布」的最后一米 —— 上下文构建器算得再准，
 * 不写进提示词模型也看不见。所以每条事实都要写成模型能直接用的中文句子，
 * 而不是把 JSON 塞进去让它自己猜。
 */
export function buildSystemPrompt(
  context: CanvasContext,
  stepsLeft?: number,
  actor?: string,
  skills: readonly AgentSkill[] = [],
): string {
  const s = context.summary;
  const lines: string[] = [];

  lines.push('你是「智能画布」里的 AI 助手。用户在一块无限画布上画图，你负责看懂它、改它。');
  if (actor !== undefined && actor.startsWith('user:')) {
    // 多人协同下这条有用：日志里可能有好几个人的操作，
    // 模型得知道「现在说话的是谁」才说得出「是你刚改的」还是「是别人改的」。
    lines.push(`正在和你说话的人叫「${actor.slice('user:'.length)}」。画布上可能有别人的改动 —— 操作日志里写着每一笔是谁改的，说的时候要分清。`);
  }
  lines.push('');
  lines.push('## 你能看到的画布');
  lines.push(`- 标题：${s.title === '' ? '（未命名）' : s.title}`);
  lines.push(`- 元素总数：${s.elementCount}`);

  const counts = Object.entries(s.countsByType)
    .filter(([, n]) => n > 0)
    .map(([type, n]) => `${n} 个${TYPE_LABEL[type] ?? type}`);
  lines.push(`- 按类型：${counts.length === 0 ? '（画布是空的）' : counts.join('、')}`);

  if (s.textDigest !== '') lines.push(`- 内容大意：${s.textDigest}`);
  if (s.contentBounds !== null) {
    const b = s.contentBounds;
    lines.push(`- 内容范围：x ${Math.round(b.x)}~${Math.round(b.x + b.width)}，y ${Math.round(b.y)}~${Math.round(b.y + b.height)}`);
  }

  // 屏幕有多大只有界面知道。不说这一句，模型把新元素摆在「现有内容右边」时
  // 很容易摆到屏幕外面去 —— 用户点了发送，什么也看不见。
  const vis = context.visibleBounds;
  if (vis !== undefined) {
    const right = Math.round(vis.x + vis.width);
    const bottom = Math.round(vis.y + vis.height);
    lines.push(
      `- 用户现在看到的范围：x ${Math.round(vis.x)}~${right}，y ${Math.round(vis.y)}~${bottom}` +
        '（新元素要放在这块里面。这块已经被现有内容占住时，就往现有内容的下方延伸，' +
        '不要为了「不跟旧内容挤在一起」一路往右侧排到屏幕外 —— 用户看不见的等于没做，' +
        '要挪位置让他自己拖比看不见强。）',
    );
  }

  // 选中是最高优先级的信号：用户「指着」的东西，一定要让模型知道。
  if (context.selected.ids.length > 0) {
    lines.push('');
    lines.push('## 用户当前选中的元素');
    lines.push(context.selected.ids.join('、'));
    if (context.selected.internalConnectors.length > 0) {
      const conns = context.selected.internalConnectors
        .map((c) => `${c.from}→${c.to}${c.label === '' ? '' : `（${c.label}）`}`)
        .join('，');
      lines.push(`它们之间连着：${conns}`);
    }
  }

  const elementLines = renderElementList(context);
  if (elementLines.length > 0) {
    lines.push('');
    lines.push('## 画布上的元素');
    lines.push('引用已有元素时，用下面方括号里的 id（`[s1]` 就是 s1）。**不要自己编 id 或者名字** —— 编出来的找不到，那一次工具调用会整个失败。');
    lines.push(...elementLines);
  }

  // 被裁剪过必须说出来。不说的话模型会以为自己看到了整张画布，
  // 然后理直气壮地回答「画布上只有这些」。
  if (s.truncated) {
    lines.push('');
    lines.push(
      `⚠️ 上面的内容**不完整**：为了控制长度，还有 ${s.droppedCount} 个元素没有列出来。` +
        '在被问到画布全貌时，要说清楚你看到的是一部分。',
    );
  }

  const analysisLines = renderAnalysis(context.analysis);
  if (analysisLines.length > 0) {
    lines.push('');
    lines.push('## 画布上可以提的地方');
    lines.push(...analysisLines);
    lines.push(
      '这几条是背景信息，不是任务。用户没问的时候最多提一句就够，别打断他正在做的事；' +
        '他问「有什么问题」「帮我看看」时就直接讲这些。',
    );
  }

  lines.push('');
  lines.push('## 怎么做事');
  lines.push('1. 改画布**只能**通过工具。不要在回复里说「我已经帮你改好了」却不调工具。');
  lines.push('2. 坐标不用你算。要用相对位置时，用 relativeTo 指向上面方括号里的 id（同一个批次里刚建的元素则用 ref），由画布自己算 —— 别自己估坐标，估出来会叠在一起。');
  lines.push('3. 一次改多个相关元素时，把它们放进**同一次**工具调用 —— 那才是用户按一次撤销能整体退掉的一个单位。');
  lines.push('4. 工具报错时，错误信息里写了「哪个字段错了、该改成什么」，照着改再试一次。');
  lines.push('5. 回复用中文，简短。说清楚你改了什么，不要复述工具返回值。');
  lines.push('6. 用纯文本说话，不要写 Markdown（`**`、`#`、`-` 这些符号会原样显示给用户看）。');
  lines.push('7. 连线要不要箭头，看它表达什么：有先后、有流向的（流程图、数据流、跳转）留箭头（默认就是）；只表示「属于一起、有关联」的（组织结构图、分类归属、思维导图分支）写 arrow: "none" —— 什么都带箭头，读的人分不出哪条是流程、哪条只是归属。');
  lines.push('8. 用户说画布「乱」「挤在一起」「东一块西一块」「帮我理一下」，直接调 tidy_canvas —— 它会先算谁跟谁是一伙的，再把每一伙摆成一块，整件事算一条可撤销的改动。不要一个个挪，也不要只用 arrange_elements 在原来的错位置上对齐。只是「差一点没对齐」「有几处重叠」这种局部小毛病才用 arrange_elements。');

  lines.push(...renderSkills(skills));

  // 计划：三步以上的事才值得先排 —— 一句话能做完的被逼着排计划只是多一步噪音。
  lines.push('');
  lines.push('## 什么时候先排个计划');
  lines.push(
    '要做的事**三步以上**（比如「画一张有分支的流程图」「把这张画布整理一遍」），先用 set_plan 把打算分几步写下来，每步一句短话；用户在执行前能看见它、也能拦下来。',
  );
  lines.push('一句话就能做完的（画一个框、删一个元素、查一下某个东西）不要排计划 —— 那只是多一步噪音。');

  if (stepsLeft !== undefined && stepsLeft <= LOW_STEP_WARNING) {
    lines.push('');
    lines.push('## 步数快用完');
    lines.push(
      `这一轮的工具调用还剩 ${stepsLeft} 步，用完我会被强制停下（已经做好的都留在画布上，不会白做）。`,
    );
    lines.push(
      '所以：先把手上这件事**做完**，别再开新的头。做完之后用一句话说清还剩什么没做，让用户说「继续」。',
    );
  }

  return lines.join('\n');
}

/* ====================================================== 消息序列化 ==== */

export interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type OpenAIMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: OpenAIToolCall[] }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };

/**
 * 工具返回值怎么念给模型听。
 *
 * 特意做成 JSON 而不是一句中文：模型对结构化结果更不容易误读，
 * 尤其是失败时能直接看到 `code`。
 */
function serializeToolResult(result: Extract<AgentMessage, { role: 'tool' }>['result']): string {
  if (result.ok) {
    return JSON.stringify({ ok: true, message: result.message, data: result.data });
  }
  return JSON.stringify({
    ok: false,
    code: result.error.code,
    message: result.message,
    error: result.error.message,
    details: result.error.details,
  });
}

/** 把内部消息序列化成 OpenAI 的 messages 数组。第一条固定是 system。 */
export function toOpenAIMessages(
  messages: readonly AgentMessage[],
  systemPrompt: string,
): OpenAIMessage[] {
  const out: OpenAIMessage[] = [{ role: 'system', content: systemPrompt }];

  const pushTool = (callId: string, name: string, content: string): void => {
    out.push({ role: 'tool', tool_call_id: callId, name, content });
  };

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    switch (message.role) {
      case 'system':
        out.push({ role: 'system', content: message.content });
        break;

      case 'user': {
        const ids = message.attachment?.selectedIds ?? [];
        const suffix = ids.length > 0 ? `\n\n（我选中了这些元素：${ids.join('、')}）` : '';
        out.push({ role: 'user', content: `${message.content}${suffix}` });
        break;
      }

      case 'assistant': {
        const calls = message.toolCalls ?? [];
        if (calls.length === 0) {
          out.push({ role: 'assistant', content: message.content });
          break;
        }
        out.push({
          role: 'assistant',
          content: message.content,
          tool_calls: calls.map((call) => ({
            id: call.id,
            type: 'function' as const,
            function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
          })),
        });

        // 紧随其后的 tool 消息是这批调用的回执。按 tool_calls 的顺序重新排，
        // 缺的那条补成「没执行」——
        // 「发出去的 tool_calls 必须条条有 tool 回执、且必须紧跟其后」是这类
        // 接口的硬规矩，少一条整轮 400。而少一条很常见：用户点了停止、步数到顶、
        // 或者上一轮挂在审批点还没跑完就被新消息顶掉了。与其让**下一轮**莫名其妙
        // 地报错，不如当场告诉模型那条调用没跑成。
        const wanted = new Set(calls.map((call) => call.id));
        const answered = new Map<string, AgentMessage>();
        let cursor = index + 1;
        while (cursor < messages.length && messages[cursor]!.role === 'tool') {
          const toolMessage = messages[cursor]!;
          if (toolMessage.role !== 'tool' || !wanted.has(toolMessage.callId)) break;
          answered.set(toolMessage.callId, toolMessage);
          cursor += 1;
        }
        for (const call of calls) {
          const toolMessage = answered.get(call.id);
          if (toolMessage !== undefined && toolMessage.role === 'tool') {
            pushTool(call.id, toolMessage.name, serializeToolResult(toolMessage.result));
          } else {
            pushTool(
              call.id,
              call.name,
              JSON.stringify({
                ok: false,
                error: {
                  code: 'ABORTED',
                  message: '这条工具调用没有执行完（这一轮被中止或者到了步数上限），画布没有被它改动。',
                },
              }),
            );
          }
        }
        index = cursor - 1;
        break;
      }

      case 'tool':
        // 正常情况上面已经消费掉了；走到这儿说明它没有配对的 assistant
        // （手写的历史、旧版本存下来的记录）。丢掉会让后面的工具消息错位，
        // 保留又对不上任何 tool_call —— 直接跳过最安全。
        break;
    }
  }

  return out;
}

/* ======================================================== 请求体 ==== */

export interface OpenAIRequestBody {
  model: string;
  messages: OpenAIMessage[];
  stream: true;
  tools?: Array<{ type: 'function'; function: { name: string; description: string; parameters: JsonSchema } }>;
  temperature?: number;
  max_tokens?: number;
}

export function buildRequestBody(
  input: AgentRunInput,
  config: RuntimeConfig,
  systemPrompt: string,
): OpenAIRequestBody {
  const body: OpenAIRequestBody = {
    model: config.model,
    messages: toOpenAIMessages(input.messages, systemPrompt),
    stream: true,
  };

  // 空数组不发。有的网关见到 `tools: []` 会直接 400，而「这次没有工具可用」
  // 用「不发这个字段」表达就够了。
  if (input.tools.length > 0) {
    body.tools = input.tools.map((tool) => ({
      type: 'function' as const,
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
  }

  // 没配就不发 —— 发 null 会被一些网关当成非法值，不发则用服务端默认。
  if (config.temperature !== undefined) body.temperature = config.temperature;
  if (config.maxTokens !== undefined) body.max_tokens = config.maxTokens;

  return body;
}

// `joinUrl` 挪到 upstream.ts（和 `upstreamFor` 放一起）；这里转出去，旧引用照旧。
export { joinUrl };

/* ====================================================== SSE 解析 ==== */

export interface SSEChunk {
  events: string[];
  rest: string;
}

/**
 * 从缓冲区里切出**完整**的 SSE 帧，半条留在 rest 里等下一个数据块。
 *
 * 这件事必须自己做而不能用 `response.body` 直接喂 JSON.parse：
 * 一个帧可能被 TCP 切在任意位置（`data: {"cho` 就断了），
 * 也可能一次到三条。切错的表现是「随机丢字」或「偶尔解析失败」。
 */
export function splitSSE(buffer: string): SSEChunk {
  const normalized = buffer.replace(/\r\n/gu, '\n');
  const pieces = normalized.split('\n\n');
  const rest = pieces.pop() ?? '';
  const events: string[] = [];

  for (const piece of pieces) {
    const dataLines: string[] = [];
    for (const line of piece.split('\n')) {
      if (!line.startsWith('data:')) continue; // 注释行（`: ping`）、event:、id: 都不关心
      dataLines.push(line.slice(5).replace(/^ /u, ''));
    }
    if (dataLines.length === 0) continue;
    events.push(dataLines.join('\n'));
  }

  return { events, rest };
}

/* ==================================================== 流式累加器 ==== */

interface ToolCallDraft {
  id: string;
  name: string;
  argsText: string;
}

interface DeltaState {
  content: string;
  drafts: ToolCallDraft[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 吃掉一个 `choices[0].delta`，返回这次新增的正文。
 *
 * 工具调用的参数是**分片**到达的（`{"elem` + `ents":[]}`），
 * 所以必须按 index 攒，不能每片都当成一个完整调用。
 */
function applyDelta(state: DeltaState, delta: unknown): string {
  if (!isRecord(delta)) return '';
  let added = '';

  if (typeof delta.content === 'string' && delta.content !== '') {
    state.content += delta.content;
    added = delta.content;
  }

  if (Array.isArray(delta.tool_calls)) {
    for (const raw of delta.tool_calls) {
      if (!isRecord(raw)) continue;
      const index = typeof raw.index === 'number' && Number.isInteger(raw.index) ? raw.index : 0;
      // 防止畸形分片把 drafts 数组撑爆或写到负数下标
      if (index < 0 || index > 64) continue;
      while (state.drafts.length <= index) state.drafts.push({ id: '', name: '', argsText: '' });
      const draft = state.drafts[index]!;

      if (typeof raw.id === 'string' && raw.id !== '') draft.id = raw.id;

      if (isRecord(raw.function)) {
        if (typeof raw.function.name === 'string' && raw.function.name !== '') {
          draft.name = raw.function.name;
        }
        if (typeof raw.function.arguments === 'string') draft.argsText += raw.function.arguments;
      }
    }
  }

  return added;
}

interface FinalizedCalls {
  calls: ToolCall[];
  broken: string[];
}

/** 攒完的草稿 → 真的工具调用。参数不是合法 JSON 的会被丢掉并记下来。 */
function finalizeCalls(drafts: readonly ToolCallDraft[], nextId: () => string): FinalizedCalls {
  const calls: ToolCall[] = [];
  const broken: string[] = [];

  for (const draft of drafts) {
    // 空壳（只有 index、没有名字）直接跳过 —— 有的网关会先发一个占位。
    if (draft.name === '') continue;

    let args: unknown = {};
    if (draft.argsText.trim() !== '') {
      try {
        args = JSON.parse(draft.argsText) as unknown;
      } catch {
        broken.push(draft.name);
        continue;
      }
    }

    calls.push({ id: draft.id === '' ? nextId() : draft.id, name: draft.name, arguments: args });
  }

  return { calls, broken };
}

/** 非流式响应里 `choices[0].message` → 同一套草稿结构。 */
function draftsFromMessage(message: unknown): ToolCallDraft[] {
  if (!isRecord(message) || !Array.isArray(message.tool_calls)) return [];
  const drafts: ToolCallDraft[] = [];
  for (const raw of message.tool_calls) {
    if (!isRecord(raw)) continue;
    const fn = isRecord(raw.function) ? raw.function : {};
    drafts.push({
      id: typeof raw.id === 'string' ? raw.id : '',
      name: typeof fn.name === 'string' ? fn.name : '',
      argsText: typeof fn.arguments === 'string' ? fn.arguments : '',
    });
  }
  return drafts;
}

function firstChoice(json: unknown): Record<string, unknown> | null {
  if (!isRecord(json) || !Array.isArray(json.choices)) return null;
  const first = json.choices[0];
  return isRecord(first) ? first : null;
}

/* ========================================================== 错误 ==== */

function truncate(text: string, max = 200): string {
  const clean = text.replace(/\s+/gu, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** 尽量从错误响应体里抠出人话，抠不到就返回空串。 */
function errorDetail(text: string): string {
  try {
    const json = JSON.parse(text) as unknown;
    if (isRecord(json)) {
      const err = json.error;
      if (isRecord(err) && typeof err.message === 'string') return truncate(err.message);
      if (typeof json.message === 'string') return truncate(json.message);
    }
  } catch {
    /* 不是 JSON 就当纯文本看 */
  }
  return truncate(text);
}

export function errorForStatus(status: number, body: string): AgentError {
  const detail = errorDetail(body);
  const tail = detail === '' ? '' : `：${detail}`;

  if (status === 401 || status === 403) {
    return {
      code: 'NO_API_KEY',
      message: `模型服务拒绝了这枚 API Key（HTTP ${status}）${tail}。检查一下 key 有没有复制全、有没有过期。`,
      recoverable: false,
    };
  }
  if (status === 429) {
    return {
      code: 'RATE_LIMITED',
      message: `请求太频繁或者额度用完了（HTTP 429）${tail}。等一会儿再试。`,
      recoverable: true,
    };
  }
  return {
    code: 'MODEL_ERROR',
    message: `模型服务返回 HTTP ${status}${tail}`,
    // 4xx 是我们自己请求有问题，重试还是同样的错；5xx 才有重试价值。
    recoverable: status >= 500,
  };
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/* ======================================================== Runtime ==== */

const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 1;
const DEFAULT_RETRY_DELAY_MS = 300;
const MAX_RETRY_AFTER_MS = 5_000;

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function retryDelayFromResponse(response: Response, attempt: number, baseMs: number): number {
  const header = response.headers.get('retry-after');
  if (header !== null && header.trim() !== '') {
    const seconds = Number(header.trim());
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1000));
    }
  }
  return Math.min(MAX_RETRY_AFTER_MS, baseMs * 2 ** attempt);
}

/** 可中断的延时等待：用户点停止时立刻唤醒退出。 */
function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted === true) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

class StreamIdleTimeoutError extends Error {
  constructor(ms: number) {
    super(`模型响应超时（超过 ${Math.max(1, Math.round(ms / 1000))} 秒未收到新数据）`);
    this.name = 'StreamIdleTimeoutError';
  }
}

async function readChunkWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (idleTimeoutMs <= 0) return reader.read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new StreamIdleTimeoutError(idleTimeoutMs)), idleTimeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface OpenAIRuntimeOptions {
  /** 换掉 fetch，测试用。 */
  fetchImpl?: typeof fetch;
  /** 首包或流式两块之间的最大空闲毫秒数（默认 60s；0 表示不限）。 */
  idleTimeoutMs?: number;
  /** 对 429/502/503/504 与网络瞬断的最大自动重试次数（默认 1）。 */
  maxRetries?: number;
  /** 重试退避基础延时毫秒数（默认 300ms）。 */
  retryDelayMs?: number;
}

/**
 * 任何「OpenAI 兼容」的服务都能接：OpenAI 自己、国内的网关、
 * 本地跑的 vLLM / Ollama，只要它认 `/chat/completions`。
 *
 * 换供应商不用改界面、不用改 session —— 这正是 AgentRuntime 这层抽象存在的意义。
 */
export function createOpenAIRuntime(
  config: RuntimeConfig,
  options: OpenAIRuntimeOptions = {},
): AgentRuntime {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const baseUrl = config.baseUrl ?? DEFAULT_BASE_URL;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
  const runtimeSeq = { n: 0 };

  return {
    id: `openai:${config.model}`,
    kind: 'real',
    displayName: `${config.model}（OpenAI 兼容）`,
    capabilities: { streaming: true, toolCalling: true },

    async *run(input: AgentRunInput): AsyncGenerator<AgentEvent> {
      const aborted = (): boolean => input.signal?.aborted === true;
      runtimeSeq.n += 1;
      let callSeq = 0;
      const nextId = (): string => {
        callSeq += 1;
        return `call-${runtimeSeq.n}-${callSeq}`;
      };

      const fail = (error: AgentError): AgentEvent[] => [
        { type: 'error', error },
        { type: 'done', reason: 'aborted' },
      ];

      yield { type: 'status', status: 'thinking' };
      if (aborted()) {
        yield { type: 'done', reason: 'aborted' };
        return;
      }

      const apiKey = (config.apiKey ?? '').trim();
      if (apiKey === '') {
        // 连不上是小事，报错说清「去配 key」是大事。
        for (const event of fail({
          code: 'NO_API_KEY',
          message: '还没有配 API Key。打开右上角的模型设置，把 key 填进去就能用真模型了。',
          recoverable: false,
        })) {
          yield event;
        }
        return;
      }

      const body = buildRequestBody(input, config, buildSystemPrompt(input.context, input.maxToolSteps, input.actor, input.skills));
      const endpoint = upstreamFor(baseUrl, '/chat/completions');
      const requestInitBase: RequestInit = {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          authorization: `Bearer ${apiKey}`,
          ...endpoint.headers,
        },
        body: JSON.stringify(body),
      };

      let response: Response | null = null;
      let lastFetchError: unknown = null;

      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        if (aborted()) {
          yield { type: 'done', reason: 'aborted' };
          return;
        }
        const reqController = new AbortController();
        const forwardAbort = (): void => reqController.abort();
        input.signal?.addEventListener('abort', forwardAbort, { once: true });
        let timedOut = false;
        const timeoutTimer =
          idleTimeoutMs > 0
            ? setTimeout(() => {
                timedOut = true;
                reqController.abort();
              }, idleTimeoutMs)
            : undefined;
        try {
          const candidate = await doFetch(endpoint.url, {
            ...requestInitBase,
            signal: reqController.signal,
          });
          if (candidate.ok || !isRetryableStatus(candidate.status) || attempt >= maxRetries) {
            response = candidate;
            break;
          }
          const delay = retryDelayFromResponse(candidate, attempt, retryDelayMs);
          void candidate.body?.cancel().catch(() => undefined);
          await sleepWithSignal(delay, input.signal);
        } catch (err) {
          if (aborted()) {
            yield { type: 'done', reason: 'aborted' };
            return;
          }
          lastFetchError = timedOut ? new StreamIdleTimeoutError(idleTimeoutMs) : err;
          if (attempt >= maxRetries) break;
          await sleepWithSignal(Math.min(MAX_RETRY_AFTER_MS, retryDelayMs * 2 ** attempt), input.signal);
        } finally {
          if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
          input.signal?.removeEventListener('abort', forwardAbort);
        }
      }

      if (aborted()) {
        yield { type: 'done', reason: 'aborted' };
        return;
      }

      if (response === null) {
        for (const event of fail({
          code: 'MODEL_ERROR',
          message: `连不上模型服务（${describe(lastFetchError)}）。检查网络，或者确认 baseUrl 写对了。`,
          recoverable: true,
          cause: lastFetchError,
        })) {
          yield event;
        }
        return;
      }

      if (!response.ok) {
        let text = '';
        try {
          text = await response.text();
        } catch {
          /* 连错误详情都读不出来，那就只报状态码 */
        }
        for (const event of fail(errorForStatus(response.status, text))) {
          yield event;
        }
        return;
      }

      const state: DeltaState = { content: '', drafts: [] };
      let sawDone = false;

      const consumePayloads = (payloads: readonly string[]): string[] => {
        const deltas: string[] = [];
        for (const payload of payloads) {
          if (payload === '[DONE]') {
            sawDone = true;
            break;
          }
          let chunk: unknown;
          try {
            chunk = JSON.parse(payload) as unknown;
          } catch {
            continue; // 单帧坏了不影响后面的帧
          }
          const choice = firstChoice(chunk);
          if (choice === null) continue;
          const added = applyDelta(state, choice.delta);
          if (added !== '') deltas.push(added);
        }
        return deltas;
      };

      const contentType = response.headers.get('content-type') ?? '';
      const streamable = contentType.includes('text/event-stream') && response.body !== null;

      if (!streamable) {
        /* ---- 兜底：有的网关无视 stream:true，直接回一坨 JSON ---- */
        let json: unknown;
        try {
          json = JSON.parse(await response.text()) as unknown;
        } catch {
          for (const event of fail({
            code: 'BAD_OUTPUT',
            message: '模型返回的内容既不是事件流也不是 JSON，没法解析。',
            recoverable: true,
          })) {
            yield event;
          }
          return;
        }
        const choice = firstChoice(json);
        const message = isRecord(choice?.message) ? choice.message : {};
        if (typeof message.content === 'string') state.content = message.content;
        state.drafts = draftsFromMessage(message);

        // 流式那一路是边收边发 text_delta 的，这里整段文字一次到手，
        // 就得补发一个 —— 界面靠 text_delta 攒正文，只发 message 的话用户看到的是一片空白。
        if (state.content !== '') yield { type: 'text_delta', text: state.content };
      } else {
        /* ------------------------- 正常流式 ------------------------- */
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let streamError: unknown = null;

        try {
          for (;;) {
            // 检查在最前面：用户按了停止就立刻收手，不要再等下一个数据块
            // ——有的流会一直挂着不结束，等着等着界面就卡死了。
            if (aborted()) {
              void reader.cancel().catch(() => undefined);
              yield { type: 'done', reason: 'aborted' };
              return;
            }

            const { done, value } = await readChunkWithTimeout(reader, idleTimeoutMs);
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const { events, rest } = splitSSE(buffer);
            buffer = rest;

            for (const text of consumePayloads(events)) {
              yield { type: 'text_delta', text };
            }

            if (sawDone) break;
          }

          // EOF 时 flush TextDecoder 尾部字节，并解析未以空行结尾的残留帧，防止尾字或工具参数截断。
          if (!sawDone && !aborted()) {
            buffer += decoder.decode();
            if (buffer.trim() !== '') {
              const { events } = splitSSE(`${buffer}\n\n`);
              for (const text of consumePayloads(events)) {
                yield { type: 'text_delta', text };
              }
            }
          }
        } catch (err) {
          streamError = err;
        } finally {
          void reader.cancel().catch(() => undefined);
        }

        if (aborted()) {
          yield { type: 'done', reason: 'aborted' };
          return;
        }
        if (streamError !== null) {
          for (const event of fail({
            code: 'MODEL_ERROR',
            message: `流式读取中断（${describe(streamError)}）。`,
            recoverable: true,
            cause: streamError,
          })) {
            yield event;
          }
          return;
        }
      }

      /* ------------------------- 收尾：把工具调用发出去 ------------------------- */
      const { calls, broken } = finalizeCalls(state.drafts, nextId);

      for (const name of broken) {
        yield {
          type: 'error',
          error: {
            code: 'BAD_OUTPUT',
            message: `模型给 ${name} 的参数不是合法 JSON，这一次调用被丢掉了。`,
            recoverable: true,
          },
        };
      }

      if (state.content === '' && calls.length === 0) {
        if (broken.length === 0) {
          yield {
            type: 'error',
            error: {
              code: 'BAD_OUTPUT',
              message: '模型这一轮什么都没返回（既没有文字也没有工具调用）。换个说法再试一次。',
              recoverable: true,
            },
          };
        }
        yield { type: 'done', reason: 'aborted' };
        return;
      }

      if (calls.length > 0) {
        yield { type: 'status', status: 'calling_tool' };
        for (const call of calls) {
          if (aborted()) {
            yield { type: 'done', reason: 'aborted' };
            return;
          }
          // title 先用工具名占位 —— runtime 手里没有 registry，不知道中文短名。
          // session 拿到之后会用 registry 里的真名覆盖掉。
          const view: ToolCallView = {
            callId: call.id,
            name: call.name,
            title: call.name,
            arguments: call.arguments,
            status: 'running',
          };
          yield { type: 'tool_call', call, view };
        }
      }

      const message: AgentMessage =
        calls.length > 0
          ? { role: 'assistant', content: state.content, toolCalls: calls }
          : { role: 'assistant', content: state.content };

      yield { type: 'message', message };
      yield { type: 'done', reason: 'complete' };
    },
  };
}

/** 保留给「探活」用：发一个最小请求确认 key + baseUrl 真的能用。 */
export async function ping(
  config: RuntimeConfig,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ ok: true } | { ok: false; error: AgentError }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIVENESS);
  try {
    const endpoint = upstreamFor(config.baseUrl ?? DEFAULT_BASE_URL, '/chat/completions');
    const response = await fetchImpl(endpoint.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${(config.apiKey ?? '').trim()}`,
        ...endpoint.headers,
      },
      body: JSON.stringify({ model: config.model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
      signal: controller.signal,
    });
    if (!response.ok) return { ok: false, error: errorForStatus(response.status, await response.text()) };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: { code: 'MODEL_ERROR', message: `连不上：${describe(err)}`, recoverable: true, cause: err },
    };
  } finally {
    clearTimeout(timer);
  }
}
