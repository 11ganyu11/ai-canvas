import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createContextBuilder } from '../agent/context/builder';
import { describePatch, type AgentEvent, type ContextBuilder, type ApprovalDecision, type ExecutionMode, type PendingAction, type PlanStep, type ToolCallView, type ToolResult } from '../agent/protocol';
import { createAgentSession, type AgentSession } from '../agent/session';
import { createDefaultToolRegistry } from '../agent/tools/index';
import type { CanvasStoreApi } from '../types/canvas';
import { ModelSettings } from './ModelSettings';
import { SendIcon } from './icons';
import { describeExecutionMode, loadExecutionMode, saveExecutionMode } from './execution-mode';
import { loadStepLimit, saveStepLimit } from './step-limit';
import { parseInline } from './rich-text';
import { MAX_LOG_GROUPS, clockOf, describeGroupBody, detailOf, groupLog, sourceLabel } from './log-groups';
import {
  createSwitchableRuntime,
  describeModel,
  loadModelConfig,
  saveModelConfig,
  type ModelConfig,
  type SwitchableRuntime,
} from './model-config';

/**
 * 一个自增 id。
 *
 * 放在模块作用域而不是 useRef，是因为它只用来给 React 列表当 key。
 * 就算被 StrictMode 多调了几次（纯函数里不该有副作用，这里明知故犯），
 * 结果也只是 id 中间跳号，不影响任何行为。
 */
let uid = 0;

const SUGGESTIONS = [
  '画一个登录流程图',
  '把画布上的元素排整齐',
  '加一条便签：记得改密码',
  '这张画布上有什么',
];

/**
 * `turn` 是第几轮对话（每次点发送 +1）。
 *
 * 加它是为了让气泡上的问号说得清「这一轮」用了什么：一轮里可能有
 * 好几段文字和好几个工具卡片，靠相邻关系猜是不可靠的 —— 中间可能
 * 插了错误提示或者审批卡片。
 */
type Block =
  | { kind: 'user'; id: number; turn: number; text: string }
  | { kind: 'agent'; id: number; turn: number; text: string }
  | { kind: 'error'; id: number; turn: number; text: string }
  | { kind: 'tools'; id: number; turn: number; calls: ToolCallView[] };

const STATUS_LABEL: Record<ToolCallView['status'], string> = {
  pending_approval: '待确认',
  running: '执行中',
  succeeded: '成功',
  failed: '失败',
  rejected: '已拒绝',
};

const DONE_LABEL: Record<string, string> = {
  complete: '完成',
  aborted: '已中止',
  max_steps: '达到步数上限 —— 说「继续」可以接着做',
  awaiting_approval: '等你确认',
};

/** 把 `**粗体**` / `` `代码` `` 渲染成真元素，别让星号原样出现在气泡里。 */
function renderInline(text: string): ReactNode[] {
  return parseInline(text).map((span, index) => {
    if (span.kind === 'bold') return <strong key={index}>{span.text}</strong>;
    if (span.kind === 'code') return <code key={index}>{span.text}</code>;
    return <span key={index}>{span.text}</span>;
  });
}

function appendAgentText(blocks: Block[], id: number, turn: number, text: string): Block[] {
  const last = blocks[blocks.length - 1];
  if (last !== undefined && last.kind === 'agent' && last.turn === turn) {
    const copy = blocks.slice();
    copy[copy.length - 1] = { ...last, text: last.text + text };
    return copy;
  }
  return [...blocks, { kind: 'agent', id, turn, text }];
}

function upsertCall(blocks: Block[], id: number, turn: number, view: ToolCallView): Block[] {
  const last = blocks[blocks.length - 1];
  if (last !== undefined && last.kind === 'tools' && last.turn === turn) {
    const copy = blocks.slice();
    copy[copy.length - 1] = { kind: 'tools', id: last.id, turn, calls: [...last.calls, view] };
    return copy;
  }
  return [...blocks, { kind: 'tools', id, turn, calls: [view] }];
}

