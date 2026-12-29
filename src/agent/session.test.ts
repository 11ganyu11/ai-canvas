import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../canvas/store';
import { createEmptyDoc } from '../types/canvas';
import type { CanvasDoc, CanvasElement, CanvasStoreApi, ElementId, GeometricElement } from '../types/canvas';
import { createContextBuilder } from './context/builder';
import type {
  AgentRunInput,
  AgentEvent,
  AgentRuntime,
  ApprovalDecision,
  CanvasPatch,
  ExecutionMode,
  ToolDefinition,
  ToolRegistry,
} from './protocol';
import { createMockRuntime, defaultMockRules, type MockRule, type MockRuntimeOptions } from './runtime/mock';
import { createElementsTool } from './tools/create-elements';
import { createSetPlanTool } from './tools/set-plan';
import { reviewCanvasTool } from './tools/review-canvas';
import { createToolRegistry } from './tools/registry';
import { createAgentSession, type AgentSession } from './session';

/* ============================================================== 基建 ==== */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');

describe('离线助手多轮操作', () => {
  it('只补缺少的否分支，保留已完成的判断节点，重复执行无改动且可撤销', async () => {
    const store = createCanvasStore({ doc: createEmptyDoc() });
    const { session } = harness({ store, mode: 'auto_with_rollback' });
    await collect(session, '帮我画个流程图');
    await collect(session, '给每个判断节点补上「否」分支，别让流程走一半就断了');
    expect(store.listElements()).toHaveLength(7);
    await collect(session, '再画个流程图');
    const first = store.getDoc();
    await collect(session, '补上否分支');
    const after = store.getDoc();
    expect(after.elements).toHaveLength(14);
    expect(after.elements.filter(e => e.type === 'connector' && e.label === '否')).toHaveLength(2);
    await collect(session, '补上否分支');
    expect(store.getDoc()).toBe(after);
    store.undo();
    expect(store.listElements()).toEqual(first.elements);
  });
});

function fixtureDoc(): CanvasDoc {
  return JSON.parse(readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8')) as CanvasDoc;
}

function fixtureStore(): CanvasStoreApi {
  return createCanvasStore({ doc: fixtureDoc() });
}

interface HarnessOptions {
  reviewWholeTurn?: boolean;
  rules?: MockRule[];
  /** 注册测试专属工具。写成回调是为了不用 any —— register 是泛型的。 */
  tools?: (registry: ToolRegistry) => void;
  mode?: ExecutionMode;
  maxToolSteps?: number;
  runtimeOptions?: MockRuntimeOptions;
  /** 换一个完全自定义的 runtime —— 用来演「runtime 不听话」这类情况。 */
  runtime?: AgentRuntime;
  store?: CanvasStoreApi;
}

interface Harness {
  session: AgentSession;
  store: CanvasStoreApi;
}

function harness(options: HarnessOptions = {}): Harness {
  const store = options.store ?? fixtureStore();
  const registry = createToolRegistry();
  registry.register(createElementsTool);
  options.tools?.(registry);

  const session = createAgentSession({
    reviewWholeTurn: options.reviewWholeTurn,
    registry,
    store,
    builder: createContextBuilder(),
    runtime:
      options.runtime ??
      createMockRuntime({ rules: options.rules ?? defaultMockRules(), ...options.runtimeOptions }),
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    ...(options.maxToolSteps === undefined ? {} : { maxToolSteps: options.maxToolSteps }),
  });

  return { session, store };
}

/**
 * 让测试用的工具在「执行途中」够到 session —— 模拟执行期间用户按了停止。
 * 生产代码里工具够不到 session（ToolContext 里没这个字段），这是测试专用后门。
 */
let sessionRef: AgentSession | undefined;

/* ---------------------------------------------------------- 事件收集 ---- */

async function collect(session: AgentSession, text: string): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const ev of session.send(text)) events.push(ev);
  return events;
}

/**
 * 看到 pending_approval 就按预设顺序答复 —— 模拟用户在 UI 上点按钮。
 *
 * 审批是「真的停下来」：send() 发完 done(awaiting_approval) 就结束了，
 * resolveApproval() 才开下一段。所以这里要跨段收集，不能只 for-await 一次。
 */
async function collectApproving(
  session: AgentSession,
  text: string,
  decisions: ApprovalDecision[],
): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  const queue = [...decisions];
  let stream: AsyncIterable<AgentEvent> = session.send(text);

  for (;;) {
    let decision: ApprovalDecision | undefined;
    for await (const ev of stream) {
      events.push(ev);
      if (ev.type === 'pending_approval') decision = queue.shift();
    }
    if (decision === undefined) return events;
    stream = session.resolveApproval(decision);
  }
}

function typesOf(events: readonly AgentEvent[]): string[] {
  return events.map((e) => e.type);
}

function lastOf(events: readonly AgentEvent[]): AgentEvent {
  const last = events[events.length - 1];
  if (last === undefined) throw new Error('一个事件都没有');
  return last;
}

function resultsOf(events: readonly AgentEvent[]) {
  return events.flatMap((e) => (e.type === 'tool_result' ? [e] : []));
}

function callsOf(events: readonly AgentEvent[]) {
  return events.flatMap((e) => (e.type === 'tool_call' ? [e] : []));
}

function patchesOf(events: readonly AgentEvent[]): CanvasPatch[] {
  return resultsOf(events).flatMap((e) => (e.patch === null ? [] : [e.patch]));
}

/* ------------------------------------------------------------ 元素名 --- */

function textOf(el: CanvasElement): string {
  return el.type === 'connector' ? el.label : el.text;
}

function geo(el: CanvasElement | undefined): GeometricElement {
  if (el === undefined) throw new Error('找不到这个元素');
  if (el.type === 'connector') throw new Error('这是连线，没有几何');
  return el;
}

