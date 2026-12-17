import { isConnector, type ActorId, type CanvasStoreApi } from '../types/canvas';
import { selectSkills } from './skills';
import { beginReview, commitReview, reviewAction, type TurnReview } from './turn-review';
import { SET_PLAN_TOOL_NAME, planStepsOf } from './tools/set-plan';
import type {
  AgentEvent,
  AgentMessage,
  AgentRunInput,
  AgentRuntime,
  ApprovalDecision,
  CanvasContext,
  ContextBuilder,
  ExecutionMode,
  ExecutionRecord,
  PendingAction,
  ToolCall,
  ToolCallView,
  ToolContext,
  ToolRegistry,
  ToolResult,
} from './protocol';

/**
 * 一轮里最多执行多少次工具调用。
 *
 * 原来是 8 —— 那是防死循环用的，但当产品用是不够的：一张「注册流程」要建 4 个节点
 * 加 3 条连线，模型很自然拆成 建节点 → 连线 → 排版 → 补文字 好几轮，8 步会在
 * 画到一半的时候停下。30 步能覆盖「一句话生成一张中等流程图 + 自我纠正几次」。
 *
 * 它**不是**模型的思考时间预算，只是工具调用的次数闸门：模型每轮想多久由它自己决定。
 */
const DEFAULT_MAX_TOOL_STEPS = 30;

/** 上限的边界。界面上的档位和手填的值都要夹在这个区间里。 */
export const MIN_TOOL_STEPS = 1;
export const MAX_TOOL_STEPS = 200;

function clampToolSteps(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_TOOL_STEPS;
  return Math.min(MAX_TOOL_STEPS, Math.max(MIN_TOOL_STEPS, Math.floor(value)));
}

type DoneReason = 'complete' | 'aborted' | 'max_steps' | 'awaiting_approval';

/* ============================================================ 会话接口 ==== */

export interface AgentSessionOptions {
  registry: ToolRegistry;
  store: CanvasStoreApi;
  runtime: AgentRuntime;
  builder: ContextBuilder;
  /** 默认 auto_with_rollback —— 先能用起来，高风险再切 plan_then_execute。 */
  mode?: ExecutionMode;
  /** 内置工具只通过 canvas 产生改动，可以在隔离副本上完成整轮再确认。 */
  reviewWholeTurn?: boolean;
  maxToolSteps?: number;
  actor?: ActorId;
  now?: () => Date;
  /** 从本地存储恢复的会话消息（刷新后继续多轮对话）。 */
  initialMessages?: readonly AgentMessage[];
  /** 从本地存储恢复的执行历史（刷新后继续保留 Agent 执行记录）。 */
  initialHistory?: readonly ExecutionRecord[];
}

/**
 * Agent 会话：把 Runtime / ToolRegistry / CanvasStore / ContextBuilder 接成一个循环。
 *
 * 为什么需要它：`AgentRunInput` 里既没有 store 也没有 registry，而 `AgentEvent` 里
 * 既有 tool_call 又有 tool_result —— 中间的「谁来执行」原本谁都不负责。
 * session 就是那个缺掉的一环，界面只跟它打交道。
 *
 * 一轮的形状：构建上下文 → 跑 Runtime → 拿到 tool_call → 执行 → 把结果塞回消息 →
 * 再跑 Runtime 看它怎么说。对上 maxToolSteps 就停。
 */
