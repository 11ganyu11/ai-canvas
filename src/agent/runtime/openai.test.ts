import { describe, expect, it } from 'vitest';

import type { AnalysisReport, Finding } from '../analysis';
import type {
  AgentEvent,
  AgentMessage,
  AgentRunInput,
  CanvasContext,
  CanvasSummary,
  ElementDigest,
  ElementTreeNode,
  RuntimeConfig,
  SelectedElements,
} from '../protocol';
import {
  LOW_STEP_WARNING,
  PROMPT_ANALYSIS_LIMIT,
  buildRequestBody,
  buildSystemPrompt,
  createOpenAIRuntime,
  joinUrl,
  splitSSE,
  toOpenAIMessages,
} from './openai';

/* ============================================================ 夹具 ==== */

const CONFIG: RuntimeConfig = {
  provider: 'openai',
  model: 'deepseek-v4-flash',
  apiKey: 'sk-test-key',
  baseUrl: 'https://example.test/v1',
  temperature: 0.2,
  maxTokens: 2048,
};

function makeContext(
  summary: Partial<CanvasSummary> = {},
  selected: Partial<SelectedElements> = {},
  extra: Partial<CanvasContext> = {},
): CanvasContext {
  return {
    summary: {
      canvasId: 'doc-demo-login',
      title: '用户登录流程',
      elementCount: 7,
      countsByType: { text: 1, shape: 3, note: 1, connector: 2 },
      selectedCount: 0,
      viewport: { x: 0, y: 0, zoom: 1 },
      contentBounds: { x: 80, y: 40, width: 520, height: 420 },
      textDigest: '用户登录流程 开始 凭证有效？',
      truncated: false,
      droppedCount: 0,
      ...summary,
    },
    selected: { ids: [], elements: [], internalConnectors: [], ...selected },
    nearby: { anchorIds: [], items: [] },
    tree: { roots: [], hasCycle: false },
    budget: {
      maxElements: 40,
      maxChars: 6000,
      usedElements: 7,
      usedChars: 320,
      droppedElements: 0,
      strategy: ['selected', 'viewport'],
    },
    ...extra,
  };
}

function digest(
  id: string,
  type: ElementDigest['type'],
  text: string,
  over: Partial<ElementDigest> = {},
): ElementDigest {
  return {
    id,
    type,
    text,
    bounds: { x: 0, y: 0, width: 160, height: 60 },
    degree: 0,
    ...over,
  };
}

/**
 * 取元素清单里提到某个 id 的那一行，好断言它的缩进。
 *
 * 必须限定成清单项（`- [id]` 开头），否则会命中提示词里那句说明
 * 「用下面方括号里的 id（`[s1]` 就是 s1）」—— 它比清单出现得更早。
 */
function lineFor(prompt: string, id: string): string {
  return listLines(prompt).find((line) => line.includes(`[${id}]`)) ?? '';
}