/* ------------------------------------------------------- 测试专属工具 --- */

/** 高风险 + 必须确认 —— 用来验证「先确认后执行」。 */
function makeWipeTool(): ToolDefinition<{ ids: string[] }, { deleted: number }> {
  return {
    name: 'wipe_elements',
    title: '清空指定元素',
    description: '删除一批元素。专供审批流程测试的高风险工具。',
    parameters: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: '要删除的元素 id' },
      },
      required: ['ids'],
    },
    risk: 'high',
    requiresConfirmation: true,
    validate: (args) => {
      const a = args as { ids?: unknown } | null;
      if (a === null || typeof a !== 'object' || !Array.isArray(a.ids)) {
        return {
          ok: false,
          errors: [{ path: 'ids', message: '必须是字符串数组', code: 'VALIDATION_FAILED' as const }],
        };
      }
      return { ok: true, value: { ids: a.ids as string[] } };
    },
    execute: async (args, ctx) => {
      const patch = ctx.canvas.deleteElements(args.ids as ElementId[], 'agent');
      return {
        ok: true,
        data: { deleted: patch.ops.length },
        patch,
        message: `删掉了 ${patch.ops.length} 个元素`,
      };
    },
  };
}

function wipeRule(ids: string[] = ['n1']): MockRule {
  return {
    name: 'wipe',
    match: /清空|删掉/,
    reply: `好，我来处理 ${ids.join('、')}。`,
    calls: (ctx) => [{ id: ctx.nextCallId(), name: 'wipe_elements', arguments: { ids } }],
  };
}

/** 故意给出会被工具层拒绝的参数（text 元素却没给 text）。 */
function badArgsRule(): MockRule {
  return {
    name: 'bad-args',
    match: /弄坏/,
    reply: '那我试一下。',
    calls: (ctx) => [
      {
        id: ctx.nextCallId(),
        name: 'create_elements',
        arguments: { elements: [{ type: 'text', x: 10, y: 10 }] },
      },
    ],
  };
}

/** 一轮里发三个调用，用来压 maxToolSteps。 */
function threeCallRule(): MockRule {
  return {
    name: 'three',
    match: /三连/,
    reply: '好，连着做三次。',
    calls: (ctx) =>
      [1, 2, 3].map((i) => ({
        id: ctx.nextCallId(),
        name: 'create_elements',
        arguments: { elements: [{ type: 'note', text: `第 ${i} 张`, x: i * 300, y: 800 }] },
      })),
  };
}

/* ============================================================ 端到端 ==== */

describe('端到端：一句话 → 画布真的变', () => {
  it('「画个流程图」之后画布上真的多了 5 个元素', async () => {
    const { session, store } = harness();
    expect(store.listElements()).toHaveLength(7);

    const events = await collect(session, '帮我画个流程图');

    expect(store.listElements()).toHaveLength(12);
    expect(patchesOf(events)).toHaveLength(1);
    expect(patchesOf(events)[0]!.source).toBe('agent');
  });

  it('工具改画布产生的 patch 带着工具名 —— 刷新之后日志里还说得清是谁干的', async () => {
    const { session } = harness();
    const events = await collect(session, '帮我画个流程图');
    const patches = patchesOf(events);

    expect(patches.length).toBeGreaterThan(0);
    // toolCallId 只对当次会话有意义，重启之后对话没了就认不出来。
    // 名字跟着 patch 一起存进 IndexedDB，昨天的日志今天翻出来还认得出。
    expect(patches.every((patch) => typeof patch.toolName === 'string' && patch.toolName !== '')).toBe(true);
    expect(patches[0]!.toolName).toBe('创建元素');
  });

  it('新增形状的坐标是 relativeTo 算出来的，不是模型瞎猜的', async () => {
    const { session, store } = harness();
    const events = await collect(session, '帮我画个流程图');

    // 从 patch 里取这次真正新建的元素。不能按文本全画布找 ——
    // fixture 里本来就有一个叫「开始」的节点，会找死。
    const added = patchesOf(events)[0]!.ops.flatMap((op) => (op.kind === 'add' ? [op.element] : []));
    const byText = (t: string): CanvasElement => {
      const found = added.find((el) => textOf(el) === t);
      if (found === undefined) throw new Error(`这次新建里没有「${t}」`);
      return found;
    };

    const start = geo(byText('开始'));
    const check = geo(byText('条件满足？'));
    const end = geo(byText('结束'));

    // 起点贴在原内容正下方居中：x = 80 + (520-160)/2，y = 40 + 420 + 40
    expect({ x: start.x, y: start.y }).toEqual({ x: 260, y: 500 });
    // 条件框在起点下方 60 + 40
    expect({ x: check.x, y: check.y }).toEqual({ x: 260, y: 600 });
    // 结束框在条件框（高 80）下方 80 + 40
    expect({ x: end.x, y: end.y }).toEqual({ x: 260, y: 720 });

    // 而且平移到画布上真的落住了，不是只在 patch 里
    expect(store.listElements()).toHaveLength(12);
  });

  it('每个 tool_call 后面都跟着一个成功的 tool_result', async () => {
    const { session } = harness();
    const events = await collect(session, '帮我画个流程图');

    const calls = callsOf(events);
    const results = resultsOf(events);
    expect(calls).toHaveLength(1);
    expect(results).toHaveLength(1);
    expect(results[0]!.callId).toBe(calls[0]!.call.id);
    expect(results[0]!.result.ok).toBe(true);
    expect(typesOf(events).indexOf('tool_call')).toBeLessThan(typesOf(events).indexOf('tool_result'));
  });

  it('一整轮只发一个 done', async () => {
    const { session } = harness();
    const events = await collect(session, '帮我画个流程图');

    expect(events.filter((e) => e.type === 'done')).toHaveLength(1);
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'complete' });
  });

  it('跑完之后消息里留下了 assistant 和 tool，下一轮模型看得见', async () => {
    const { session } = harness();
    await collect(session, '帮我画个流程图');

    expect(session.getMessages().map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
  });

  it('一次 patch，一键撤销 —— Agent 改完还能原样退回去', async () => {
    const { session, store } = harness();
    await collect(session, '帮我画个流程图');
    expect(store.listElements()).toHaveLength(12);

    store.undo();

    expect(store.listElements()).toHaveLength(7);
    expect(store.listElements().map((e) => e.id).sort()).toEqual(['c1', 'c2', 'n1', 's1', 's2', 's3', 't1']);
  });
});