export interface AgentSession {
  /** 发一句话，拿到事件流。可能停在审批点（done: awaiting_approval）。 */
  send(text: string): AsyncIterable<AgentEvent>;
  /** 回答上一个 pending_approval，继续跑。没有等待中的审批就返回空流。 */
  resolveApproval(decision: ApprovalDecision): AsyncIterable<AgentEvent>;
  /** 中止正在跑的这一轮。工具不会再被调用。 */
  abort(): void;
  /** 会话历史。下一轮会整段发给模型。 */
  getMessages(): readonly AgentMessage[];
  /** 执行历史。操作日志面板直接渲染。 */
  getHistory(): readonly ExecutionRecord[];
  /** 当前卡在审批点上的动作，没有就是 null（界面刷新后靠它还原那张确认卡片）。 */
  getPendingAction(): PendingAction | null;
  /**
   * 当前执行方式。界面上的「自动执行 / 先确认」开关读它。
   *
   * 不在 options 里当只读值，是因为它必须是**运行时能切**的：用户点一下开关
   * 就该生效，而不是要重建整个会话（重建会丢掉对话历史）。
   */
  getMode(): ExecutionMode;
  /**
   * 换执行方式。**下一轮**生效，正在跑的这一轮不受影响 ——
   * 一轮跑到一半把审批规则改掉，会让「已经点了发送的那一次」行为前后不一致。
   */
  setMode(mode: ExecutionMode): void;
  /**
   * 一轮里最多跑多少次工具调用。界面上的「步数上限」读它。
   *
   * 和 `getMode()` 一样是**运行时能改**的：用户看着 Agent 画到一半停下，
   * 应该能直接把上限调大再来一次，而不是新建一个会话把对话历史丢掉。
   */
  getMaxToolSteps(): number;
  /** 换步数上限。同样是**下一轮**生效。 */
  setMaxToolSteps(steps: number): void;
}

/* ============================================================ 内部状态 ==== */

interface RunState {
  draft?: TurnReview;
  messages: AgentMessage[];
  text: string;
  record: ExecutionRecord;
  controller: AbortController;
  mode: ExecutionMode;
  maxToolSteps: number;
  actor: ActorId;
  /** 已经调用过几次工具（跨轮累计）。 */
  steps: number;
  /** 被用户拒掉的次数 / 真正执行掉的次数 —— 合起来决定这条记录算 done 还是 rejected。 */
  rejected: number;
  executed: number;
  /** 本轮 Runtime 要求执行的调用，以及做到第几个了。 */
  pendingCalls: ToolCall[];
  pendingIndex: number;
  stopReason: DoneReason | null;
  lastStatus: 'thinking' | 'calling_tool' | 'streaming' | 'idle' | null;
  awaiting: PendingAction | null;
}

interface RuntimeOutcome {
  calls: ToolCall[];
  done: DoneReason;
  aborted: boolean;
}

async function* emptyEvents(): AsyncGenerator<AgentEvent> {
  // 没有等待中的审批 —— 给个空流，调用方不用特判 undefined。
}

/* ============================================================== 工厂 ==== */

