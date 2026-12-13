import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import type { CanvasDoc } from '../../types/canvas';
import { createContextBuilder } from '../context/builder';
import type { AgentEvent, AgentMessage, AgentRunInput, AgentRuntime, JsonSchema, ToolCall } from '../protocol';
import { createMockRuntime } from './mock';

/* ============================================================ 测试基建 ==== */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

const TOOLS: Array<{ name: string; description: string; parameters: JsonSchema }> = [
  {
    name: 'create_elements',
    description: '在画布上创建元素',
    parameters: { type: 'object', properties: {} },
  },
];

/** 真实的 ContextBuilder 输出（对着共享 fixture），不造假 context。 */
function fixtureContext() {
  const store = createCanvasStore({
    doc: JSON.parse(readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8')) as CanvasDoc,
  });
  return createContextBuilder().build({ store });
}

function input(over: Partial<AgentRunInput> = {}): AgentRunInput {
  return {
    messages: [{ role: 'user', content: '你好' }],
    context: fixtureContext(),
    tools: TOOLS,
    mode: 'auto_with_rollback',
    ...over,
  };
}

async function collect(runtime: AgentRuntime, runInput: AgentRunInput): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of runtime.run(runInput)) events.push(event);
  return events;
}

function deltas(events: AgentEvent[]): string {
  return events
    .filter((e): e is Extract<AgentEvent, { type: 'text_delta' }> => e.type === 'text_delta')
    .map((e) => e.text)
    .join('');
}

function callsOf(events: AgentEvent[]): ToolCall[] {
  return events
    .filter((e): e is Extract<AgentEvent, { type: 'tool_call' }> => e.type === 'tool_call')
    .map((e) => e.call);
}

function typesOf(events: AgentEvent[]): string[] {
  return events.map((e) => e.type);
}

/** 稳态的 Mock（无延迟），测试一律用它，免得套件变慢。 */
function mock(over: Parameters<typeof createMockRuntime>[0] = {}) {
  return createMockRuntime({ delayMs: 0, ...over });
}

const toolResult = (result: Extract<AgentMessage, { role: 'tool' }>['result']): AgentMessage => ({
  role: 'tool',
  callId: 'call-1',
  name: 'create_elements',
  result,
});

/* ============================================================== 基本形状 ==== */

describe('createMockRuntime · 基本形状', () => {
  it('老实交代自己是 Mock，而且不是残废版（会流式、会调工具）', () => {
    const rt = mock();

    expect(rt.kind).toBe('mock');
    expect(rt.id).toBe('mock-agent');
    expect(rt.displayName).toContain('Mock');
    expect(rt.capabilities).toEqual({ streaming: true, toolCalling: true });
  });

  it('一轮的第一个事件永远是 status(thinking)，最后永远是 done', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '画个流程图' }] }));

    expect(events[0]).toEqual({ type: 'status', status: 'thinking' });
    expect(events[events.length - 1]!.type).toBe('done');
  });

  it('text_delta 拼起来等于 message 事件里的 content', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '画布上有什么' }] }));
    const message = events.find((e): e is Extract<AgentEvent, { type: 'message' }> => e.type === 'message')!;

    expect(deltas(events)).not.toBe('');
    expect(message.message.role).toBe('assistant');
    expect(message.message.role === 'assistant' && message.message.content).toBe(deltas(events));
  });

  it('message 事件排在 done 之前', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '画布上有什么' }] }));
    const types = typesOf(events);

    expect(types.indexOf('message')).toBeGreaterThan(-1);
    expect(types.indexOf('message')).toBeLessThan(types.indexOf('done'));
  });

  it('tool_call 排在 message 和 done 之前', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '画个流程图' }] }));
    const types = typesOf(events);

    expect(types.indexOf('tool_call')).toBeGreaterThan(-1);
    expect(types.indexOf('tool_call')).toBeLessThan(types.indexOf('message'));
    expect(types.indexOf('tool_call')).toBeLessThan(types.indexOf('done'));
  });

  it('文本是真的一段段流出来的，不是一次吐完', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '画布上有什么' }] }));
    const chunks = events.filter((e) => e.type === 'text_delta');

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.type === 'text_delta' && c.text.length <= 6)).toBe(true);
  });

  it('tools 里没给的工绝不会发出去（不给的权限就是没有）', async () => {
    const events = await collect(
      mock(),
      input({ messages: [{ role: 'user', content: '画个流程图' }], tools: [] }),
    );

    expect(callsOf(events)).toEqual([]);
    expect(events[events.length - 1]).toEqual({ type: 'done', reason: 'complete' });
  });
});