/* ====================================================== 工具失败兜底 ==== */

describe('工具失败不拖垮画布', () => {
  it('参数不合法时 tool_result 是 ok:false，画布一个元素都没多', async () => {
    const { session, store } = harness({ rules: [badArgsRule()] });

    const events = await collect(session, '弄坏它');

    const result = resultsOf(events)[0]!;
    expect(result.result.ok).toBe(false);
    expect(store.listElements()).toHaveLength(7);
    expect(patchesOf(events)).toHaveLength(0);
  });

  it('工具失败后 Agent 照常结束，画布还能用', async () => {
    const { session, store } = harness({ rules: [badArgsRule()] });

    const events = await collect(session, '弄坏它');

    expect(lastOf(events)).toEqual({ type: 'done', reason: 'complete' });
    expect(store.listElements()).toHaveLength(7);
    // 画布还能继续接活
    expect(() => store.createElements([{ type: 'shape', x: 0, y: 0 }])).not.toThrow();
  });

  it('失败信息是给模型看的人话，带着可纠正的 code', async () => {
    const { session } = harness({ rules: [badArgsRule()] });

    const events = await collect(session, '弄坏它');

    const result = resultsOf(events)[0]!;
    if (result.result.ok) throw new Error('本该失败');
    expect(result.result.error.code).toBe('EMPTY_TEXT');
    expect(result.result.error.message).toContain('elements[0]');
  });
});

/* ====================================================== 先确认后执行 ==== */

describe('整轮方案确认', () => {
  const setup = (maxToolSteps = 30) => harness({
    mode: 'plan_then_execute', reviewWholeTurn: true, maxToolSteps,
    tools: registry => registry.register(makeWipeTool()),
    rules: [{
      name: 'replace', match: /替换/, reply: '准备替换',
      calls: ctx => [
        { id: ctx.nextCallId(), name: 'wipe_elements', arguments: { ids: ['n1'] } },
        { id: ctx.nextCallId(), name: 'create_elements',
          arguments: { elements: [{ type: 'note', text: '重新设计', x: 32, y: 20 }] } },
      ],
    }],
  });

  it('两次写入只确认一次，预览和最终画布一致，撤销重做各一步', async () => {
    const { session, store } = setup();
    const before = store.listElements();
    const events = await collect(session, '替换');
    expect(events.filter(e => e.type === 'pending_approval')).toHaveLength(1);
    expect(resultsOf(events)).toHaveLength(0);
    const pending = session.getPendingAction()!;
    expect(pending.review?.steps).toBe(2);
    expect(pending.review?.patch.ops.map(op => op.kind)).toEqual(['add', 'remove']);
    expect(store.listElements()).toEqual(before);
    expect(store.getLog()).toHaveLength(0);
    store.setViewport({ x: 20, y: 5, zoom: 0.5 });
    for await (const e of session.resolveApproval({ kind: 'approve', actionId: pending.id })) {
      expect(e.type).not.toBe('pending_approval');
    }
    expect(store.listElements()).toEqual(pending.review!.doc.elements);
    expect(store.getLog()).toHaveLength(1);
    expect(store.getLog()[0]?.source).toBe('agent');
    store.undo();
    expect(store.listElements()).toEqual(before);
    store.redo();
    expect(store.listElements()).toEqual(pending.review!.doc.elements);
  });

  it.each(['拒绝', '改动', '停止', '超限'])('%s时不发布中间结果', async reason => {
    const { session, store } = setup(reason === '超限' ? 1 : 30);
    await collect(session, '替换');
    if (reason === '改动') store.updateElements([{ id: 'n1', patch: { text: '保留新编辑' } }]);
    if (reason === '停止') session.abort();
    const pending = session.getPendingAction();
    if (reason === '超限') expect(pending).toBeNull();
    else {
      for await (const _ of session.resolveApproval({ kind: reason === '拒绝' ? 'reject' : 'approve', actionId: pending!.id })) { /* 完成响应 */ }
    }
    expect(store.getElement('n1')).toBeDefined();
    if (reason === '改动') expect(store.getElement('n1')).toMatchObject({ text: '保留新编辑' });
    expect(store.getLog().filter(p => p.source === 'agent')).toHaveLength(0);
    expect(session.getMessages().some(m => m.role === 'tool')).toBe(false);
  });

  it('不涉及写入时正常回答，无需确认', async () => {
    const { session } = harness({ mode: 'plan_then_execute', reviewWholeTurn: true });
    const events = await collect(session, '画布上有什么');
    expect(typesOf(events)).toContain('text_delta');
    expect(session.getPendingAction()).toBeNull();
  });
});