/** 提示词里的元素清单项（含缩进），说明性文字不算。 */
function listLines(prompt: string): string[] {
  return prompt.split('\n').filter((line) => /^\s*- \[/u.test(line));
}

function makeInput(over: Partial<AgentRunInput> = {}): AgentRunInput {
  return {
    messages: [{ role: 'user', content: '画一个登录流程图' }],
    context: makeContext(),
    tools: [
      {
        name: 'create_elements',
        description: '批量创建元素',
        parameters: { type: 'object', properties: {} },
      },
    ],
    mode: 'auto_with_rollback',
    ...over,
  };
}

/** 把若干 SSE 载荷拼成一个流式响应。 */
function sse(...payloads: string[]): Response {
  const body = payloads.map((p) => `data: ${p}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function delta(content: string, finishReason: string | null = null): string {
  return JSON.stringify({ choices: [{ delta: { content }, finish_reason: finishReason }] });
}

function toolDelta(index: number, id: string | undefined, name: string | undefined, args: string): string {
  return JSON.stringify({
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index,
              ...(id === undefined ? {} : { id }),
              ...(name === undefined ? {} : { function: { name, arguments: args } }),
              ...(name === undefined ? { function: { arguments: args } } : {}),
            },
          ],
        },
        finish_reason: null,
      },
    ],
  });
}

interface FetchSpy {
  impl: typeof fetch;
  calls: Array<{ url: string; init: RequestInit }>;
}

function spyFetch(response: Response | (() => Response)): FetchSpy {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: unknown, init: unknown) => {
    calls.push({ url: String(url), init: (init ?? {}) as RequestInit });
    return typeof response === 'function' ? response() : response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function throwingFetch(error: Error): FetchSpy {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: unknown, init: unknown) => {
    calls.push({ url: String(url), init: (init ?? {}) as RequestInit });
    throw error;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

async function collect(stream: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

async function run(
  response: Response | (() => Response),
  over: Partial<AgentRunInput> = {},
  config: RuntimeConfig = CONFIG,
): Promise<{ events: AgentEvent[]; spy: FetchSpy }> {
  const spy = spyFetch(response);
  const runtime = createOpenAIRuntime(config, { fetchImpl: spy.impl });
  const events = await collect(runtime.run(makeInput(over)));
  return { events, spy };
}

function typesOf(events: readonly AgentEvent[]): string[] {
  return events.map((e) => e.type);
}

function textOf(events: readonly AgentEvent[]): string {
  return events
    .filter((e): e is Extract<AgentEvent, { type: 'text_delta' }> => e.type === 'text_delta')
    .map((e) => e.text)
    .join('');
}

function errorOf(events: readonly AgentEvent[]): Extract<AgentEvent, { type: 'error' }>['error'] | null {
  const hit = events.find((e): e is Extract<AgentEvent, { type: 'error' }> => e.type === 'error');
  return hit?.error ?? null;
}

function lastOf(events: readonly AgentEvent[]): AgentEvent | undefined {
  return events[events.length - 1];
}

function callsOf(events: readonly AgentEvent[]): Array<Extract<AgentEvent, { type: 'tool_call' }>['call']> {
  return events
    .filter((e): e is Extract<AgentEvent, { type: 'tool_call' }> => e.type === 'tool_call')
    .map((e) => e.call);
}

function messageOf(events: readonly AgentEvent[]): AgentMessage | null {
  const hit = events.find((e): e is Extract<AgentEvent, { type: 'message' }> => e.type === 'message');
  return hit?.message ?? null;
}

/* ==================================================== 1. system 提示 ==== */

describe('buildSystemPrompt', () => {
  it('把画布标题和元素数写进去', () => {
    const prompt = buildSystemPrompt(makeContext());
    expect(prompt).toContain('用户登录流程');
    expect(prompt).toContain('7');
  });

  it('按类型分别报数，模型才知道这画布是流程图还是白板', () => {
    const prompt = buildSystemPrompt(makeContext());
    expect(prompt).toContain('3 个形状');
    expect(prompt).toContain('2 个连线');
    expect(prompt).toContain('1 个便签');
  });

  it('没选中元素时不废话', () => {
    expect(buildSystemPrompt(makeContext())).not.toContain('选中');
  });

  it('选中了元素就把 id 报出来', () => {
    const prompt = buildSystemPrompt(makeContext({ selectedCount: 2 }, { ids: ['s1', 's2'] }));
    expect(prompt).toContain('s1');
    expect(prompt).toContain('s2');
  });

  it('上下文被裁剪过要主动告诉模型，不能让它以为自己看到了全部', () => {
    const prompt = buildSystemPrompt(makeContext({ truncated: true, droppedCount: 12 }));
    expect(prompt).toContain('12');
  });

  it('空画布也说得出话', () => {
    const prompt = buildSystemPrompt(
      makeContext({ elementCount: 0, countsByType: { text: 0, shape: 0, note: 0, connector: 0 }, contentBounds: null }),
    );
    expect(prompt.length).toBeGreaterThan(20);
  });
});

/* =============================================== 1b. 元素清单（id！） ====
 *
 * 这一节是被真模型逼出来的：第一次接真模型时，它想用 relativeTo 把新节点
 * 放在已有节点下面，于是**猜**了一个 id「title」，结果整批创建失败。
 * 原因不是模型笨 —— 是提示词里从头到尾没出现过任何元素 id。
 * 模型看不见的东西，它就只能编。
 */

describe('buildSystemPrompt · 元素清单', () => {
  const nearby = (): Partial<CanvasContext> => ({
    nearby: {
      anchorIds: ['s1'],
      items: [
        {
          element: digest('s1', 'shape', '开始', { bounds: { x: 120, y: 140, width: 160, height: 60 }, shape: 'rect', degree: 1 }),
          distance: 0,
          relation: 'adjacent',
        },
        {
          element: digest('c1', 'connector', '是', { bounds: { x: 200, y: 200, width: 0, height: 60 }, degree: 2 }),
          distance: 12,
          relation: 'connected',
        },
      ],
    },
  });

  it('把附近元素的 id 和文字都列出来', () => {
    const prompt = buildSystemPrompt(makeContext({}, {}, nearby()));
    expect(lineFor(prompt, 's1')).toContain('开始');
    expect(lineFor(prompt, 'c1')).toContain('是');
  });

  it('形状带上是矩形还是菱形，以及位置尺寸', () => {
    const prompt = buildSystemPrompt(makeContext({}, {}, nearby()));
    const line = lineFor(prompt, 's1');
    expect(line).toContain('矩形');
    expect(line).toContain('120,140');
    expect(line).toContain('160×60');
  });

  it('选中但不在附近列表里的元素也要出现', () => {
    const prompt = buildSystemPrompt(
      makeContext({}, { ids: ['n1'], elements: [digest('n1', 'note', '记得改密码')] }),
    );
    expect(lineFor(prompt, 'n1')).toContain('记得改密码');
  });

  it('同一个元素只列一次（选中 + 附近都有时）', () => {
    const prompt = buildSystemPrompt(
      makeContext({}, { ids: ['s1'], elements: [digest('s1', 'shape', '开始')] }, nearby()),
    );
    const hits = listLines(prompt).filter((line) => line.includes('[s1]'));
    expect(hits).toHaveLength(1);
  });

  it('树里已经列过的元素，附近列表里不再重复一遍', () => {
    const prompt = buildSystemPrompt(
      makeContext({}, {}, {
        tree: {
          roots: [{ element: digest('s1', 'shape', '开始'), relation: 'root', children: [] }],
          hasCycle: false,
        },
        nearby: {
          anchorIds: ['s1'],
          items: [{ element: digest('s1', 'shape', '开始'), distance: 0, relation: 'adjacent' }],
        },
      }),
    );
    expect(listLines(prompt).filter((line) => line.includes('[s1]'))).toHaveLength(1);
  });

  it('树里的层级用缩进表达：根 0 空格、儿子 2 空格、孙子 4 空格', () => {
    const roots: ElementTreeNode[] = [
      {
        element: digest('s1', 'shape', '开始', { shape: 'rect' }),
        relation: 'root',
        children: [
          {
            element: digest('c1', 'connector', '是'),
            relation: 'connector',
            children: [
              { element: digest('s2', 'shape', '凭证有效？', { shape: 'diamond' }), relation: 'connector', children: [] },
            ],
          },
        ],
      },
    ];
    const prompt = buildSystemPrompt(makeContext({}, {}, { tree: { roots, hasCycle: false } }));

    expect(lineFor(prompt, 's1')).toMatch(/^- \[s1\]/u);
    expect(lineFor(prompt, 'c1')).toMatch(/^ {2}- \[c1\]/u);
    expect(lineFor(prompt, 's2')).toMatch(/^ {4}- \[s2\]/u);
  });

  it('连线成环时要说明白', () => {
    const prompt = buildSystemPrompt(
      makeContext({}, {}, {
        tree: {
          roots: [{ element: digest('s1', 'shape', '开始'), relation: 'root', children: [] }],
          hasCycle: true,
        },
      }),
    );
    expect(prompt).toContain('环');
  });

  it('明确要求模型用方括号里的 id，而不是自己编', () => {
    const prompt = buildSystemPrompt(makeContext({}, {}, nearby()));
    expect(prompt).toContain('[s1]');
    expect(prompt).toMatch(/不要自己编|别自己编/u);
  });

  it('画布上一个元素都没有时不出现这一节', () => {
    const prompt = buildSystemPrompt(makeContext());
    expect(prompt).not.toContain('画布上的元素');
  });
});

/* =========================================== 2. 消息序列化（给模型看） ==== */

describe('toOpenAIMessages', () => {
  it('第一条永远是 system', () => {
    const out = toOpenAIMessages([{ role: 'user', content: '你好' }], 'SYSTEM');
    expect(out[0]).toEqual({ role: 'system', content: 'SYSTEM' });
  });

  it('user 直接映射', () => {
    const out = toOpenAIMessages([{ role: 'user', content: '画个图' }], 'S');
    expect(out[1]).toEqual({ role: 'user', content: '画个图' });
  });

  it('assistant 带 toolCalls 时参数被序列化成 JSON 字符串', () => {
    const out = toOpenAIMessages(
      [
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c1', name: 'create_elements', arguments: { elements: [] } }],
        },
      ],
      'S',
    );
    expect(out[1]).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'create_elements', arguments: '{"elements":[]}' },
        },
      ],
    });
  });

  it('assistant 没有 toolCalls 时不要凭空造一个 tool_calls 字段', () => {
    const out = toOpenAIMessages([{ role: 'assistant', content: '好的' }], 'S');
    expect(Object.keys(out[1]!)).toEqual(['role', 'content']);
  });

  it('tool 结果映射成 role:tool + tool_call_id', () => {
    const out = toOpenAIMessages(
      [
        // 回执必须跟在自己的 tool_calls 后面 —— 单独一条 tool 消息没有对应的
        // 调用，发出去会被接口打回来，这里按「丢掉」处理。
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c1', name: 'create_elements', arguments: {} }],
        },
        {
          role: 'tool',
          callId: 'c1',
          name: 'create_elements',
          result: { ok: true, data: { count: 2 }, patch: null, message: '已创建 2 个元素' },
        },
      ],
      'S',
    );
    const msg = out[2] as { role: string; tool_call_id: string; content: string };
    expect(msg.role).toBe('tool');
    expect(msg.tool_call_id).toBe('c1');
    expect(msg.content).toContain('已创建 2 个元素');
  });

  it('工具失败时把错误码和「怎么改」一起回给模型', () => {
    const out = toOpenAIMessages(
      [
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c1', name: 'create_elements', arguments: {} }],
        },
        {
          role: 'tool',
          callId: 'c1',
          name: 'create_elements',
          result: {
            ok: false,
            patch: null,
            message: 'elements[0].text 不能为空',
            error: { code: 'EMPTY_TEXT', message: 'elements[0].text 不能为空' },
          },
        },
      ],
      'S',
    );
    const content = (out[2] as { content: string }).content;
    expect(content).toContain('EMPTY_TEXT');
    expect(content).toContain('elements[0].text 不能为空');
  });

  it('system 角色原样保留', () => {
    const out = toOpenAIMessages([{ role: 'system', content: '额外指令' }], 'S');
    expect(out[1]).toEqual({ role: 'system', content: '额外指令' });
  });

  it('用户带附件时把选中的元素 id 附在后面', () => {
    const out = toOpenAIMessages(
      [{ role: 'user', content: '改一下这个', attachment: { selectedIds: ['s1', 's2'] } }],
      'S',
    );
    const content = (out[1] as { content: string }).content;
    expect(content).toContain('s1');
  });
});

/* ==================================================== 3. 请求体 ==== */

describe('buildRequestBody', () => {
  it('开流式', () => {
    const body = buildRequestBody(makeInput(), CONFIG, 'S') as unknown as Record<string, unknown>;
    expect(body.stream).toBe(true);
  });

  it('模型名、温度、max_tokens 都来自 config', () => {
    const body = buildRequestBody(makeInput(), CONFIG, 'S') as unknown as Record<string, unknown>;
    expect(body.model).toBe('deepseek-v4-flash');
    expect(body.temperature).toBe(0.2);
    expect(body.max_tokens).toBe(2048);
  });

  it('工具按 OpenAI 的 function 格式发出去', () => {
    const body = buildRequestBody(makeInput(), CONFIG, 'S') as { tools: unknown[] };
    expect(body.tools[0]).toEqual({
      type: 'function',
      function: { name: 'create_elements', description: '批量创建元素', parameters: { type: 'object', properties: {} } },
    });
  });

  it('没有工具时干脆不带 tools 字段（有的网关见到空数组会报错）', () => {
    const body = buildRequestBody(makeInput({ tools: [] }), CONFIG, 'S') as unknown as Record<string, unknown>;
    expect('tools' in body).toBe(false);
  });

  it('温度没配就不发这个字段，用服务端默认值', () => {
    const body = buildRequestBody(makeInput(), { provider: 'openai', model: 'm' }, 'S') as unknown as Record<string, unknown>;
    expect('temperature' in body).toBe(false);
  });

  it('messages 的第一条是 system 提示', () => {
    const body = buildRequestBody(makeInput(), CONFIG, 'SYSTEM-PROMPT') as { messages: unknown[] };
    expect(body.messages[0]).toEqual({ role: 'system', content: 'SYSTEM-PROMPT' });
  });
});

describe('joinUrl', () => {
  it('拼上路径', () => {
    expect(joinUrl('https://a.test/v1', '/chat/completions')).toBe('https://a.test/v1/chat/completions');
  });

  it('baseUrl 结尾多几个斜杠也不会拼出双斜杠', () => {
    expect(joinUrl('https://a.test/v1///', '/chat/completions')).toBe('https://a.test/v1/chat/completions');
  });

  it('相对路径（走 dev 代理）也能拼', () => {
    expect(joinUrl('/llm', '/chat/completions')).toBe('/llm/chat/completions');
  });
});

/* ==================================================== 4. SSE 切分 ==== */

describe('splitSSE', () => {
  it('切出完整的 data 载荷，半条留在 rest 里', () => {
    const out = splitSSE('data: {"a":1}\n\ndata: {"b"');
    expect(out.events).toEqual(['{"a":1}']);
    expect(out.rest).toBe('data: {"b"');
  });

  it('一次给两条就切出两条', () => {
    const out = splitSSE('data: 1\n\ndata: 2\n\n');
    expect(out.events).toEqual(['1', '2']);
    expect(out.rest).toBe('');
  });

  it('[DONE] 也照样切出来，由上层决定怎么处理', () => {
    expect(splitSSE('data: [DONE]\n\n').events).toEqual(['[DONE]']);
  });

  it('注释行（: ping）被忽略', () => {
    expect(splitSSE(': keep-alive\n\ndata: 1\n\n').events).toEqual(['1']);
  });

  it('没有 data 行的空帧被忽略', () => {
    expect(splitSSE('\n\n\n\ndata: 1\n\n').events).toEqual(['1']);
  });

  it('空输入不炸', () => {
    expect(splitSSE('')).toEqual({ events: [], rest: '' });
  });
});

/* ==================================================== 5. run() ==== */

describe('createOpenAIRuntime · 元数据', () => {
  it('id / kind / displayName 齐了，界面能显示', () => {
    const runtime = createOpenAIRuntime(CONFIG, { fetchImpl: spyFetch(sse()).impl });
    expect(runtime.kind).toBe('real');
    expect(runtime.displayName).toContain('deepseek-v4-flash');
    expect(runtime.id).toBeTruthy();
  });

  it('声明自己支持流式和工具调用', () => {
    const runtime = createOpenAIRuntime(CONFIG, { fetchImpl: spyFetch(sse()).impl });
    expect(runtime.capabilities).toEqual({ streaming: true, toolCalling: true });
  });
});

describe('createOpenAIRuntime · 纯文字回复', () => {
  it('先 status(thinking)，再逐段 text_delta，最后 message + done(complete)', async () => {
    const { events } = await run(sse(delta('好'), delta('的'), delta('。', 'stop')));
    expect(typesOf(events)).toEqual([
      'status',
      'text_delta',
      'text_delta',
      'text_delta',
      'message',
      'done',
    ]);
    expect(events[0]).toEqual({ type: 'status', status: 'thinking' });
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'complete' });
  });

  it('拼起来等于完整回复', async () => {
    const { events } = await run(sse(delta('我先搭一条'), delta('主流程。', 'stop')));
    expect(textOf(events)).toBe('我先搭一条主流程。');
  });

  it('message 里带的是完整文本，不是最后一段', async () => {
    const { events } = await run(sse(delta('abc'), delta('def', 'stop')));
    expect(messageOf(events)).toEqual({ role: 'assistant', content: 'abcdef' });
  });

  it('完整 baseUrl 走本地代理，真地址放进 X-LLM-Target（换厂商不用改代码）', async () => {
    const { spy } = await run(sse(delta('x', 'stop')));
    expect(spy.calls[0]!.url).toBe('/llm/chat/completions');
    const headers = spy.calls[0]!.init.headers as Record<string, string>;
    expect(headers['x-llm-target']).toBe('https://example.test/v1');
  });

  it('带上 Authorization 头', async () => {
    const { spy } = await run(sse(delta('x', 'stop')));
    const headers = spy.calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer sk-test-key');
  });

  it('[DONE] 之后不再产出任何文本', async () => {
    const { events } = await run(sse(delta('a'), '[DONE]', delta('不该出现')));
    expect(textOf(events)).toBe('a');
  });
});

describe('createOpenAIRuntime · 工具调用', () => {
  it('分片到达的 tool_calls 被拼成一个完整调用', async () => {
    const { events } = await run(
      sse(
        toolDelta(0, 'call_1', 'create_elements', '{"elem'),
        toolDelta(0, undefined, undefined, 'ents":[{"type":"note"}]}'),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      ),
    );
    const calls = callsOf(events);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.id).toBe('call_1');
    expect(calls[0]!.name).toBe('create_elements');
    expect(calls[0]!.arguments).toEqual({ elements: [{ type: 'note' }] });
  });

  it('一轮里两个工具调用不会串味（按 index 分开）', async () => {
    const { events } = await run(
      sse(
        toolDelta(0, 'c0', 'create_elements', '{"elements":[]}'),
        toolDelta(1, 'c1', 'arrange_elements', '{"layout":"row"}'),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      ),
    );
    const calls = callsOf(events);
    expect(calls.map((c) => c.name)).toEqual(['create_elements', 'arrange_elements']);
    expect(calls[1]!.arguments).toEqual({ layout: 'row' });
  });

  it('每个 tool_call 事件都带 view，界面不用自己拼', async () => {
    const { events } = await run(
      sse(toolDelta(0, 'c0', 'create_elements', '{}'), JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })),
    );
    const view = (events.find((e) => e.type === 'tool_call') as Extract<AgentEvent, { type: 'tool_call' }>).view;
    expect(view.callId).toBe('c0');
    expect(view.name).toBe('create_elements');
    expect(view.status).toBe('running');
    expect(view.arguments).toEqual({});
  });

  it('要调工具时 assistant message 里带上 toolCalls，session 才知道下一步跑什么', async () => {
    const { events } = await run(
      sse(toolDelta(0, 'c0', 'create_elements', '{}'), JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })),
    );
    const message = messageOf(events);
    expect(message?.role).toBe('assistant');
    expect(message?.role === 'assistant' ? message.toolCalls : undefined).toHaveLength(1);
  });

  it('文字 + 工具调用可以同时有', async () => {
    const { events } = await run(
      sse(
        delta('好，我来画。'),
        toolDelta(0, 'c0', 'create_elements', '{}'),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      ),
    );
    expect(textOf(events)).toBe('好，我来画。');
    expect(callsOf(events)).toHaveLength(1);
  });

  it('模型给出的参数不是合法 JSON → 丢掉这次调用并报 BAD_OUTPUT，不崩', async () => {
    const { events } = await run(
      sse(toolDelta(0, 'c0', 'create_elements', '{不是 JSON'), JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })),
    );
    expect(callsOf(events)).toHaveLength(0);
    expect(errorOf(events)?.code).toBe('BAD_OUTPUT');
  });

  it('模型给了一个没有名字的空壳 tool_call → 忽略', async () => {
    const { events } = await run(
      sse(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0 }] }, finish_reason: 'tool_calls' }] })),
    );
    expect(callsOf(events)).toHaveLength(0);
  });

  it('没有 id 的调用会被补一个，session 拿它当主键不能是空串', async () => {
    const { events } = await run(
      sse(toolDelta(0, undefined, 'create_elements', '{}'), JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })),
    );
    expect(callsOf(events)[0]!.id).not.toBe('');
  });
});

describe('createOpenAIRuntime · 错误处理', () => {
  it('没配 API Key 时直接报 NO_API_KEY，根本不发请求', async () => {
    const spy = spyFetch(sse());
    const runtime = createOpenAIRuntime({ provider: 'openai', model: 'm' }, { fetchImpl: spy.impl });
    const events = await collect(runtime.run(makeInput()));
    expect(errorOf(events)?.code).toBe('NO_API_KEY');
    expect(spy.calls).toHaveLength(0);
  });

  it('HTTP 401 → NO_API_KEY，并且说清是 key 的问题', async () => {
    const { events } = await run(new Response('{"error":{"message":"invalid api key"}}', { status: 401 }));
    expect(errorOf(events)?.code).toBe('NO_API_KEY');
    expect(errorOf(events)?.message).toContain('401');
    expect(errorOf(events)?.recoverable).toBe(false);
  });

  it('HTTP 429 → RATE_LIMITED，可重试', async () => {
    const { events } = await run(new Response('{"error":{"message":"quota"}}', { status: 429 }));
    expect(errorOf(events)?.code).toBe('RATE_LIMITED');
    expect(errorOf(events)?.recoverable).toBe(true);
  });

  it('HTTP 500 → MODEL_ERROR，可重试', async () => {
    const { events } = await run(new Response('boom', { status: 500 }));
    expect(errorOf(events)?.code).toBe('MODEL_ERROR');
    expect(errorOf(events)?.recoverable).toBe(true);
  });

  it('HTTP 400 → MODEL_ERROR，不可重试（重试也是一样的错）', async () => {
    const { events } = await run(new Response('{"error":{"message":"model not found"}}', { status: 400 }));
    expect(errorOf(events)?.code).toBe('MODEL_ERROR');
    expect(errorOf(events)?.message).toContain('model not found');
  });

  it('连不上（网络异常）→ MODEL_ERROR 且可重试', async () => {
    const spy = throwingFetch(new Error('fetch failed'));
    const runtime = createOpenAIRuntime(CONFIG, { fetchImpl: spy.impl });
    const events = await collect(runtime.run(makeInput()));
    expect(errorOf(events)?.code).toBe('MODEL_ERROR');
    expect(errorOf(events)?.recoverable).toBe(true);
  });

  it('报错之后一定还有个 done，界面不会一直转圈', async () => {
    const { events } = await run(new Response('', { status: 500 }));
    expect(lastOf(events)?.type).toBe('done');
  });

  it('模型什么都没说也没调工具 → BAD_OUTPUT，不是静默成功', async () => {
    const { events } = await run(sse(JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })));
    expect(errorOf(events)?.code).toBe('BAD_OUTPUT');
  });

  it('响应体是垃圾（不是 SSE 也不是 JSON）→ BAD_OUTPUT，不崩', async () => {
    const { events } = await run(new Response('<html>502 Bad Gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    expect(errorOf(events)?.code).toBe('BAD_OUTPUT');
    expect(lastOf(events)?.type).toBe('done');
  });
});

describe('createOpenAIRuntime · 非流式兜底', () => {
  it('网关无视 stream:true 直接回一坨 JSON 时也能拿到内容', async () => {
    const { events } = await run(
      new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '你好' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(textOf(events)).toBe('你好');
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'complete' });
  });

  it('非流式响应里的 tool_calls 也能解析', async () => {
    const { events } = await run(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'c9', type: 'function', function: { name: 'create_elements', arguments: '{"elements":[]}' } }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const calls = callsOf(events);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.id).toBe('c9');
    expect(calls[0]!.arguments).toEqual({ elements: [] });
  });
});

describe('createOpenAIRuntime · 中止', () => {
  it('signal 已经 aborted 时直接结束，不发请求', async () => {
    const spy = spyFetch(sse(delta('x', 'stop')));
    const runtime = createOpenAIRuntime(CONFIG, { fetchImpl: spy.impl });
    const controller = new AbortController();
    controller.abort();
    const events = await collect(runtime.run(makeInput({ signal: controller.signal })));
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'aborted' });
    expect(spy.calls).toHaveLength(0);
  });

  it('正文流到一半被中止 → done(aborted)，且不产生 error', async () => {
    const controller = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        const encoder = new TextEncoder();
        streamController.enqueue(encoder.encode(`data: ${delta('前半段')}\n\n`));
        // 后面不再 enqueue，也不 close —— 模拟一个卡住的流
      },
      cancel() {
        /* 被 abort 时会走到这里 */
      },
    });
    const response = new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    const runtime = createOpenAIRuntime(CONFIG, { fetchImpl: spyFetch(response).impl });

    const events: AgentEvent[] = [];
    const stream = runtime.run(makeInput({ signal: controller.signal }));
    for await (const event of stream) {
      events.push(event);
      if (event.type === 'text_delta') controller.abort();
    }

    expect(errorOf(events)).toBeNull();
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'aborted' });
  });
});

/* ================================================ 提示词 · 主动发现的问题 ==== */

/** 造一份体检报告。只填提示词用得到的字段。 */
function reportOf(...findings: AnalysisReport['findings']): AnalysisReport {
  return {
    findings,
    stats: { elementCount: 7, geometricCount: 5, connectorCount: 2, isolatedCount: 2 },
  };
}

function finding(over: Partial<Finding> = {}): Finding {
  return {
    kind: 'isolated',
    severity: 'info',
    elementIds: ['n1'],
    title: '1 个便签没有连任何线',
    detail: '涉及的 id：n1。便签常常本来就是贴在旁边的说明。',
    suggestion: '如果它只是说明文字，忽略这条就行。',
    ...over,
  };
}

describe('buildSystemPrompt · 太乱了要说得出 tidy_canvas', () => {
  it('提示词里点了一键整理的名字', () => {
    const prompt = buildSystemPrompt(makeContext());
    expect(prompt).toContain('tidy_canvas');
    expect(prompt).toMatch(/乱|挤在一起/);
  });

  it('说清了它和 arrange_elements 的分工', () => {
    const prompt = buildSystemPrompt(makeContext());
    expect(prompt).toContain('arrange_elements');
    expect(prompt).toMatch(/局部|差一点/);
  });
});

describe('buildSystemPrompt · 主动发现的问题', () => {
  it('没有体检结论时，提示词里不出现这一节 —— 干净画布不该被硬塞一段废话', () => {
    const prompt = buildSystemPrompt(makeContext());
    expect(prompt).not.toContain('可以提');
  });

  it('报告里一条结论都没有时，也不出现这一节', () => {
    const prompt = buildSystemPrompt(makeContext({}, {}, { analysis: reportOf() }));
    expect(prompt).not.toContain('可以提');
  });

  it('有结论时，标题和涉及的 id 都进提示词', () => {
    const prompt = buildSystemPrompt(makeContext({}, {}, { analysis: reportOf(finding()) }));
    expect(prompt).toContain('1 个便签没有连任何线');
    expect(prompt).toContain('n1');
  });

  it('建议也带上 —— 模型不该自己重新想一遍怎么修', () => {
    const prompt = buildSystemPrompt(makeContext({}, {}, { analysis: reportOf(finding()) }));
    expect(prompt).toContain('忽略这条就行');
  });

  it('明确要求「用户没问就别主动展开」—— 不然模型每轮都要唠叨一遍', () => {
    const prompt = buildSystemPrompt(makeContext({}, {}, { analysis: reportOf(finding()) }));
    expect(prompt).toMatch(/没问|别.*主动|不要.*主动/);
  });

  it(`最多只列 ${PROMPT_ANALYSIS_LIMIT} 条 —— 结论再多也不能把提示词撑爆`, () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      finding({ elementIds: [`e${i}`], title: `第 ${i} 个问题` }),
    );
    const prompt = buildSystemPrompt(makeContext({}, {}, { analysis: reportOf(...many) }));
    expect(prompt).toContain(`第 ${PROMPT_ANALYSIS_LIMIT - 1} 个问题`);
    expect(prompt).not.toContain(`第 ${PROMPT_ANALYSIS_LIMIT} 个问题`);
    // 但总数要说出来，模型才知道还有别的
    expect(prompt).toContain('8');
  });

  it('建议改的排在前面的那几条里就能看到', () => {
    const warn = finding({ severity: 'warn', elementIds: ['s1'], title: '两处写着一样的内容' });
    const prompt = buildSystemPrompt(makeContext({}, {}, { analysis: reportOf(warn, finding()) }));
    expect(prompt).toContain('两处写着一样的内容');
  });
});

/* ================================================ 提示词 · 步数快用完 ==== */

describe('buildSystemPrompt · 步数快用完', () => {
  it('步数还多的时候不提这件事', () => {
    const prompt = buildSystemPrompt(makeContext(), 30);
    // 「步数快用完」这一节不该出现。注意别用 /步/ 这种宽泛断言 ——
    // 「先排个计划」那节里本来就有「三步以上」「分几步」，一加就误伤。
    expect(prompt).not.toMatch(/步数快用完/);
    expect(prompt).not.toMatch(/还剩 \d+ 步/);
  });

  it('只剩几步的时候提醒它收尾', () => {
    const prompt = buildSystemPrompt(makeContext(), 2);
    expect(prompt).toMatch(/还剩 2 步/);
    expect(prompt).toMatch(/继续/);
  });

  it('刚好到警戒线就提醒', () => {
    expect(buildSystemPrompt(makeContext(), LOW_STEP_WARNING)).toMatch(/步数快用完/);
  });

  it('不传步数时当没事发生（老调用点不受影响）', () => {
    expect(buildSystemPrompt(makeContext())).not.toMatch(/步数快用完/);
  });
});

describe('buildSystemPrompt · 这一次照着哪份做法来', () => {
  const skill = {
    id: 'flowchart',
    title: '流程图',
    summary: '测试用',
    when: { keywords: ['流程'] },
    body: '主干从上往下一条线。',
  };

  it('不传技能时，提示词里不该冒出「参考做法」这一节', () => {
    expect(buildSystemPrompt(makeContext())).not.toContain('参考做法');
  });

  it('传了技能就把标题和正文都写进去', () => {
    const prompt = buildSystemPrompt(makeContext(), undefined, undefined, [skill]);
    expect(prompt).toContain('参考做法');
    expect(prompt).toContain('【流程图】');
    expect(prompt).toContain('主干从上往下一条线');
  });

  it('技能排在「怎么做事」之后、「步数快用完」之前 —— 规矩在前，做法其次，收尾最后', () => {
    const prompt = buildSystemPrompt(makeContext(), 2, undefined, [skill]);
    const how = prompt.indexOf('## 怎么做事');
    const skills = prompt.indexOf('参考做法');
    const steps = prompt.indexOf('步数快用完');
    expect(how).toBeGreaterThan(-1);
    expect(skills).toBeGreaterThan(how);
    expect(steps).toBeGreaterThan(skills);
  });
});

describe('buildSystemPrompt · 新内容别排到屏幕外', () => {
  const ctx = () => ({ ...makeContext(), visibleBounds: { x: 0, y: 0, width: 1000, height: 640 } });

  it('把可视范围告诉模型', () => {
    expect(buildSystemPrompt(ctx())).toContain('用户现在看到的范围');
  });

  it('并且说清「放不下就往下延伸，别往右排出去」—— 这一条是实测出来的：模型会为了避开旧内容排到屏幕右侧外面', () => {
    const prompt = buildSystemPrompt(ctx());
    expect(prompt).toMatch(/下方/);
    expect(prompt).toMatch(/看不见/);
  });
});

describe('toOpenAIMessages · tool_calls 必须条条有回执', () => {
  const call = (id: string) => ({ id, name: 'create_elements', arguments: {} });

  it('少了一条回执就补一条「没执行」，不让网关 400', () => {
    const out = toOpenAIMessages(
      [
        { role: 'user', content: '画' },
        { role: 'assistant', content: '', toolCalls: [call('c1'), call('c2')] },
        {
          role: 'tool',
          callId: 'c1',
          name: 'create_elements',
          result: { ok: true, data: null, patch: null, message: 'ok' },
        },
      ],
      'S',
    );
    const toolMessages = out.filter((m) => m.role === 'tool');
    expect(toolMessages).toHaveLength(2);
    expect(toolMessages.map((m) => m.tool_call_id)).toEqual(['c1', 'c2']);
    expect(toolMessages[1]!.content).toContain('ABORTED');
  });

  it('每条都有回执时不凭空多出来', () => {
    const out = toOpenAIMessages(
      [
        { role: 'assistant', content: '', toolCalls: [call('c1')] },
        {
          role: 'tool',
          callId: 'c1',
          name: 'create_elements',
          result: { ok: true, data: null, patch: null, message: 'ok' },
        },
      ],
      'S',
    );
    expect(out.filter((m) => m.role === 'tool')).toHaveLength(1);
  });
});

describe('P1 回归 · SSE 尾部 flush、自动重试、空闲超时与连线可见性', () => {
  it('SSE 最后一帧缺少结尾空行时，EOF flush 仍完整输出尾字', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${delta('前半段')}\n\n`));
        controller.enqueue(encoder.encode(`data: ${delta('尾字不带空行', 'stop')}`));
        controller.close();
      },
    });
    const response = new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    const { events } = await run(response);
    expect(textOf(events)).toBe('前半段尾字不带空行');
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'complete' });
  });

  it('首次遇到 429 限流会自动退避重试，第二次成功时照常完成', async () => {
    let attempts = 0;
    const fetchImpl = (async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
      }
      return sse(delta('重试后成功', 'stop'));
    }) as unknown as typeof fetch;

    const runtime = createOpenAIRuntime(CONFIG, { fetchImpl, maxRetries: 1, retryDelayMs: 5 });
    const events = await collect(runtime.run(makeInput()));
    expect(attempts).toBe(2);
    expect(textOf(events)).toBe('重试后成功');
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'complete' });
  });

  it('流式响应中途挂死超过 idleTimeoutMs 会报错并结束，不会永久卡住', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${delta('卡住前')}\n\n`));
      },
      cancel() {},
    });
    const response = new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    const runtime = createOpenAIRuntime(CONFIG, {
      fetchImpl: spyFetch(response).impl,
      idleTimeoutMs: 40,
      maxRetries: 0,
    });

    const events = await collect(runtime.run(makeInput()));
    expect(textOf(events)).toBe('卡住前');
    expect(errorOf(events)?.code).toBe('MODEL_ERROR');
    expect(errorOf(events)?.message).toContain('超时');
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'aborted' });
  });

  it('buildSystemPrompt 会列出进入预算的连线 ID、起止与标签，让模型能直接引用连线', () => {
    const ctx = makeContext({}, {}, {
      connectors: [
        { id: 'c1', from: 's1', to: 's2', label: '' },
        { id: 'c2', from: 's2', to: 's3', label: '是' },
      ],
    });
    const prompt = buildSystemPrompt(ctx);
    expect(prompt).toContain('[c1] 连线 s1→s2');
    expect(prompt).toContain('[c2] 连线 s2→s3「是」');
  });
});