/* ============================================================ 意图识别 ==== */

describe('createMockRuntime · 意图识别', () => {
  it('「画个流程图」发起 create_elements，入参里真有元素', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '帮我画个登录流程图' }] }));
    const calls = callsOf(events);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.name).toBe('create_elements');

    const args = calls[0]!.arguments as { elements: Array<Record<string, unknown>> };
    expect(args.elements).toHaveLength(5);
    expect(args.elements.filter((e) => e.type === 'shape')).toHaveLength(3);
    expect(args.elements.filter((e) => e.type === 'connector')).toHaveLength(2);
  });

  it('流程图用 relativeTo 排布，自己不算坐标（它算不准）', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '画个流程图' }] }));
    const args = callsOf(events)[0]!.arguments as { elements: Array<Record<string, unknown>> };
    const shapes = args.elements.filter((e) => e.type === 'shape');
    const [first, second, third] = shapes;

    expect(first).toHaveProperty('x');
    expect(first).not.toHaveProperty('relativeTo');
    expect(second!.relativeTo).toEqual({ ref: 'start' });
    expect(second!.direction).toBe('below');
    expect(second).not.toHaveProperty('x');
    expect(third!.relativeTo).toEqual({ ref: 'check' });
  });

  it('连线用 ref 端点，不写坐标', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '画个流程图' }] }));
    const args = callsOf(events)[0]!.arguments as { elements: Array<Record<string, unknown>> };
    const connectors = args.elements.filter((e) => e.type === 'connector');

    for (const c of connectors) {
      expect(c).not.toHaveProperty('x');
      expect((c.from as Record<string, unknown>).ref).toBeTruthy();
      expect((c.to as Record<string, unknown>).ref).toBeTruthy();
    }
  });

  it('「加个便签」建的是 note，且内容从用户原话里抠出来', async () => {
    const events = await collect(
      mock(),
      input({ messages: [{ role: 'user', content: '帮我记一下：周五前交演示视频' }] }),
    );
    const args = callsOf(events)[0]!.arguments as { elements: Array<Record<string, unknown>> };

    expect(args.elements).toHaveLength(1);
    expect(args.elements[0]!.type).toBe('note');
    expect(args.elements[0]!.text).toBe('周五前交演示视频');
  });

  it('「把它删掉」只删用户选中的那几个，不靠猜', async () => {
    const store = createCanvasStore({
      doc: JSON.parse(readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8')) as CanvasDoc,
    });
    store.setSelection(['n1']);
    const events = await collect(
      mock(),
      input({
        context: createContextBuilder().build({ store }),
        messages: [{ role: 'user', content: '把这张便签删掉' }],
        // Mock 只会发出「工具清单里真的有」的调用，所以这里得把删除工具一起给上。
        tools: [...TOOLS, { name: 'delete_elements', description: '删除元素', parameters: { type: 'object', properties: {} } }],
      }),
    );

    const calls = callsOf(events);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.name).toBe('delete_elements');
    expect((calls[0]!.arguments as { ids: string[] }).ids).toEqual(['n1']);
  });

  it('一个都没选中就说先选，不替用户决定删谁', async () => {
    const events = await collect(
      mock(),
      input({ messages: [{ role: 'user', content: '把它删掉' }] }),
    );

    expect(callsOf(events)).toEqual([]);
    expect(deltas(events)).toContain('先点选');
  });

  it('「画布上有什么」不调工具，直接根据真实 context 回答', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '画布上有什么？' }] }));

    expect(callsOf(events)).toEqual([]);
    // 7 是 fixture 的真实元素数，凭证有效？来自真实 textDigest —— 说明它真的看到了 context。
    expect(deltas(events)).toContain('7 个元素');
    expect(deltas(events)).toContain('凭证有效？');
  });

  it('空画布时如实说空，不编内容', async () => {
    const store = createCanvasStore();
    const events = await collect(
      mock(),
      input({
        context: createContextBuilder().build({ store }),
        messages: [{ role: 'user', content: '画布上有什么' }],
      }),
    );

    expect(deltas(events)).toContain('空');
    expect(callsOf(events)).toEqual([]);
  });

  it('认不出来就说认不出来，不硬编一个工具调用', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '今天天气怎么样' }] }));

    expect(callsOf(events)).toEqual([]);
    expect(deltas(events)).toContain('没听懂');
  });
});