describe('先确认后执行（plan_then_execute）', () => {
  it('新增便签先预览，批准前无写入，批准后仍能撤销', async () => {
    const { session, store } = harness({ mode: 'plan_then_execute' });
    const before = store.listElements();
    await collect(session, '加个便签：周五开会');
    const action = session.getPendingAction();
    expect(action?.preview).toContain('周五开会');
    expect(session.getHistory()[0]?.toolCalls[0]?.status).toBe('pending_approval');
    expect(store.listElements()).toEqual(before);
    expect(store.getLog()).toHaveLength(0);
    for await (const _ of session.resolveApproval({ kind: 'approve', actionId: action!.id })) { /* 消费执行结果 */ }
    expect(store.listElements()).toHaveLength(before.length + 1);
    store.undo();
    expect(store.listElements()).toEqual(before);
  });

  it('拒绝一批创建不会留下画布修改或撤销记录', async () => {
    const { session, store } = harness({ mode: 'plan_then_execute' });
    const before = store.listElements();
    await collectApproving(session, '帮我画个流程图', [{ kind: 'reject', actionId: 'pending-1' }]);
    expect(session.getHistory()[0]?.toolCalls[0]?.status).toBe('rejected');
    expect(store.listElements()).toEqual(before);
    expect(store.getLog()).toHaveLength(0);
  });

  const planMode: HarnessOptions = { mode: 'plan_then_execute', rules: [wipeRule()], tools: (r) => r.register(makeWipeTool()) };

  it('高风险工具会停下来等用户点头', async () => {
    const { session } = harness(planMode);

    const events = await collectApproving(session, '清空它', []);
    const pending = events.find((e) => e.type === 'pending_approval');

    expect(pending).toBeDefined();
    if (pending?.type !== 'pending_approval') throw new Error('没有停下来');
    expect(pending.action.tool.name).toBe('wipe_elements');
    expect(pending.action.tool.risk).toBe('high');
    expect(pending.action.call.arguments).toEqual({ ids: ['n1'] });
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'awaiting_approval' });
  });

  it('approve 之后工具真的执行了', async () => {
    const { session, store } = harness(planMode);
    const actionId = 'pending-1';

    const events = await collectApproving(session, '清空它', [{ kind: 'approve', actionId }]);

    expect(store.getElement('n1')).toBeUndefined();
    expect(resultsOf(events)[0]!.result.ok).toBe(true);
    const resolved = events.find((e) => e.type === 'approval_resolved');
    expect(resolved).toEqual({ type: 'approval_resolved', actionId, decision: { kind: 'approve', actionId } });
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'complete' });
  });

  it('reject 之后工具一次都没跑，画布没变', async () => {
    const { session, store } = harness(planMode);

    const events = await collectApproving(session, '清空它', [
      { kind: 'reject', actionId: 'pending-1', reason: '别删' },
    ]);

    expect(store.getElement('n1')).toBeDefined();
    expect(store.listElements()).toHaveLength(7);
    const result = resultsOf(events)[0]!;
    expect(result.result.ok).toBe(false);
    if (result.result.ok) throw new Error('本该被拒');
    expect(result.result.error.code).toBe('ABORTED');
    expect(result.result.error.message).toContain('别删');
  });

  it('modify 用用户改过的参数执行', async () => {
    const { session, store } = harness(planMode);

    await collectApproving(session, '清空它', [
      { kind: 'modify', actionId: 'pending-1', arguments: { ids: ['t1'] } },
    ]);

    expect(store.getElement('t1')).toBeUndefined();
    expect(store.getElement('n1')).toBeDefined();
  });

  it('等确认之前先把自己打算做什么说出来了', async () => {
    const { session } = harness(planMode);

    const events = await collectApproving(session, '清空它', []);
    const types = typesOf(events);

    expect(types.indexOf('text_delta')).toBeLessThan(types.indexOf('pending_approval'));
  });

  it('auto_with_rollback 下高风险工具不问，直接跑（靠一键撤销兜底）', async () => {
    const { session, store } = harness({
      mode: 'auto_with_rollback',
      rules: [wipeRule()],
      tools: (r) => r.register(makeWipeTool()),
    });

    const events = await collect(session, '清空它');

    expect(typesOf(events)).not.toContain('pending_approval');
    expect(store.getElement('n1')).toBeUndefined();
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'complete' });
  });
});

/* ================================================== 执行方式可以切 ==== */

describe('执行方式可以运行时切换', () => {
  // 界面上那个「自动执行 / 先确认」开关要的就是这组行为。
  // 在这之前 mode 只能在 createAgentSession 时定死，产品里等于没有审批。
  const risky: HarnessOptions = { rules: [wipeRule()], tools: (r) => r.register(makeWipeTool()) };

  it('默认是 auto_with_rollback', () => {
    const { session } = harness();

    expect(session.getMode()).toBe('auto_with_rollback');
  });

  it('建会话时传的 mode 能读回来', () => {
    const { session } = harness({ mode: 'plan_then_execute' });

    expect(session.getMode()).toBe('plan_then_execute');
  });

  it('切成 plan_then_execute 之后，高风险工具真的会停下来等确认', async () => {
    const { session, store } = harness(risky);
    session.setMode('plan_then_execute');

    const events = await collect(session, '清空它');

    expect(typesOf(events)).toContain('pending_approval');
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'awaiting_approval' });
    expect(store.getElement('n1')).toBeDefined();
  });

  it('再切回 auto_with_rollback，又直接跑了', async () => {
    const { session, store } = harness({ ...risky, mode: 'plan_then_execute' });
    session.setMode('auto_with_rollback');

    const events = await collect(session, '清空它');

    expect(typesOf(events)).not.toContain('pending_approval');
    expect(store.getElement('n1')).toBeUndefined();
  });

  it('切换方式不丢会话历史 —— 切完还接着聊', async () => {
    const { session } = harness();

    await collect(session, '你好');
    const before = session.getMessages().length;
    session.setMode('plan_then_execute');
    await collect(session, '再问你一句');

    expect(session.getMessages().length).toBeGreaterThan(before);
  });

  it('一轮跑到一半切开关，不影响这一轮', async () => {
    // 一轮跑到一半把审批规则改掉，会让「已经点了发送的那一次」行为前后不一致：
    // 用户看着屏幕上的「先确认」，结果东西已经被删了。模式在建 RunState 时快照一次。
    const { session, store } = harness({ ...risky, mode: 'plan_then_execute' });
    const events: AgentEvent[] = [];

    for await (const ev of session.send('清空它')) {
      events.push(ev);
      // 模型还在说话的时候，用户把开关切到「自动执行」
      if (ev.type === 'text_delta') session.setMode('auto_with_rollback');
    }

    expect(session.getMode()).toBe('auto_with_rollback'); // 开关确实变了
    expect(typesOf(events)).toContain('pending_approval'); // 但这一轮仍按老规则停下来
    expect(store.getElement('n1')).toBeDefined();
  });
});