function patchCall(blocks: Block[], callId: string, result: ToolResult): Block[] {
  let touched = false;
  const next = blocks.map((block) => {
    if (block.kind !== 'tools') return block;
    const calls = block.calls.map((call) => {
      if (call.callId !== callId) return call;
      touched = true;
      return { ...call, status: result.ok ? ('succeeded' as const) : ('failed' as const), result };
    });
    return touched ? { kind: 'tools' as const, id: block.id, turn: block.turn, calls } : block;
  });
  return touched ? next : blocks;
}

export interface ChatPanelProps {
  store: CanvasStoreApi;
  /** 画布可视区尺寸（CSS 像素）。传给上下文构建器，模型才知道「屏幕外面」从哪开始。 */
  canvasSize?: { width: number; height: number };
}

export function ChatPanel({ store, canvasSize }: ChatPanelProps) {
  const [config, setConfig] = useState<ModelConfig>(() => loadModelConfig());
  // Runtime 要能读到「最新」的配置，但它只能在挂载时造一次 ——
  // 所以用一个 ref 兜住配置，切换模型时手动 refresh，会话本身不重建（聊天记录不丢）。
  //
  // ⚠️ 这里**必须**写成「ref 为空才造」，不能把赋值塞进 useState 的初始化函数里：
  // StrictMode 会把初始化函数跑两遍，而 React 只留下其中一次的 session；
  // 赋值跑两遍的话 runtimeRef 会指向「没被采用的那个 runtime」，
  // 于是切换模型后 refresh 的是另一个对象，会话还在用旧的 Mock
  // —— 界面上写着「deepseek-v4-flash」，回答却是 Mock 的固定剧本。
  const configRef = useRef(config);
  // 构建器也只能造一次（会话持有它）。屏幕尺寸是运行时变的，
  // 所以造好之后用 setCanvasSize 喂进去，而不是重建。
  const builderRef = useRef<ContextBuilder | null>(null);
  if (builderRef.current === null) builderRef.current = createContextBuilder();
  // 屏幕尺寸随窗口变，每次变都告诉构建器一声（下一轮 send 就用新值）。
  const width = canvasSize?.width;
  const height = canvasSize?.height;
  useEffect(() => {
    if (width === undefined || height === undefined) return;
    builderRef.current?.setCanvasSize({ width, height });
  }, [width, height]);

  const runtimeRef = useRef<SwitchableRuntime | null>(null);
  if (runtimeRef.current === null) {
    runtimeRef.current = createSwitchableRuntime(() => configRef.current);
  }
  const runtime = runtimeRef.current;
  // 上面那个 `if (… === null)` 保证了它非空，但 TS 看不出来。
  const builder = builderRef.current;

  const [session] = useState<AgentSession>(() =>
    createAgentSession({
      registry: createDefaultToolRegistry(),
      store,
      runtime,
      builder,
      // 默认「自动执行 + 可回滚」：说一句就动，不满意一键撤销。
      // 高风险工具（delete_elements）自己带 requiresConfirmation，
      // 但要用户把开关切到「先确认」才会真的停下来问 —— 见下面的模式开关。
      mode: loadExecutionMode(),
      // 不传的话会落到 session 的默认值。这里显式传，是因为用户可能
      // 上次就把上限调大过 —— 刷新一次又变回默认，他会以为设置没保存。
      maxToolSteps: loadStepLimit(),
    }),
  );

  const [execMode, setExecMode] = useState<ExecutionMode>(() => loadExecutionMode());
  // 第几轮对话。用 ref 不用 state：事件回调里要读到「刚加过 1」的值，
  // state 在同一批事件里还是旧的。
  const turnRef = useRef(0);
  const [explainOpen, setExplainOpen] = useState<readonly number[]>([]);
  const [expandedGroups, setExpandedGroups] = useState<readonly string[]>([]);
  const [stepLimit, setStepLimit] = useState<number>(() => loadStepLimit());

  // 不重建会话：AgentSession 的 mode 和步数上限都是运行时可切的
  // （`setMode` / `setMaxToolSteps`），重建会丢掉聊天记录 ——
  // 用户只是想换个审批方式或者多跑几步，不期望对话消失。
  function applyExecMode(next: ExecutionMode): void {
    saveExecutionMode(next);
    session.setMode(next);
    setExecMode(next);
  }

  function applyStepLimit(next: number): void {
    saveStepLimit(next);
    session.setMaxToolSteps(next);
    setStepLimit(next);
  }

  function applyConfig(next: ModelConfig): void {
    configRef.current = next;
    saveModelConfig(next);
    runtime.refresh();
    setConfig(next);
  }

  const [blocks, setBlocks] = useState<Block[]>([]);
  const [plan, setPlan] = useState<PlanStep[]>([]);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [status, setStatus] = useState<string>('idle');
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState('');
  const [doneReason, setDoneReason] = useState<string | null>(null);

  async function pump(stream: AsyncIterable<AgentEvent>): Promise<void> {
    const turn = turnRef.current;
    setBusy(true);
    try {
      for await (const event of stream) {
        switch (event.type) {
          case 'status':
            setStatus(event.status);
            break;
          case 'plan':
            setPlan(event.steps);
            break;
          case 'text_delta':
            setBlocks((prev) => appendAgentText(prev, (uid += 1), turn, event.text));
            break;
          case 'tool_call':
            setBlocks((prev) => upsertCall(prev, (uid += 1), turn, event.view));
            break;
          case 'tool_result':
            setBlocks((prev) => patchCall(prev, event.callId, event.result));
            break;
          case 'pending_approval':
            setPending(event.action);
            break;
          case 'approval_resolved':
            setPending(null);
            break;
          case 'error':
            setBlocks((prev) => [...prev, { kind: 'error', id: (uid += 1), turn, text: event.error.message }]);
            break;
          case 'done':
            setDoneReason(event.reason);
            break;
          case 'message':
            break;
        }
      }
    } finally {
      setBusy(false);
      setPending(session.getPendingAction());
    }
  }

  function send(): void {
    const text = input.trim();
    if (text === '' || busy) return;
    setInput('');
    setPlan([]);
    setDoneReason(null);
    turnRef.current += 1;
    const turn = turnRef.current;
    setBlocks((prev) => [...prev, { kind: 'user', id: (uid += 1), turn, text }]);
    void pump(session.send(text));
  }

  function respond(decision: ApprovalDecision): void {
    if (pending === null) return;
    setPending(null);
    setDoneReason(null);
    void pump(session.resolveApproval(decision));
  }

  function toggleExplain(id: number): void {
    setExplainOpen((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function toggleGroup(id: string): void {
    setExpandedGroups((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  // 每次 store 变化都会让这个组件重渲染，所以直接读就是最新的。
  // 读的是 getLog() 而不是 getHistory()：前者只增不减，撤销也会留一条。
  // 读撤销栈的话，点一次撤销，日志里那次改动会跟着消失。
  const log = store.getLog();

  // patch 身上只有 toolCallId，工具的中文名在会话这边（Runtime 手里没有注册表）。
  // 建一张桥表，日志里才说得出「这条是『创建元素』干的」而不只是「改了 5 个元素」。
  const toolTitles = new Map<string, string>();
  for (const block of blocks) {
    if (block.kind !== 'tools') continue;
    for (const call of block.calls) toolTitles.set(call.callId, call.title);
  }

  const logGroups = groupLog(log);
  const recentGroups = logGroups.slice(-MAX_LOG_GROUPS).reverse();

  /**
   * 气泡上那个问号点开之后的内容：这一轮到底发生了什么。
   *
   * 「Agent 回了句话」和「Agent 动了我的画布」是两件事，用户看到气泡时
   * 分不清刚才那些变化是哪来的。这里把工具调用和它造成的改动对起来 ——
   * 靠 toolCallId 精确配对，不是靠「大概在这附近」。
   */
  function explainFor(turn: number): ReactNode {
    const calls = blocks.flatMap((block) => (block.kind === 'tools' && block.turn === turn ? block.calls : []));
    const callIds = new Set(calls.map((call) => call.callId));
    const touched = log.filter((patch) => patch.toolCallId !== undefined && callIds.has(patch.toolCallId));
    const elements = new Set<string>();
    for (const patch of touched) {
      for (const op of patch.ops) elements.add(op.kind === 'update' ? op.after.id : op.element.id);
    }

    return (
      <>
        <dl className="explain-facts">
          <dt>模型</dt>
          <dd>{describeModel(config)}</dd>
          <dt>执行方式</dt>
          <dd>{describeExecutionMode(execMode)}</dd>
          <dt>工具调用</dt>
          <dd>{calls.length === 0 ? '这一轮没动工具，只是回答' : `${calls.length} 次`}</dd>
          <dt>画布改动</dt>
          <dd>
            {touched.length === 0
              ? '没有改动画布'
              : `${touched.length} 条记录，共影响 ${elements.size} 个元素`}
          </dd>
        </dl>

        {calls.length > 0 && (
          <ul className="explain-tools">
            {calls.map((call) => (
              <li key={call.callId}>
                <strong>{call.title}</strong>
                <span className="muted"> · {STATUS_LABEL[call.status]}</span>
                {call.result !== undefined && <div className="muted small">{call.result.message}</div>}
              </li>
            ))}
          </ul>
        )}

        <p className="muted small">
          Agent 只能通过上面这些工具改画布，每个工具都会返回一条可撤销的改动记录；
          改坏了点「撤销」就能退回去。
        </p>
      </>
    );
  }

  return (
    <section className="panel-section chat">
      <h2>对话</h2>

      {/* 模型、执行方式、单轮上限放在一起 —— 都是「这台机器怎么跑 Agent」的设定，
          摊在对话栏里占三行会把消息挤得没地方。收起那一行仍然写着当前值。 */}
      <ModelSettings
        config={config}
        onSave={applyConfig}
        execMode={execMode}
        onExecMode={applyExecMode}
        stepLimit={stepLimit}
        onStepLimit={applyStepLimit}
      />

      <div className="chat-log">
        {blocks.length === 0 && (
          // 每条提示单独一行并且能点。原来三个例子挤成一段用 / 分隔，
          // 在 320px 宽的侧栏里会断在词中间（「记得改密 / 码」）。
          <div className="suggest">
            <p className="muted">试试这几句：</p>
            {SUGGESTIONS.map((text) => (
              <button
                key={text}
                type="button"
                className="suggest-chip"
                onClick={() => setInput(text)}
              >
                {text}
              </button>
            ))}
          </div>
        )}

        {blocks.map((block) => {
          if (block.kind === 'tools') {
            return (
              <div className="tool-group" key={block.id}>
                {block.calls.map((call) => (
                  <div className={`tool-card is-${call.status}`} key={call.callId}>
                    <div className="tool-card-head">
                      <span className={`tool-status is-${call.status}`}>{STATUS_LABEL[call.status]}</span>
                      <strong>{call.title}</strong>
                    </div>
                    {call.preview !== undefined && call.preview !== '' && (
                      <div className="muted">{call.preview}</div>
                    )}
                    {call.result !== undefined && (
                      <div className={call.result.ok ? 'tool-msg' : 'tool-msg is-error'}>
                        {call.result.message}
                      </div>
                    )}
                    {call.patch != null && <div className="muted">{describePatch(call.patch)}</div>}
                  </div>
                ))}
              </div>
            );
          }
          if (block.kind === 'agent') {
            const open = explainOpen.includes(block.id);
            return (
              <div className="bubble-wrap" key={block.id}>
                <div className="bubble is-agent">
                  {renderInline(block.text)}
                  <button
                    type="button"
                    className="explain-toggle"
                    aria-expanded={open}
                    title="这一轮 Agent 具体做了什么"
                    aria-label="这一轮 Agent 具体做了什么"
                    onClick={() => toggleExplain(block.id)}
                  >
                    ?
                  </button>
                </div>
                {open && <div className="explain-box">{explainFor(block.turn)}</div>}
              </div>
            );
          }
          return (
            <div className={`bubble is-${block.kind}`} key={block.id}>
              {block.text}
            </div>
          );
        })}

        {plan.length > 0 && (
          <ol className="plan">
            {plan.map((step) => (
              <li className={`plan-step is-${step.status}`} key={step.id}>
                {step.text}
              </li>
            ))}
          </ol>
        )}

        {pending !== null && (
          <div className="approval-card">
            <strong>需要你确认：{pending.tool.title}</strong>
            <div className="muted">{pending.preview}</div>
            <div className="muted">这条操作会影响 {pending.estimatedOps} 处，风险等级 {pending.tool.risk}。</div>
            <div className="approval-actions">
              <button type="button" onClick={() => respond({ kind: 'approve', actionId: pending.id })}>
                批准
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => respond({ kind: 'reject', actionId: pending.id, reason: '用户点了拒绝' })}
              >
                拒绝
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="chat-status">
        {busy ? `运行中 · ${status}` : doneReason !== null ? DONE_LABEL[doneReason] ?? doneReason : '待命'}
        {busy && (
          <button type="button" className="ghost" onClick={() => session.abort()}>
            停止
          </button>
        )}
      </div>

      <div className="chat-input">
        <textarea
          value={input}
          placeholder="说一句你想让 Agent 做什么…"
          rows={2}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
        />
        <button type="button" onClick={send} disabled={busy || input.trim() === ''}>
          <SendIcon />
          发送
        </button>
      </div>

      <h2 className="log-title">
        操作日志
        {logGroups.length > 0 && <span className="muted small">最近 {recentGroups.length} / {logGroups.length} 段</span>}
      </h2>
      {recentGroups.length === 0 ? (
        <p className="muted">还没有改动</p>
      ) : (
        <ul className="log-list">
          {recentGroups.map((group) => {
            const open = expandedGroups.includes(group.id);
            return (
              <li className={`log-group is-${group.source}`} key={group.id}>
                {/* 连着的一类改动折成一段。用户拖一下要挪三个框是三条 patch，
                    一条条铺出来十几行之后就没人看得下去了。 */}
                <button
                  type="button"
                  className="log-group-head"
                  aria-expanded={open}
                  onClick={() => toggleGroup(group.id)}
                >
                  <span className="log-caret" aria-hidden="true">
                    {open ? '▾' : '▸'}
                  </span>
                  <span className={`log-source is-${group.source}`}>{sourceLabel(group.source)}</span>
                  <span className="log-summary">{describeGroupBody(group)}</span>
                </button>

                {open && (
                  <ul className="log-entries">
                    {[...group.entries].reverse().map((patch) => {
                      // 先信 patch 自带的名字（它是持久化的，刷新后还在）；
                      // 老数据没有这个字段时才回退到本次会话的工具卡片。
                      const tool =
                        patch.toolName ??
                        (patch.toolCallId === undefined ? undefined : toolTitles.get(patch.toolCallId));
                      const { detail } = detailOf(patch);
                      return (
                        <li key={patch.id}>
                          <div className="log-line">
                            {tool !== undefined && <strong className="log-tool">{tool}</strong>}
                            <span>{patch.summary}</span>
                          </div>
                          {detail !== '' && <div className="muted small">{detail}</div>}
                          <div className="muted small">{clockOf(patch.createdAt)}</div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