/* ================================================================ 模式 ==== */

describe('createMockRuntime · 执行模式', () => {
  it('plan_then_execute 先发 plan 事件，再干活', async () => {
    const events = await collect(
      mock(),
      input({ messages: [{ role: 'user', content: '画个流程图' }], mode: 'plan_then_execute' }),
    );
    const plan = events.find((e): e is Extract<AgentEvent, { type: 'plan' }> => e.type === 'plan')!;

    expect(typesOf(events).indexOf('plan')).toBeLessThan(typesOf(events).indexOf('tool_call'));
    expect(plan.steps.length).toBeGreaterThan(0);
    expect(plan.steps[0]!.status).toBe('in_progress');
    expect(plan.steps.slice(1).every((s) => s.status === 'pending')).toBe(true);
  });

  it('auto_with_rollback 不发 plan，直接干', async () => {
    const events = await collect(
      mock(),
      input({ messages: [{ role: 'user', content: '画个流程图' }], mode: 'auto_with_rollback' }),
    );

    expect(typesOf(events)).not.toContain('plan');
  });

  it('tool_call 的 view.status 交给 session 定，runtime 只报 running', async () => {
    const events = await collect(mock(), input({ messages: [{ role: 'user', content: '画个流程图' }] }));
    const view = events.find(
      (e): e is Extract<AgentEvent, { type: 'tool_call' }> => e.type === 'tool_call',
    )!.view;

    expect(view.status).toBe('running');
    expect(view.callId).toBe(callsOf(events)[0]!.id);
    expect(view.arguments).toEqual(callsOf(events)[0]!.arguments);
    expect(view.title).not.toBe('');
  });

  it('每个 tool_call 的 id 唯一，两次 run 也不会撞', async () => {
    const rt = mock();
    const first = callsOf(await collect(rt, input({ messages: [{ role: 'user', content: '画个流程图' }] })));
    const second = callsOf(await collect(rt, input({ messages: [{ role: 'user', content: '画个流程图' }] })));

    const ids = [...first, ...second].map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id !== '')).toBe(true);
  });
});

/* ==================================================== 看到工具结果之后 ==== */