/* ==================================================== 中止与步数上限 ==== */

describe('中止与步数上限', () => {
  it('abort() 之后 done 是 aborted，画布没被碰过', async () => {
    const { session, store } = harness();
    const events: AgentEvent[] = [];

    for await (const ev of session.send('帮我画个流程图')) {
      events.push(ev);
      if (ev.type === 'status' && ev.status === 'thinking') session.abort();
    }

    expect(lastOf(events)).toEqual({ type: 'done', reason: 'aborted' });
    expect(store.listElements()).toHaveLength(7);
  });

  it('abort() 之后不再执行任何工具', async () => {
    const { session, store } = harness({ rules: [wipeRule()], tools: (r) => r.register(makeWipeTool()) });
    const events: AgentEvent[] = [];

    for await (const ev of session.send('清空它')) {
      events.push(ev);
      if (ev.type === 'tool_call') session.abort();
    }

    expect(store.getElement('n1')).toBeDefined();
    expect(resultsOf(events)).toHaveLength(0);
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'aborted' });
  });

  it('Runtime 不听话地继续推事件时，session 自己停止消费', async () => {
    // 真实模型是流式返回的，用户点了停止它不会立刻闭嘴。
    // session 不能指望 runtime 乖 —— 它必须在自己的循环里检查中止。
    let pulled = 0;
    const stubborn: AgentRuntime = {
      id: 'test:stubborn',
      kind: 'mock',
      displayName: '不听话的运行时',
      capabilities: { streaming: true, toolCalling: true },
      async *run(): AsyncGenerator<AgentEvent> {
        yield { type: 'status', status: 'thinking' };
        sessionRef?.abort();
        for (let i = 0; i < 5; i += 1) {
          pulled += 1;
          yield { type: 'text_delta', text: `第 ${i + 1} 段` };
        }
        yield { type: 'done', reason: 'complete' };
      },
    };

    const { session, store } = harness({ runtime: stubborn });
    sessionRef = session;

    const events = await collect(session, '随便说点什么');

    // for-await 是惰性的：第一段已经被拉出来了，但检查完就不该再拉第二段。
    expect(pulled).toBe(1);
    expect(typesOf(events)).toEqual(['status', 'done']);
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'aborted' });
    expect(store.listElements()).toHaveLength(7);
  });

  it('一轮里第一个工具还在执行时按了停止，后面那个就不许再跑', async () => {
    let ran = 0;
    const stopper: ToolDefinition<Record<string, never>, { shots: number }> = {
      name: 'fire_one',
      title: '打一枪',
      description: '测试用：第一次执行时顺手把这一轮停掉。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      risk: 'low',
      requiresConfirmation: false,
      validate: () => ({ ok: true, value: {} }),
      execute: async () => {
        ran += 1;
        sessionRef?.abort();
        return { ok: true, data: { shots: ran }, patch: null, message: `第 ${ran} 枪` };
      },
    };

    const twoShots: MockRule = {
      name: 'two-shots',
      match: /连开两枪/,
      reply: '好，连开两枪。',
      calls: (ctx) => [
        { id: ctx.nextCallId(), name: 'fire_one', arguments: {} },
        { id: ctx.nextCallId(), name: 'fire_one', arguments: {} },
      ],
    };

    const { session, store } = harness({ rules: [twoShots], tools: (r) => r.register(stopper) });
    sessionRef = session;

    const events = await collect(session, '连开两枪');

    expect(ran).toBe(1); // 第二枪没打出去
    expect(callsOf(events)).toHaveLength(2); // 模型确实要了两次
    expect(resultsOf(events)).toHaveLength(1);
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'aborted' });
    expect(store.listElements()).toHaveLength(7);
  });

  it('审批卡片还挂着的时候按了停止 → 事后再点批准也不执行', async () => {
    // 这条走的是「恢复审批」那条路径，它自己没有中止检查，
    // 全靠 invokeCall 开头那一行兜住。删掉那行，这里会把 n1 删掉。
    const { session, store } = harness({
      mode: 'plan_then_execute',
      rules: [wipeRule()],
      tools: (r) => r.register(makeWipeTool()),
    });

    const first = await collect(session, '清空它');
    expect(lastOf(first)).toEqual({ type: 'done', reason: 'awaiting_approval' });
    expect(session.getPendingAction()).not.toBeNull();

    // 用户等得不耐烦，按了停止。
    session.abort();

    // 然后（手滑，或者界面晚了一帧）批准按钮的回调才到。
    const second: AgentEvent[] = [];
    for await (const ev of session.resolveApproval({ kind: 'approve', actionId: 'pending-1' })) {
      second.push(ev);
    }

    expect(store.getElement('n1')).toBeDefined(); // 画布没被动过
    expect(resultsOf(second)).toHaveLength(0);
    expect(lastOf(second)).toEqual({ type: 'done', reason: 'aborted' });
  });

  it('maxToolSteps 到了就停，并说清是步数上限', async () => {
    const { session, store } = harness({ rules: [threeCallRule()], maxToolSteps: 2 });

    const events = await collect(session, '三连');

    expect(resultsOf(events)).toHaveLength(2);
    expect(store.listElements()).toHaveLength(9);
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'max_steps' });
  });

  it('没超上限时步数不影响正常收尾', async () => {
    const { session } = harness({ rules: [threeCallRule()], maxToolSteps: 8 });

    const events = await collect(session, '三连');

    expect(resultsOf(events)).toHaveLength(3);
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'complete' });
  });
});