function maxRecordSeq(records: readonly ExecutionRecord[]): number {
  let max = records.length;
  for (const rec of records) {
    const match = /^exec-(\d+)$/u.exec(rec.id);
    if (match !== null) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max;
}

export function createAgentSession(options: AgentSessionOptions): AgentSession {
  const { registry, store, runtime, builder } = options;
  let mode = options.mode ?? 'auto_with_rollback';
  let maxToolSteps = clampToolSteps(options.maxToolSteps ?? DEFAULT_MAX_TOOL_STEPS);
  const actor = options.actor ?? 'agent:local';
  const now = options.now ?? ((): Date => new Date());

  const messages: AgentMessage[] = options.initialMessages ? [...options.initialMessages] : [];
  const history: ExecutionRecord[] = options.initialHistory ? [...options.initialHistory] : [];

  let activeController: AbortController | null = null;
  let suspended: RunState | null = null;
  let recordSeq = maxRecordSeq(history);
  let actionSeq = 0;

  /* ------------------------------------------------------------ 小工具 --- */

  function viewOf(s: RunState, callId: string): ToolCallView | undefined {
    return s.record.toolCalls.find((v) => v.callId === callId);
  }

  function needsApproval(s: RunState, call: ToolCall): boolean {
    if (s.mode !== 'plan_then_execute' || s.draft) return false;
    return registry.get(call.name)?.requiresConfirmation === true;
  }

  /** 人类可读的预览文案。尽量说「改几个东西」，而不是把 JSON 糊到用户脸上。 */
  function describeCall(call: ToolCall): string {
    const args = call.arguments;
    const brief = (text: string) => text.length > 28 ? text.slice(0, 28) + '…' : text;
    const label = (id: unknown) => {
      if (typeof id !== 'string') return '';
      const el = store.getElement(id);
      return brief(el && !isConnector(el) && el.text ? el.text : id);
    };
    const examples = (names: string[]) => names.length ? ' · ' + names.slice(0, 3).join('、') + (names.length > 3 ? '…' : '') : '';
    if (call.name === 'tidy_canvas') return '整理整张画布的布局和样式，保留现有内容。';
    if (args !== null && typeof args === 'object') {
      if ('elements' in args && Array.isArray(args.elements)) {
        const names = args.elements.flatMap(el => typeof el?.text === 'string' && el.text ? [brief(el.text)] : []);
        return `新建 ${args.elements.length} 个元素` + examples(names);
      }
      if ('updates' in args && Array.isArray(args.updates)) {
        const names = args.updates.map(u => label(u?.id) +
          (typeof u?.patch?.text === 'string' ? ' → ' + brief(u.patch.text) : ''));
        return `修改 ${args.updates.length} 个元素` + examples(names);
      }
      if ('connections' in args && Array.isArray(args.connections)) {
        const names = args.connections.map(c => label(c?.from?.id) + ' → ' + label(c?.to?.id));
        return `添加 ${args.connections.length} 条连线` + examples(names);
      }
      if ('ids' in args && Array.isArray(args.ids)) {
        const verb = call.name === 'delete_elements' ? '删除' : call.name === 'arrange_elements' ? '排列' : '影响';
        return `${verb} ${args.ids.length} 个元素` + examples(args.ids.map(label));
      }
      if (call.name === 'arrange_elements') return '重新排列画布上的元素。';
    }
    const def = registry.get(call.name);
    return def === undefined ? `调用 ${call.name}` : `调用「${def.title}」`;
  }

  /** 估算本次高风险工具实际会影响多少处（删节点时连同会被级联删除的连线一起算）。 */
  function estimateCallOps(call: ToolCall): number {
    const args = call.arguments;
    if (args !== null && typeof args === 'object') {
      if ('ids' in args && Array.isArray(args.ids)) {
        const ids = args.ids.filter((id): id is string => typeof id === 'string' && id !== '');
        if (call.name === 'delete_elements' && ids.length > 0) {
          const doomed = new Set(ids);
          for (const el of store.listElements()) {
            if (!isConnector(el)) continue;
            const a = el.from.kind === 'element' ? el.from.elementId : undefined;
            const b = el.to.kind === 'element' ? el.to.elementId : undefined;
            if ((a !== undefined && doomed.has(a)) || (b !== undefined && doomed.has(b))) {
              doomed.add(el.id);
            }
          }
          return Math.max(1, doomed.size);
        }
        return Math.max(1, ids.length);
      }
      if ('elements' in args && Array.isArray(args.elements)) return Math.max(1, args.elements.length);
      if ('updates' in args && Array.isArray(args.updates)) return Math.max(1, args.updates.length);
      if ('connections' in args && Array.isArray(args.connections)) return Math.max(1, args.connections.length);
    }
    return 1;
  }

  function makePendingAction(call: ToolCall): PendingAction {
    actionSeq += 1;
    const def = registry.get(call.name);
    return {
      id: `pending-${actionSeq}`,
      call,
      tool: {
        name: call.name,
        title: def?.title ?? call.name,
        description: def?.description ?? '',
        risk: def?.risk ?? 'medium',
      },
      preview: describeCall(call),
      estimatedOps: estimateCallOps(call),
      createdAt: now().toISOString(),
    };
  }

  /** 同一个 status 连着来两次就别发了，界面会闪。 */
  async function* emitStatus(s: RunState, status: NonNullable<RunState['lastStatus']>): AsyncGenerator<AgentEvent> {
    if (s.lastStatus === status) return;
    s.lastStatus = status;
    yield { type: 'status', status };
  }

  /* -------------------------------------------------------------- 收尾 --- */

  async function* finish(s: RunState, reason: DoneReason): AsyncGenerator<AgentEvent> {
    if (reason === 'awaiting_approval') {
      // 没结束 —— 整轮挂着等用户点头，记录保持 running。
      yield { type: 'done', reason };
      return;
    }

    if (reason === 'max_steps') {
      // 「画到一半没了」和「画到一半它告诉你为什么停」是两种体验。
      // 同时发出 text_delta（给流式气泡界面）与 message（给事件消费与测试），
      // 且必须排在 done 前面，否则界面收到 done 就把流关掉了。
      const note =
        `这一轮的工具调用到了步数上限（${s.maxToolSteps} 步），我先停一下。` +
        '已经做完的都在画布上了。还有没做完的，你说一声「继续」我就接着做；' +
        '也可以在「执行方式」那一栏把步数上限调大，下一轮会宽松一些。';
      yield { type: 'text_delta', text: note };
      yield {
        type: 'message',
        message: {
          role: 'assistant',
          content: note,
        },
      };
    }

    s.record.status =
      reason === 'aborted' ? 'aborted' : s.rejected > 0 && s.executed === 0 ? 'rejected' : 'done';
    s.record.finishedAt = now().toISOString();
    s.awaiting = null;
    if (suspended === s) suspended = null;
    if (activeController === s.controller) activeController = null;
    yield { type: 'done', reason };
  }

  /* ---------------------------------------------------------- 执行工具 --- */

  async function* invokeCall(s: RunState, call: ToolCall): AsyncGenerator<AgentEvent> {
    if (s.controller.signal.aborted) return;

    yield* emitStatus(s, 'calling_tool');

    const toolTitle = registry.get(call.name)?.title ?? call.name;
    const canvas = s.draft?.canvas ?? store;
    // 在调用 store 写方法时就把 toolCallId 与 toolName 一次性注入，
    // 确保 onPatch 广播给远端协同与持久化之前，patch 就已携带完整且不可变的工具署名。
    const scopedStore: CanvasStoreApi = {
      ...canvas,
      createElements: (specs, source, callId, toolName) =>
        canvas.createElements(specs, source, callId ?? call.id, toolName ?? toolTitle),
      updateElements: (specs, source, callId, toolName) =>
        canvas.updateElements(specs, source, callId ?? call.id, toolName ?? toolTitle),
      deleteElements: (ids, source, callId, toolName) =>
        canvas.deleteElements(ids, source, callId ?? call.id, toolName ?? toolTitle),
    };

    const ctx: ToolContext = { canvas: scopedStore, actor: s.actor, signal: s.controller.signal, now };
    const result = await registry.invoke(call, ctx);
    s.steps += 1;

    const view = viewOf(s, call.id);
    if (result.ok) {
      s.executed += 1;
      if (result.patch !== null) {
        // 兜底：若自定义工具绕过 scopedStore 自行构造 patch，仍保证不缺署名字段。
        if (result.patch.toolCallId === undefined) result.patch.toolCallId = call.id;
        if (result.patch.toolName === undefined) result.patch.toolName = toolTitle;
        s.record.patches.push(result.patch);
      }
      if (view !== undefined) {
        view.status = 'succeeded';
        view.result = result;
        if (result.patch !== null) view.patch = result.patch;
      }
    } else if (view !== undefined) {
      view.status = 'failed';
      view.result = result;
    }

    s.messages.push({ role: 'tool', callId: call.id, name: call.name, result });
    yield { type: 'tool_result', callId: call.id, name: call.name, result, patch: result.patch };

    // 「计划」是工具产出的，但界面要的是 `plan` 事件 —— 翻译放在 session 这一层，
    // 对话组件就永远只认事件、不认工具名（换 Runtime 也不用改界面）。
    if (call.name === SET_PLAN_TOOL_NAME && result.ok) {
      const steps = planStepsOf(result);
      if (steps.length > 0) yield { type: 'plan', steps };
    }
  }

  /**
   * 把「已经点名、但没跑」的工具调用补成 tool 消息。
   *
   * 不补的话，下一次请求里这几条调用就像石沉大海 —— 接口会以
   * 「tool_calls 没有对应的 tool 消息」直接 400，整轮对话从这儿断掉，
   * 而且断的是**下一轮**，跟用户当前做的事看起来毫无关系。
   * 用户点停止、步数到顶、上一轮挂在审批点被新消息顶掉，都会走到这里。
   */
  function cancelPending(s: RunState, reason: string): void {
    while (s.pendingIndex < s.pendingCalls.length) {
      const call = s.pendingCalls[s.pendingIndex]!;
      const result: ToolResult = {
        ok: false,
        error: { code: 'ABORTED', message: reason },
        patch: null,
        message: reason,
      };
      const view = viewOf(s, call.id);
      if (view !== undefined) {
        view.status = 'failed';
        view.result = result;
      }
      s.messages.push({ role: 'tool', callId: call.id, name: call.name, result });
      s.pendingIndex += 1;
    }
  }

  /* -------------------------------------------------------- 跑一轮模型 --- */

  async function* runRuntimeOnce(s: RunState): AsyncGenerator<AgentEvent, RuntimeOutcome> {
    const context: CanvasContext = builder.build({ store: s.draft?.canvas ?? store, query: s.text });
    const calls: ToolCall[] = [];
    let done: DoneReason = 'complete';

    // 「这次要做什么」决定给它看哪一两份做法。挑错还不如不给，
    // 所以 skill 的选择只认用户这句话里的词 + 画布现状，不猜意图。
    const skills = selectSkills(s.text, {
      elementCount: context.summary.elementCount,
      connectorCount: context.summary.countsByType.connector,
      selectedCount: context.summary.selectedCount,
      findingCount: context.analysis?.findings.length ?? 0,
    });

    const input: AgentRunInput = {
      messages: s.messages,
      context,
      skills,
      tools: registry.toModelSpec(),
      mode: s.mode,
      // 剩下的步数是 0 就报 0：报 1 的话模型以为还能再调一次，
      // 于是又发一轮请求、又被上限拦掉 —— 白花一次 token。
      maxToolSteps: Math.max(0, s.maxToolSteps - s.steps),
      actor: s.actor,
      signal: s.controller.signal,
    };

    for await (const ev of runtime.run(input)) {
      if (s.controller.signal.aborted) {
        return { calls: [], done: 'aborted', aborted: true };
      }

      switch (ev.type) {
        case 'done':
          done = ev.reason;
          break;
        case 'tool_call': {
          calls.push(ev.call);
          // Runtime 手里没有注册表，只知道工具名；中文短名（「创建元素」）只有注册表有。
          // 在这里补上，界面和时间线才不用自己映射一遍。
          const known = registry.get(ev.call.name);
          const view = known === undefined ? ev.view : { ...ev.view, title: known.title };
          s.record.toolCalls.push(view);
          yield { ...ev, view };
          break;
        }
        case 'message':
          s.messages.push(ev.message);
          yield ev;
          break;
        case 'plan':
          s.record.plan = ev.steps;
          yield ev;
          break;
        case 'status':
          yield* emitStatus(s, ev.status);
          break;
        default:
          yield ev;
      }
    }

    return { calls, done, aborted: false };
  }

  /* ------------------------------------------------------------ 主循环 --- */

  async function* drive(s: RunState, resume: ApprovalDecision | null): AsyncGenerator<AgentEvent> {
    try {
      for (;;) {
        /* 一、先把上一个审批决策消费掉 */
        if (resume !== null) {
          yield { type: 'approval_resolved', actionId: resume.actionId, decision: resume };

          const call = s.pendingCalls[s.pendingIndex];
          if (call !== undefined) {
            if (resume.kind === 'reject') {
              s.rejected += 1;
              const message =
                resume.reason === undefined
                  ? '用户拒绝了这次调用，没有执行。'
                  : `用户拒绝了这次调用：${resume.reason}`;
              const result: ToolResult = {
                ok: false,
                error: { code: 'ABORTED', message },
                patch: null,
                message,
              };
              const view = viewOf(s, call.id);
              if (view !== undefined) {
                view.status = 'rejected';
                view.result = result;
              }
              s.messages.push({ role: 'tool', callId: call.id, name: call.name, result });
              yield { type: 'tool_result', callId: call.id, name: call.name, result, patch: null };
            } else {
              const effective: ToolCall =
                resume.kind === 'modify' ? { id: call.id, name: call.name, arguments: resume.arguments } : call;
              if (resume.kind === 'modify') {
                const view = viewOf(s, call.id);
                if (view !== undefined) view.arguments = resume.arguments;
              }
              yield* invokeCall(s, effective);
            }
            s.pendingIndex += 1;
          }

          s.awaiting = null;
          resume = null;
        }

        /* 二、把这一批剩下的调用做完 */
        while (s.pendingIndex < s.pendingCalls.length) {
          if (s.controller.signal.aborted) break;
          if (s.steps >= s.maxToolSteps) {
            s.stopReason = 'max_steps';
            break;
          }

          const call = s.pendingCalls[s.pendingIndex]!;

          if (needsApproval(s, call)) {
            const action = makePendingAction(call);
            const view = viewOf(s, call.id);
            if (view) view.status = 'pending_approval';
            s.awaiting = action;
            suspended = s;
            yield { type: 'pending_approval', action };
            yield* finish(s, 'awaiting_approval');
            return;
          }

          yield* invokeCall(s, call);
          s.pendingIndex += 1;
        }

        /* 三、该停了吗 */
        if (s.controller.signal.aborted) {
          cancelPending(s, '这一轮被停止了，这条工具调用没有执行。');
          yield* finish(s, 'aborted');
          return;
        }
        if (s.stopReason !== null) {
          cancelPending(s, '到了步数上限，这条工具调用没有执行。');
          yield* finish(s, s.stopReason);
          return;
        }

        /* 四、再跑一轮，让 Agent 看着结果继续说 */
        s.pendingCalls = [];
        s.pendingIndex = 0;
        if (s.steps >= s.maxToolSteps) {
          s.stopReason = 'max_steps';
          yield* finish(s, 'max_steps');
          return;
        }
        const outcome = yield* runRuntimeOnce(s);
        if (outcome.aborted) {
          cancelPending(s, '这一轮被停止了，这条工具调用没有执行。');
          yield* finish(s, 'aborted');
          return;
        }
        s.pendingCalls = outcome.calls;

        /* 五、这轮没要求调工具 —— Agent 说完了 */
        if (s.pendingCalls.length === 0) {
          yield* finish(s, outcome.done);
          return;
        }
      }
    } catch (err) {
      // Agent 崩了不能把画布一起带走：记一笔、告诉界面、正常收尾。
      s.record.status = 'failed';
      s.record.finishedAt = now().toISOString();
      s.record.error = {
        code: 'TOOL_ERROR',
        message: err instanceof Error ? err.message : String(err),
        recoverable: true,
        cause: err,
      };
      s.awaiting = null;
      if (suspended === s) suspended = null;
      if (activeController === s.controller) activeController = null;
      yield { type: 'error', error: s.record.error };
      yield { type: 'done', reason: 'aborted' };
    }
  }

  /** 等整轮工具结束再交给用户。未确认时不发布草稿回执，避免把中间态当成执行结果。 */
  async function* preview(s: RunState, draft: TurnReview): AsyncGenerator<AgentEvent> {
    for await (const event of drive(s, null)) {
      if (event.type === 'status' || event.type === 'error') yield event;
      else if (event.type !== 'done') draft.events.push(event);
      else if (event.reason !== 'complete' || s.controller.signal.aborted) {
        s.record.patches = [];
        s.record.toolCalls = [];
        if (event.reason === 'max_steps') {
          yield { type: 'text_delta', text: '已达到步数上限，草稿未应用。请简化要求或调高步数后重试。' };
        }
        yield event;
      } else {
        const action = reviewAction(draft, s.record, `pending-${actionSeq + 1}`, now().toISOString());
        if (!action) {
          if (s.record.patches.length) {
            s.record.toolCalls = [];
            s.record.patches = [];
            const content = '本轮没有产生需要应用的改动。';
            messages.push({ role: 'assistant', content });
            yield { type: 'text_delta', text: content };
            yield event;
            return;
          }
          messages.push(...draft.messages.slice(draft.start));
          yield* draft.events;
          yield event;
          return;
        }
        actionSeq++;
        s.awaiting = action;
        suspended = s;
        activeController = s.controller;
        s.record.status = 'running';
        delete s.record.finishedAt;
        s.record.patches = [];
        for (const call of s.record.toolCalls) {
          if (call.patch) {
            call.status = 'pending_approval';
            delete call.patch;
            delete call.result;
          }
        }
        yield { type: 'pending_approval', action };
        yield { type: 'done', reason: 'awaiting_approval' };
      }
    }
  }

  async function* resolveReview(s: RunState, decision: ApprovalDecision): AsyncGenerator<AgentEvent> {
    const draft = s.draft!;
    const action = s.awaiting!;
    const review = action.review!;
    yield { type: 'approval_resolved', actionId: action.id, decision };
    let notice = '已拒绝本轮方案，画布未改动。';
    let patch = review.patch;
    let apply = decision.kind !== 'reject';
    if (decision.kind === 'modify') {
      // 单次写入仍允许修改参数。用干净副本重新校验，避免沿用旧预览里的结果。
      const edited = beginReview(store, messages);
      const result = review.steps === 1 && !s.controller.signal.aborted
        ? await registry.invoke({ ...action.call, arguments: decision.arguments },
            { canvas: edited.canvas, actor: s.actor, signal: s.controller.signal, now })
        : null;
      apply = !!result?.ok && !!result.patch?.ops.length;
      if (result?.ok && result.patch) patch = { ...patch, ops: result.patch.ops, summary: result.patch.summary };
      notice = result?.message ?? '请修改原始指令并重新生成方案。';
    }
    const committed = apply && !s.controller.signal.aborted
      ? commitReview(store, draft, patch, now().toISOString()) : null;
    if (committed) {
      s.record.patches = [committed];
      for (const step of s.record.toolCalls) {
        if (step.status === 'pending_approval') step.status = 'succeeded';
      }
      const call = viewOf(s, action.call.id)!;
      call.status = 'succeeded';
      call.title = action.tool.title;
      call.patch = committed;
      if (decision.kind === 'modify') call.arguments = decision.arguments;
      const result: ToolResult = { ok: true, data: null, patch: committed, message: committed.summary };
      call.result = result;
      yield { type: 'tool_call', call: { ...action.call, arguments: call.arguments }, view: call };
      yield { type: 'tool_result', callId: call.callId, name: call.name, result, patch: committed };
      if (decision.kind === 'approve') {
        messages.push(...draft.messages.slice(draft.start));
        for (const event of draft.events) {
          if (event.type === 'tool_result' && event.name === 'render_surface') yield event;
        }
        const last = draft.messages.at(-1);
        if (runtime.kind !== 'mock' && last?.role === 'assistant' && !last.toolCalls?.length && last.content.trim()) {
          yield { type: 'text_delta', text: last.content + '\n\n' };
        }
      }
      notice = '已应用整轮方案。' + committed.summary + '。可一次撤销。';
    } else {
      if (apply) notice = '画布已变化，旧方案未应用。请基于当前画布重新生成。';
      s.record.toolCalls = [];
      s.rejected = 1;
      s.executed = 0;
    }
    if (!s.controller.signal.aborted) {
      messages.push({ role: 'assistant', content: notice });
      yield { type: 'text_delta', text: notice };
    }
    yield* finish(s, s.controller.signal.aborted ? 'aborted' : 'complete');
  }

  /* ------------------------------------------------------------ 对外 --- */

  async function* send(text: string): AsyncGenerator<AgentEvent> {
    // 防止并发重入：若上一轮仍在运行，先中止它再开启新一轮，
    // 避免两个 drive() 协程同时写 messages 破坏 tool_calls 配对。
    if (activeController !== null) {
      activeController.abort();
    }
    const controller = new AbortController();
    activeController = controller;
    // 新的一轮开始 = 之前那条挂在审批点上的指令作废了。
    // 但它已经发出去的 tool_calls 还留在消息里，得先补上「没执行」的回执，
    // 否则这一轮的请求会因为配对不上而被网关打回来。
    if (suspended !== null) {
      // 旧的那一轮还挂在审批点上。补完回执之后要把它的执行记录收掉 ——
      // 不收的话界面上永远是「进行中」，历史里也永远差一个结束时间。
      cancelPending(suspended, '这一轮被新消息顶掉了，这条工具调用没有执行。');
      if (suspended.draft) suspended.record.toolCalls = [];
      suspended.record.status = 'aborted';
      suspended.record.finishedAt = now().toISOString();
      suspended = null;
    }

    messages.push({ role: 'user', content: text });

    recordSeq += 1;
    const record: ExecutionRecord = {
      id: `exec-${recordSeq}`,
      instruction: text,
      toolCalls: [],
      patches: [],
      status: 'running',
      startedAt: now().toISOString(),
    };
    history.push(record);

    const draft = mode === 'plan_then_execute' && options.reviewWholeTurn ? beginReview(store, messages) : undefined;
    const s: RunState = {
      draft,
      messages: draft?.messages ?? messages,
      text,
      record,
      controller,
      mode,
      maxToolSteps,
      actor,
      steps: 0,
      rejected: 0,
      executed: 0,
      pendingCalls: [],
      pendingIndex: 0,
      stopReason: null,
      lastStatus: null,
      awaiting: null,
    };

    if (draft) yield* preview(s, draft);
    else yield* drive(s, null);
  }

  return {
    send,

    resolveApproval(decision: ApprovalDecision): AsyncIterable<AgentEvent> {
      const s = suspended;
      if (s === null || s.awaiting === null || s.awaiting.id !== decision.actionId) {
        return emptyEvents();
      }
      suspended = null;
      return s.draft ? resolveReview(s, decision) : drive(s, decision);
    },

    abort(): void {
      activeController?.abort();
    },

    getMessages(): readonly AgentMessage[] {
      return [...messages];
    },

    getHistory(): readonly ExecutionRecord[] {
      return [...history];
    },

    getPendingAction(): PendingAction | null {
      return suspended?.awaiting ?? null;
    },
    getMode(): ExecutionMode {
      return mode;
    },
    getMaxToolSteps(): number {
      return maxToolSteps;
    },
    setMaxToolSteps(steps: number): void {
      maxToolSteps = clampToolSteps(steps);
    },
    setMode(next: ExecutionMode): void {
      mode = next;
    },
  };
}