describe('createMockRuntime · 看到工具结果之后', () => {
  const afterTool = (result: Extract<AgentMessage, { role: 'tool' }>['result']): AgentRunInput =>
    input({
      messages: [
        { role: 'user', content: '画个流程图' },
        {
          role: 'assistant',
          content: '好',
          toolCalls: [{ id: 'call-1', name: 'create_elements', arguments: {} }],
        },
        toolResult(result),
      ],
    });

  it('不再重复调同一个工具，改成总结', async () => {
    const events = await collect(
      mock(),
      afterTool({ ok: true, data: { count: 5 }, patch: null, message: '已创建 5 个元素' }),
    );

    expect(callsOf(events)).toEqual([]);
    expect(events[events.length - 1]).toEqual({ type: 'done', reason: 'complete' });
  });

  it('总结里带上真实的工具结果文案，不是自己编的', async () => {
    const events = await collect(
      mock(),
      afterTool({ ok: true, data: { count: 5 }, patch: null, message: '已创建 5 个元素：开始 → s-1' }),
    );

    expect(deltas(events)).toContain('已创建 5 个元素：开始 → s-1');
  });

  it('只读工具（patch 为 null）不误报「已经改好了」，也不拼出双句号', async () => {
    const events = await collect(
      mock(),
      afterTool({ ok: true, data: { surface: {} }, patch: null, message: '画了一张卡片「画布体检」。' }),
    );

    const text = deltas(events);
    expect(text).toBe('画了一张卡片「画布体检」。');
    expect(text).not.toContain('。。');
    expect(text).not.toContain('撤销');
  });

  it('真正改了画布（patch 非空）时才提示「已经改好了，不满意可以点撤销」', async () => {
    const events = await collect(
      mock(),
      afterTool({
        ok: true,
        data: { count: 1 },
        patch: {
          id: 'patch-1',
          source: 'agent',
          actor: 'agent:mock',
          createdAt: '2026-12-01T00:00:00.000Z',
          summary: '新建 1 个元素',
          ops: [],
        },
        message: '已创建 1 个元素。',
      }),
    );

    const text = deltas(events);
    expect(text).toBe('已创建 1 个元素。已经改好了，不满意可以点撤销。');
    expect(text).not.toContain('。。');
  });

  it('工具失败时把 error.message 原样转达，不吞错', async () => {
    const events = await collect(
      mock(),
      afterTool({
        ok: false,
        error: { code: 'EMPTY_TEXT', message: '便签内容不能为空' },
        patch: null,
        message: '失败了',
      }),
    );

    expect(deltas(events)).toContain('便签内容不能为空');
    expect(callsOf(events)).toEqual([]);
  });

  it('工具结果之后又有新的用户消息，就重新走意图识别', async () => {
    const runInput = afterTool({ ok: true, data: { count: 5 }, patch: null, message: '已创建 5 个元素' });
    runInput.messages.push({ role: 'user', content: '再加个便签' });

    const events = await collect(mock(), runInput);

    expect(callsOf(events)).toHaveLength(1);
    expect(callsOf(events)[0]!.name).toBe('create_elements');
  });
});

/* ============================================================ 取消/可控 ==== */

describe('createMockRuntime · 取消与自定义规则', () => {
  it('进来就已经 abort 时只发 status + done(aborted)', async () => {
    const controller = new AbortController();
    controller.abort();

    const events = await collect(
      mock(),
      input({ messages: [{ role: 'user', content: '画个流程图' }], signal: controller.signal }),
    );

    expect(events).toEqual([
      { type: 'status', status: 'thinking' },
      { type: 'done', reason: 'aborted' },
    ]);
  });

  it('可以传入自己的规则表，替换掉默认规则', async () => {
    const rt = mock({
      rules: [
        {
          name: 'custom',
          match: /自定义/,
          reply: '收到。',
          calls: () => [
            { id: 'fixed-1', name: 'create_elements', arguments: { elements: [] } },
            { id: 'fixed-2', name: 'create_elements', arguments: { elements: [] } },
          ],
        },
      ],
    });

    const events = await collect(rt, input({ messages: [{ role: 'user', content: '来个自定义的' }] }));

    expect(callsOf(events).map((c) => c.id)).toEqual(['fixed-1', 'fixed-2']);
    expect(deltas(events)).toBe('收到。');
  });

  it('自定义规则不匹配时走兜底，不会炸', async () => {
    const rt = mock({ rules: [{ name: 'only', match: /只认这句/, reply: '好' }] });

    const events = await collect(rt, input({ messages: [{ role: 'user', content: '别的' }] }));

    expect(events[events.length - 1]).toEqual({ type: 'done', reason: 'complete' });
    expect(deltas(events)).toContain('没听懂');
  });

  it('没有用户消息时不炸，给一句兜底', async () => {
    const events = await collect(mock(), input({ messages: [] }));

    expect(events[events.length - 1]!.type).toBe('done');
    expect(events.every((e) => e.type !== 'error')).toBe(true);
  });
});