/* ========================================================== 执行历史 ==== */

describe('执行历史', () => {
  it('历史里有一条 record，指令/工具调用/patch/状态都在', async () => {
    const { session } = harness();
    await collect(session, '帮我画个流程图');

    const history = session.getHistory();
    expect(history).toHaveLength(1);

    const record = history[0]!;
    expect(record.instruction).toBe('帮我画个流程图');
    expect(record.status).toBe('done');
    expect(record.toolCalls).toHaveLength(1);
    expect(record.toolCalls[0]!.name).toBe('create_elements');
    expect(record.toolCalls[0]!.status).toBe('succeeded');
    expect(record.patches).toHaveLength(1);
    // 时间戳是 ISO 字符串不是 Date —— 要能 JSON 序列化后原样恢复（操作日志要落盘）
    expect(typeof record.startedAt).toBe('string');
    expect(typeof record.finishedAt).toBe('string');
    expect(Number.isNaN(Date.parse(record.startedAt))).toBe(false);
    expect(Number.isNaN(Date.parse(record.finishedAt!))).toBe(false);
  });

  it('patch 上带着是哪次工具调用改的（UI 才连得起来）', async () => {
    const { session } = harness();
    const events = await collect(session, '帮我画个流程图');

    const call = callsOf(events)[0]!;
    expect(patchesOf(events)[0]!.toolCallId).toBe(call.call.id);
  });

  it('plan 模式下计划步骤也进了历史', async () => {
    const { session } = harness({ mode: 'plan_then_execute' });
    await collect(session, '帮我画个流程图');

    const plan = session.getHistory()[0]!.plan;
    expect(plan).toBeDefined();
    expect(plan!.map((s) => s.text)).toEqual(['搭主干：开始 / 判断 / 结束', '用连线串起来', '标出「是」分支']);
  });

  it('两次 send 的历史累积成两条，消息也接着往后长', async () => {
    const { session } = harness();

    await collect(session, '帮我画个流程图');
    await collect(session, '画布上有什么？');

    expect(session.getHistory()).toHaveLength(2);
    expect(session.getMessages()[0]).toEqual({ role: 'user', content: '帮我画个流程图' });
  });

  it('整轮被用户拒掉时记录状态是 rejected', async () => {
    const { session } = harness({
      mode: 'plan_then_execute',
      rules: [wipeRule()],
      tools: (r) => r.register(makeWipeTool()),
    });

    await collectApproving(session, '清空它', [{ kind: 'reject', actionId: 'pending-1' }]);

    expect(session.getHistory()[0]!.status).toBe('rejected');
  });

  it('中止的那一轮也在历史里，状态是 aborted', async () => {
    const { session } = harness();

    for await (const ev of session.send('帮我画个流程图')) {
      if (ev.type === 'status' && ev.status === 'thinking') session.abort();
    }

    expect(session.getHistory()[0]!.status).toBe('aborted');
  });
});

/* ========================================================== 事件顺序 ==== */

describe('事件顺序', () => {
  it('thinking → 工具 → 结果 → done', async () => {
    const { session } = harness();
    const events = await collect(session, '帮我画个流程图');

    const types = typesOf(events);
    expect(types[0]).toBe('status');
    expect(types.indexOf('tool_result')).toBeLessThan(types.lastIndexOf('text_delta'));
    expect(types[types.length - 1]).toBe('done');
  });

  it('calling_tool 状态不会连着出两次', async () => {
    const { session } = harness();
    const events = await collect(session, '帮我画个流程图');

    const statuses = events.flatMap((e) => (e.type === 'status' ? [e.status] : []));
    for (let i = 1; i < statuses.length; i += 1) {
      expect(statuses[i] === 'calling_tool' && statuses[i - 1] === 'calling_tool').toBe(false);
    }
  });

  it('第二轮真的重新看了画布（上下文里有刚建的元素）', async () => {
    const { session } = harness();
    const events = await collect(session, '帮我画个流程图');

    // 收尾那句是读了真实工具结果之后说的
    const text = events.flatMap((e) => (e.type === 'text_delta' ? [e.text] : [])).join('');
    expect(text).toContain('已创建 5 个元素');
  });
});

/* ==================================================== 步数上限能调 ==== */

/** 把事件流里助手说过的话捞出来。AgentMessage 是个联合类型，得先收窄。 */
function collectAssistantText(events: readonly AgentEvent[]): string[] {
  return events.flatMap((ev) =>
    ev.type === 'message' && ev.message.role === 'assistant' ? [ev.message.content] : [],
  );
}

describe('步数上限', () => {
  it('默认够画一张复杂流程图（不是 8 步就停）', () => {
    const { session } = harness();
    expect(session.getMaxToolSteps()).toBeGreaterThanOrEqual(30);
  });

  it('建会话时传的步数上限读得回来', () => {
    const { session } = harness({ maxToolSteps: 5 });
    expect(session.getMaxToolSteps()).toBe(5);
  });

  it('运行时调大，下一轮就多跑几步', async () => {
    const { session } = harness({ rules: [threeCallRule()], maxToolSteps: 1 });

    const first = await collect(session, '三连');
    expect(lastOf(first)).toEqual({ type: 'done', reason: 'max_steps' });
    expect(resultsOf(first)).toHaveLength(1);

    session.setMaxToolSteps(8);
    const second = await collect(session, '再来一次三连');
    expect(lastOf(second)).toEqual({ type: 'done', reason: 'complete' });
    expect(resultsOf(second)).toHaveLength(3);
  });

  it('调小也生效', async () => {
    const { session } = harness({ rules: [threeCallRule()] });
    session.setMaxToolSteps(2);
    const events = await collect(session, '三连');
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'max_steps' });
  });

  it('传 0 或负数按 1 算，不会变成一步都不跑', () => {
    const { session } = harness();
    session.setMaxToolSteps(0);
    expect(session.getMaxToolSteps()).toBe(1);
    session.setMaxToolSteps(-5);
    expect(session.getMaxToolSteps()).toBe(1);
    session.setMaxToolSteps(100000);
    expect(session.getMaxToolSteps()).toBeLessThanOrEqual(200);
  });

  it('撞到上限时明说一句，不是默默停住', async () => {
    const { session } = harness({ rules: [threeCallRule()], maxToolSteps: 2 });

    const events = await collect(session, '三连');
    const said = collectAssistantText(events).filter((text) => /步数/.test(text));
    // 「画到一半没了」和「画到一半它告诉你为什么停」是两种体验。
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('2');
    expect(said[0]).toMatch(/继续/);
    // 那句话必须排在 done 前面，否则界面收到 done 就把流关掉了。
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'max_steps' });
  });

  it('正常收尾时不会多嘴', async () => {
    const { session } = harness({ rules: [threeCallRule()], maxToolSteps: 8 });
    const events = await collect(session, '三连');
    expect(collectAssistantText(events).filter((text) => /步数/.test(text))).toHaveLength(0);
  });
});

describe('技能 · 这一轮该照着哪份做法', () => {
  /** 只记下 runtime 收到了什么，什么也不做。 */
  function recordingRuntime(): { runtime: AgentRuntime; inputs: AgentRunInput[] } {
    const inputs: AgentRunInput[] = [];
    const runtime: AgentRuntime = {
      id: 'recording',
      kind: 'mock',
      displayName: '记录用',
      capabilities: { streaming: false, toolCalling: true },
      async *run(input) {
        inputs.push(input);
        yield { type: 'done', reason: 'complete' } as AgentEvent;
      },
    };
    return { runtime, inputs };
  }

  it('用户说「画一个登录流程图」，会话会把流程图那份挑好交给 runtime', async () => {
    const rec = recordingRuntime();
    const { session } = harness({ runtime: rec.runtime });

    await collect(session, '画一个登录流程图');

    expect(rec.inputs).toHaveLength(1);
    expect(rec.inputs[0]?.skills?.map((s) => s.id)).toContain('flowchart');
  });

  it('说一句和画布无关的话，一份都不给 —— 别拿「流程图怎么画」去回答「你好」', async () => {
    const rec = recordingRuntime();
    const { session } = harness({ runtime: rec.runtime });

    await collect(session, '你好');

    expect(rec.inputs[0]?.skills ?? []).toEqual([]);
  });
});

describe('计划 · 先说要怎么做，再动手', () => {
  const planTool = (registry: ToolRegistry): void => {
    registry.register(createSetPlanTool() as never);
  };

  it('调用 set_plan 之后，界面收到一条 plan 事件（真模型也一样，翻译在 session 这层做）', async () => {
    const { session } = harness({
      tools: planTool,
      rules: [
        {
          name: 'plan-first',
          match: /画/,
          reply: '好，我分两步做。',
          calls: (ctx) => [
            { id: ctx.nextCallId(), name: 'set_plan', arguments: { steps: ['先看画布', '再建三个框'] } },
          ],
        },
      ],
    });
    const events = await collect(session, '画一张流程图');
    const plan = events.filter((ev) => ev.type === 'plan');
    expect(plan).toHaveLength(1);
    if (plan[0]?.type !== 'plan') throw new Error('expected plan');
    expect(plan[0].steps.map((step) => step.text)).toEqual(['先看画布', '再建三个框']);
    expect(plan[0].steps.every((step) => step.status === 'pending')).toBe(true);
    expect(plan[0].steps.map((step) => step.id)).toEqual(['plan-1', 'plan-2']);
  });

  it('别的工具不会冒出一条计划', async () => {
    const { session } = harness({
      tools: (registry) => registry.register(reviewCanvasTool as never),
      rules: [
        {
          name: 'review-only',
          match: /看看/,
          reply: '我看看。',
          calls: (ctx) => [{ id: ctx.nextCallId(), name: 'review_canvas', arguments: {} }],
        },
      ],
    });
    const events = await collect(session, '看看有什么问题');
    expect(events.some((ev) => ev.type === 'plan')).toBe(false);
  });

  it('set_plan 不改画布、不进撤销栈', async () => {
    const { session, store } = harness({
      tools: planTool,
      rules: [
        {
          name: 'plan-only',
          match: /画/,
          reply: '两步。',
          calls: (ctx) => [{ id: ctx.nextCallId(), name: 'set_plan', arguments: { steps: ['看', '建'] } }],
        },
      ],
    });
    const before = JSON.stringify(store.getDoc());
    await collect(session, '画一张流程图');
    expect(JSON.stringify(store.getDoc())).toBe(before);
    expect(store.getHistory()).toHaveLength(0);
  });
});

describe('被新消息顶掉的那一轮 · 记录不能永远停在 running', () => {
  it('挂起等确认时来了新指令：旧记录标成 aborted，并且有结束时间', async () => {
    const { session } = harness({
      mode: 'plan_then_execute',
      rules: [wipeRule()],
      tools: (r) => r.register(makeWipeTool()),
    });

    const first = await collect(session, '清空画布');
    expect(first.some((e) => e.type === 'pending_approval')).toBe(true);
    const record = session.getHistory()[0]!;
    expect(record.status).toBe('running');

    // 用户没点确认，直接又说了一句话 —— 旧的那一轮被顶掉。
    await collect(session, '算了我先不改了');

    expect(record.status).toBe('aborted');
    expect(typeof record.finishedAt).toBe('string');
  });
});

describe('步数上限 · 用完最后一步就收尾，不再白跑一次模型', () => {
  it('上限 2、三个调用：只调两次模型，第二次之后直接收尾', async () => {
    // 曾经是「先减一再跑」：第 3 次还会去问一次模型，拿到调用之后才发现
    // 预算空了，结果是白白多烧一次 token 再报 max_steps。
    const { session } = harness({ rules: [threeCallRule()], maxToolSteps: 2 });

    const events = await collect(session, '三连');
    const modelTurns = events.filter((e) => e.type === 'message').length;

    expect(modelTurns).toBe(2);
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'max_steps' });
  });
});

describe('会话恢复 · 刷新后接着聊、历史记录不丢也不撞号', () => {
  it('传入 initialMessages / initialHistory 后原样可读，且后续新记录 id 递增不撞号', async () => {
    const store = createCanvasStore();
    const runtime = createMockRuntime({ delayMs: 0 });
    const session = createAgentSession({
      store,
      runtime,
      registry: createToolRegistry(),
      builder: createContextBuilder(),
      initialMessages: [
        { role: 'user', content: '上一轮的问题' },
        { role: 'assistant', content: '上一轮的回答' },
      ],
      initialHistory: [
        {
          id: 'exec-5',
          instruction: '上一轮的问题',
          startedAt: '2026-12-01T00:00:00.000Z',
          finishedAt: '2026-12-01T00:00:01.000Z',
          status: 'done',
          toolCalls: [],
          patches: [],
        },
      ],
    });

    expect(session.getMessages()).toHaveLength(2);
    expect(session.getHistory()).toHaveLength(1);

    await collect(session, '画布上有什么');

    expect(session.getMessages().length).toBeGreaterThan(2);
    expect(session.getHistory()).toHaveLength(2);
    expect(session.getHistory()[1]!.id).toBe('exec-6');
  });
});

describe('P0 回归 · 步数提示、工具署名时机、审批校验与并发防重入', () => {
  it('max_steps 触发时也会发出 text_delta，流式气泡界面能直接看到引导提示', async () => {
    const { session } = harness({ rules: [threeCallRule()], maxToolSteps: 2 });
    const events = await collect(session, '三连');
    const streamed = events
      .filter((e): e is Extract<AgentEvent, { type: 'text_delta' }> => e.type === 'text_delta')
      .map((e) => e.text)
      .join('');
    expect(streamed).toContain('步数上限（2 步）');
    expect(lastOf(events)).toEqual({ type: 'done', reason: 'max_steps' });
  });

  it('onPatch 同步广播时就已经携带 toolCallId 与 toolName', async () => {
    const { session, store } = harness();
    const seen: Array<{ callId?: string; toolName?: string }> = [];
    store.onPatch((patch) => {
      seen.push({ callId: patch.toolCallId, toolName: patch.toolName });
    });

    await collect(session, '帮我画个流程图');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]!.callId).toBeTruthy();
    expect(seen[0]!.toolName).toBe('创建元素');
  });

  it('resolveApproval 收到不匹配的 actionId 时返回空流且保留原待审批状态', async () => {
    const { session, store } = harness({
      mode: 'plan_then_execute',
      rules: [wipeRule()],
      tools: (r) => r.register(makeWipeTool()),
    });

    await collect(session, '清空它');
    expect(session.getPendingAction()?.id).toBe('pending-1');

    const ignored: AgentEvent[] = [];
    for await (const ev of session.resolveApproval({ kind: 'approve', actionId: 'wrong-id' })) {
      ignored.push(ev);
    }

    expect(ignored).toHaveLength(0);
    expect(store.getElement('n1')).toBeDefined();
    expect(session.getPendingAction()?.id).toBe('pending-1');
  });

  it('前一次 send 尚未结束时再次 send，会自动 abort 旧流的 signal', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const holder: { release?: () => void } = {};
    const slowRuntime: AgentRuntime = {
      id: 'test:slow',
      kind: 'mock',
      displayName: '慢速测试运行时',
      capabilities: { streaming: true, toolCalling: false },
      async *run(input): AsyncGenerator<AgentEvent> {
        signals.push(input.signal);
        if (signals.length === 1) {
          yield { type: 'status', status: 'thinking' };
          await new Promise<void>((resolve) => {
            holder.release = resolve;
          });
        }
        yield { type: 'text_delta', text: '完成' };
        yield { type: 'done', reason: 'complete' };
      },
    };

    const { session } = harness({ runtime: slowRuntime });
    const firstIter = session.send('第一句')[Symbol.asyncIterator]();
    await firstIter.next(); // 停在第一句运行中

    expect(signals[0]?.aborted).toBe(false);

    const secondEvents = await collect(session, '第二句');
    expect(signals[0]?.aborted).toBe(true);
    expect(lastOf(secondEvents)).toEqual({ type: 'done', reason: 'complete' });

    holder.release?.();
    await firstIter.return?.();
  });

  it('审批卡 estimatedOps 按真实影响元素数量计算，不再写死为 1', async () => {
    const { session } = harness({
      mode: 'plan_then_execute',
      rules: [wipeRule(['s1', 's2', 'n1'])],
      tools: (r) => r.register(makeWipeTool()),
    });

    const events = await collect(session, '清空它');
    const pending = events.find((e) => e.type === 'pending_approval');
    expect(pending?.type).toBe('pending_approval');
    if (pending?.type === 'pending_approval') {
      expect(pending.action.estimatedOps).toBe(3);
    }
  });
});
