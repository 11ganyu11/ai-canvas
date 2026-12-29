import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { analyzeCanvas } from '../agent/analysis';
import { createContextBuilder } from '../agent/context/builder';
import { hiddenStepCount, summarizeRun, traceHeadline, traceSteps } from './trace';
import { suggestFollowUps, toolNamesOf } from './follow-ups';
import { factsFrom, mockSuggestions, nextSuggestionSeed, pickSuggestions } from './suggestions';
import { missingNoBranches } from '../agent/decision-branches';
import { GUIDE_ID, GUIDE_PROMPT } from './demo-doc';
import { requestSuggestions, type SuggestionSource } from './ai-suggestions';
import { describePatch, type AgentEvent, type ContextBuilder, type ApprovalDecision, type ExecutionMode, type PendingAction, type PlanStep, type ToolCallView, type ToolResult } from '../agent/protocol';
import { createAgentSession, type AgentSession } from '../agent/session';
import { createDefaultToolRegistry } from '../agent/tools/index';
import { isConnector, type CanvasStoreApi } from '../types/canvas';
import type { DocBackend } from '../canvas/persistence';
import {
  CHAT_STORAGE_VERSION,
  nextBlockId,
  saveChatState,
  type ChatBlock,
  type PersistedChatState,
} from './chat-storage';
import { acceptsResponse } from './interaction';
import { ModelSettings } from './ModelSettings';
import { RefreshIcon, SendIcon } from './icons';
import { describeExecutionMode } from './execution-mode';
import {
  createRetrieverFor,
  type EmbeddingSettings,
} from './retrieval-config';
import { parseInline } from './rich-text';
import { planSurface } from '../agent/surface/plan-surface';
import { parseSurface } from '../agent/surface/validate';
import type { SurfaceAction } from '../agent/surface/catalog';
import { RENDER_SURFACE_TOOL_NAME } from '../agent/tools/render-surface';
import { SurfaceView } from './SurfaceView';
import { isSubmitEnter } from './enter-key';
import { WaitTimer } from './WaitTimer';
import { ChangeList, ReviewPreview } from './ReviewPreview';
import type { CanvasBackground } from './canvas-prefs';
import { runCanvasAction } from './surface-action';
import {
  createSwitchableRuntime,
  describeModel,
  type ModelConfig,
  type SwitchableRuntime,
} from './model-config';

type Block = ChatBlock;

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

const RUN_STATUS_LABEL: Record<string, string> = {
  idle: '准备中',
  thinking: '思考中',
  calling_tool: '调用工具中',
  streaming: '回复中',
};

const RISK_LABEL: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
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

function patchCall(blocks: Block[], turn: number, callId: string, result: ToolResult): Block[] {
  let touched = false;
  const next = blocks.map((block) => {
    if (block.kind !== 'tools' || block.turn !== turn) return block;
    const calls = block.calls.map((call) => {
      if (call.callId !== callId) return call;
      touched = true;
      const status: ToolCallView['status'] = result.ok ? 'succeeded' : result.error.code === 'ABORTED' ? 'rejected' : 'failed';
      return { ...call, status, result, patch: result.patch ?? undefined };
    });
    return touched ? { kind: 'tools' as const, id: block.id, turn: block.turn, calls } : block;
  });
  return touched ? next : blocks;
}

export interface ChatPanelProps {
  background?: CanvasBackground;
  store: CanvasStoreApi;
  /** 持久化后端：把当前项目的对话气泡与 Agent 执行记录落盘，刷新后可恢复。 */
  backend?: DocBackend;
  /** 当前项目 id：与 `key={projectId}` 配合，让每个项目的对话上下文严格隔离。 */
  projectId?: string;
  /** 启动或切项目时从本地存储读出的历史对话与执行记录。 */
  initialChat?: PersistedChatState | null;
  /** 画布可视区尺寸（CSS 像素）。传给上下文构建器，模型才知道「屏幕外面」从哪开始。 */
  canvasSize?: { width: number; height: number };
  /** 收起侧栏。不给就不显示那个关闭按钮。 */
  onClose?: () => void;
  /**
   * 外面要塞一句话进来（画布体检提示的「让它修」）。
   * 只看 `token`：同一个 token 不重复覆盖，免得用户已经改了字又被冲掉。
   */
  draft?: { text: string; token: number } | null;
  /** 全局模型与执行设置（由 App 统一管理，与顶栏设置弹窗实时同步）。 */
  modelConfig: ModelConfig;
  execMode: ExecutionMode;
  stepLimit: number;
  embedding: EmbeddingSettings;
  onOpenSettings: () => void;
}

export function ChatPanel({
  background,
  store,
  backend,
  projectId,
  initialChat,
  canvasSize,
  onClose,
  draft,
  modelConfig,
  execMode,
  stepLimit,
  embedding,
  onOpenSettings,
}: ChatPanelProps) {
  const uidRef = useRef(nextBlockId(initialChat?.blocks ?? []));
  const nextUid = (): number => {
    uidRef.current += 1;
    return uidRef.current;
  };
  const config = modelConfig;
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

  // 语义检索：检索器自己会去读「当前」配置，所以一开一关立刻生效，
  // 不需要重建会话（注册表只在挂载时造一次）。
  const embeddingRef = useRef(embedding);
  const retrieverRef = useRef(
    createRetrieverFor(() => ({ model: configRef.current, embedding: embeddingRef.current })),
  );

  const [session] = useState<AgentSession>(() =>
    createAgentSession({
      registry: createDefaultToolRegistry({ retriever: retrieverRef.current }),
      store,
      runtime,
      builder,
      mode: execMode,
      reviewWholeTurn: true,
      maxToolSteps: stepLimit,
      initialMessages: initialChat?.messages,
      initialHistory: initialChat?.history,
    }),
  );

  // 切项目卸载时立刻停掉仍在跑的流，并把已产生的对话与执行记录刷入当前项目存储，
  // 避免在输出中或等待确认时切项目把当轮对话直接丢掉。
  const latestBlocksRef = useRef<Block[]>(initialChat?.blocks ?? []);
  useEffect(() => {
    return () => {
      session.abort();
      if (!chatHydratedRef.current || backend === undefined || projectId === undefined) return;
      void saveChatState(backend, projectId, {
        version: CHAT_STORAGE_VERSION,
        blocks: latestBlocksRef.current,
        messages: [...session.getMessages()],
        history: [...session.getHistory()],
        turn: turnRef.current,
      });
    };
  }, [backend, projectId, session]);

  // 第几轮对话。用 ref 不用 state：事件回调里要读到「刚加过 1」的值，
  // state 在同一批事件里还是旧的。
  const turnRef = useRef(initialChat?.turn ?? 0);
  const [explainOpen, setExplainOpen] = useState<readonly number[]>([]);
  // 执行过程默认收起：跑完就没用了，摊在对话里会把真正要看的那段回答顶远。
  // 跑的时候自动展开（那会儿过程就是有用信息），跑完自动收回。
  const [openRuns, setOpenRuns] = useState<readonly number[]>([]);

  // 全局设置变化时实时同步到运行中的 runtime / session / retriever，不重建会话、聊天记录不丢。
  useEffect(() => {
    if (configRef.current === config) return;
    configRef.current = config;
    runtime.refresh();
  }, [config, runtime]);

  useEffect(() => {
    session.setMode(execMode);
  }, [execMode, session]);

  useEffect(() => {
    session.setMaxToolSteps(stepLimit);
  }, [stepLimit, session]);

  useEffect(() => {
    embeddingRef.current = embedding;
  }, [embedding]);

  const [blocks, setBlocks] = useState<Block[]>(() => initialChat?.blocks ?? []);
  latestBlocksRef.current = blocks;
  const chatHydratedRef = useRef(false);
  const [plan, setPlan] = useState<PlanStep[]>([]);
  const [pending, setPending] = useState<PendingAction | null>(null);
  // 「改一下」：用户改的是参数的 JSON 文本，提交时才解析 —— 边打字边解析会把
  // 半句话判成错误，红字一路跟着他敲。
  const [approvalDraft, setApprovalDraft] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [status, setStatus] = useState<string>('idle');
  const [busy, setBusy] = useState(false);
  // 这一轮是什么时候开始等的：状态栏显示「已等待 12s」，长等待不至于像卡死。
  const [runStart, setRunStart] = useState(0);
  const [input, setInput] = useState('');
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  /**
   * 外面递进来的一句话：填进输入框并聚焦 —— **不自动发送**。
   * 自动发出去等于用户点了一下「让它修」就把改画布的权限交出去了，
   * 而这一步本来是给他改词的机会。
   */
  useEffect(() => {
    if (draft === undefined || draft === null) return;
    setInput(draft.text);
    inputRef.current?.focus();
  }, [draft]);
  const [doneReason, setDoneReason] = useState<string | null>(null);

  // 对话区智能跟底：用户本来在底部时才跟着流式输出滚到底；
  // 如果用户正在往上翻看历史记录，不再强行拽回底部打断阅读。
  const chatLogRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  /**
   * 「试试这几句」的种子。用打开时间当起点 —— **每次刷新页面都换一批**，
   * 而 React 重渲染不会换（种子存在 state 里，不是每次 render 现算）。
   */
  const [suggestSeed, setSuggestSeed] = useState(() => Math.floor(Date.now() / 1000) % 100000);
  /** 当前显示的那几句。先用本地池子填上，AI 的回来了再替换。 */
  const [suggestions, setSuggestions] = useState<readonly string[]>([]);
  const [suggestSource, setSuggestSource] = useState<SuggestionSource>('local');
  const [suggestLoading, setSuggestLoading] = useState(false);
  const suggestAbort = useRef<AbortController | null>(null);
  /** 上一次实际显示过的几句 —— 让模型换角度，别把同一件事换个说法。 */
  const lastSuggestionsRef = useRef<readonly string[]>([]);
  useEffect(() => {
    const node = chatLogRef.current;
    if (node === null || !stickToBottomRef.current) return;
    node.scrollTop = node.scrollHeight;
  }, [blocks, doneReason, busy, plan, pending, approvalDraft !== null]);

  // 对话与 Agent 执行记录落盘：每轮结束或内容更新且空闲时写入当前项目 key，
  // 刷新页面或切回该项目时原样恢复。
  useEffect(() => {
    if (!chatHydratedRef.current) {
      chatHydratedRef.current = true;
      return;
    }
    if (backend === undefined || projectId === undefined || busy) return;
    void saveChatState(backend, projectId, {
      version: CHAT_STORAGE_VERSION,
      blocks,
      messages: [...session.getMessages()],
      history: [...session.getHistory()],
      turn: turnRef.current,
    });
  }, [backend, projectId, blocks, busy, session]);

  async function pump(stream: AsyncIterable<AgentEvent>): Promise<void> {
    const turn = turnRef.current;
    setRunStart(Date.now());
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
            setBlocks((prev) => appendAgentText(prev, nextUid(), turn, event.text));
            break;
          case 'tool_call':
            setBlocks((prev) => upsertCall(prev, nextUid(), turn, event.view));
            break;
          case 'tool_result':
            setBlocks((prev) => patchCall(prev, turn, event.callId, event.result));
            // 卡片是「结果自带界面」的唯一一个工具：别的工具改画布，
            // 它画一张能点的卡 —— 所以渲染在消息流里，而不只是工具卡片里的一行字。
            if (event.name === RENDER_SURFACE_TOOL_NAME && event.result.ok) {
              // 工具的 data 是 `{ surface }`（还要留给卡片外的调用方读），这里拆一层再校验。
              const payload =
                (event.result.data as { surface?: unknown } | null)?.surface ?? event.result.data;
              const parsed = parseSurface(payload);
              if (parsed.ok) {
                setBlocks((prev) => [...prev, { kind: 'surface', id: nextUid(), turn, surface: parsed.surface }]);
              }
            }
            break;
          case 'pending_approval':
            stickToBottomRef.current = true;
            setPending(event.action);
            break;
          case 'approval_resolved':
            setPending(null);
            break;
          case 'error':
            setBlocks((prev) => [...prev, { kind: 'error', id: nextUid(), turn, text: event.error.message }]);
            break;
          case 'done':
            setDoneReason(event.reason);
            // 计划是「打算这么走」，走完了要显得走完了：正常收尾就把每一步勾上；
            // 半路停下（步数用完/主动停止）不假装完成，留给用户自己看。
            if (event.reason === 'complete') {
              setPlan((prev) => prev.map((step) => ({ ...step, status: 'done' as const })));
            }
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

  /** 把一句话直接发出去（输入框里那句走 `send`，建议按钮走这里）。 */
  function sendText(raw: string): void {
    const text = raw.trim();
    if (text === '' || busy || pending !== null) return;
    stickToBottomRef.current = true;
    setInput('');
    setPlan([]);
    setDoneReason(null);
    turnRef.current += 1;
    const turn = turnRef.current;
    setBlocks((prev) => [...prev, { kind: 'user', id: nextUid(), turn, text }]);
    void pump(session.send(text));
  }

  function send(): void {
    sendText(input);
  }

  /**
   * 卡片上的按钮点下去。
   *
   * `ask` 和后续建议条走同一个入口 —— 都是「替用户把那句话打出来」，
   * 不该有两套发送路径（两套就会有一套忘了清计划、忘了停自动滚动）。
   * `canvas` 不经过模型：撤销和选中都是本地一步，绕一趟模型只会更慢。
   */
  function handleSurfaceAction(action: SurfaceAction): void {
    if (action.kind === 'ask') {
      if (action.text === undefined) return;
      if (busy) {
        setBlocks((prev) => [
          ...prev,
          { kind: 'note', id: nextUid(), turn: turnRef.current, text: '这一轮还没跑完，跑完再点。' },
        ]);
        return;
      }
      sendText(action.text);
      return;
    }
    const outcome = runCanvasAction(store, action);
    if (outcome.message === '') return;
    setBlocks((prev) => [...prev, { kind: 'note', id: nextUid(), turn: turnRef.current, text: outcome.message }]);
  }

  function respond(decision: ApprovalDecision): void {
    if (pending === null) return;
    // 旧卡片残留时点它会再起一条 pump，两条循环各自 setBusy(false)，
    // 前一条还在跑，界面已经显示「可以输入了」。
    if (!acceptsResponse(busy)) return;
    setPending(null);
    setApprovalDraft(null);
    setApprovalError(null);
    setDoneReason(null);
    void pump(session.resolveApproval(decision));
  }

  /**
   * 把用户改过的参数合法化，再交给会话。
   *
   * 解析失败只在界面上提示，**不抛** —— 用户正在改的东西是可恢复的，
   * 把它变成一条崩掉的异常只会让人以为整段对话废了。
   */
  function submitApprovalDraft(): void {
    if (pending === null || approvalDraft === null) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(approvalDraft) as unknown;
    } catch {
      setApprovalError('这不是合法的 JSON —— 少了引号、多了一个逗号都会这样。改完再试一次。');
      return;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setApprovalError('参数得是一个对象（用大括号包起来），不能是数字、字符串或者数组。');
      return;
    }
    setApprovalError(null);
    respond({ kind: 'modify', actionId: pending.id, arguments: parsed });
  }

  function toggleRun(id: number): void {
    setOpenRuns((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleExplain(id: number): void {
    setExplainOpen((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  // 气泡上的问号要拿它配对本轮造成的改动（见下面的 `explainFor`）。
  // 读的是 getLog() 而不是 getHistory()：前者只增不减，撤销也会留一条，
  // 后者是撤销栈，点一次撤销那条记录就没了。
  const log = store.getLog();
  // 计划也是卡片：它只随 `plan` 状态变，所以在这里派生，不进 messages。
  const planCard = plan.length > 0 ? planSurface(plan) : null;

  /** 把画布现状翻成「建议需要的事实」。弹窗、按钮、AI 请求都用这一份。 */
  function suggestionFactsNow(seed: number) {
    const list = store.listElements();
    return factsFrom({
      seed,
      elements: list,
      connectorCount: list.filter(isConnector).length,
      findingKinds: [...new Set(analyzeCanvas(list).findings.map((finding) => finding.kind))],
      historyCount: log.length,
      selectionCount: store.getSelection().length,
    });
  }

  /**
   * 换一批。
   *
   * `initial`：首次进页面 —— **先立刻上本地挑的那组**，AI 的两秒后回来替换。
   * 空着等两秒比给一组略旧的建议糟得多。
   *
   * `manual`：用户点了「换一批」—— **不先换本地**。他刚看完四句、正等着新的，
   * 这时候先把本地池子塞进去（再被 AI 顶掉）等于「闪两次」：第一次是旧内容没了，
   * 第二次是另一个版本，中间还看不清哪句是哪句。改成原地等着，只换一次。
   */
  function refreshSuggestions(mode: 'initial' | 'manual' = 'manual'): void {
    suggestAbort.current?.abort();
    setSuggestLoading(false);
    if (mode === 'initial' && store.getDoc().id === GUIDE_ID) {
      const examples = [GUIDE_PROMPT, '说说画布上有什么', '帮我画一个流程图', '画布体检'];
      setSuggestions(examples);
      lastSuggestionsRef.current = examples;
      setSuggestSource('local');
      return;
    }
    const nextSeed = config.useMock ? suggestSeed + 1 : nextSuggestionSeed(suggestSeed);
    setSuggestSeed(nextSeed);
    const nextFacts = suggestionFactsNow(nextSeed);
    if (config.useMock) {
      const items = mockSuggestions(nextFacts, store.getDoc().id === GUIDE_ID);
      setSuggestions(items);
      lastSuggestionsRef.current = items;
      setSuggestSource('local');
      return;
    }

    if (mode === 'initial') {
      setSuggestions(pickSuggestions(nextFacts));
      setSuggestSource('local');
    }

    const controller = new AbortController();
    suggestAbort.current = controller;
    setSuggestLoading(true);
    const avoid = lastSuggestionsRef.current;
    void requestSuggestions({
      config: configRef.current,
      facts: {
        ...nextFacts,
        title: store.getDoc().title,
        recent: log.slice(-3).map((patch) => patch.summary),
        ...(avoid.length === 0 ? {} : { avoid }),
      },
      signal: controller.signal,
    }).then((result) => {
      // 已经换过一批了，这次的结果作废
      if (controller.signal.aborted) return;
      // 没拿到 AI 的就用本地池子顶上 —— 页面永远得有四句可点
      const items = result.source === 'ai' && result.items.length > 0 ? result.items : pickSuggestions(nextFacts);
      setSuggestions(items);
      setSuggestSource(result.source === 'ai' ? 'ai' : 'local');
      lastSuggestionsRef.current = items;
      setSuggestLoading(false);
    });
  }

  // 打开就更新一次：本地先上，AI 的随后到
  useEffect(() => {
    refreshSuggestions('initial');
    return () => suggestAbort.current?.abort();
    // 切换模式时清掉上一个助手的建议。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.useMock]);

  /**
   * 这一轮干完之后给几个「接下来可以做什么」。
   *
   * 只在**这一轮已经结束**时给：还在跑的时候给建议，用户点了会把新消息
   * 插进正在进行的对话里；而且那时他自己也知道下一步是什么。
   */
  /** 这一轮最后一条 agent 文字 —— 建议挂在它下面，而不是每条文字下面都来一排。 */
  function lastTextOfTurn(block: { kind: string; id: number; turn: number }): boolean {
    if (busy || pending !== null || block.turn !== turnRef.current) return false;
    const sameTurn = blocks.filter((item) => item.kind === 'agent' && item.turn === block.turn);
    const last = sameTurn[sameTurn.length - 1];
    return last !== undefined && last.id === block.id;
  }

  const currentDoc = store.getDoc();
  const followUps = useMemo(() => {
    if (busy || pending) return [];
    const turn = turnRef.current;
    const calls = blocks.flatMap((block) => (block.kind === 'tools' && block.turn === turn ? block.calls : []));
    if (calls.length === 0) return [];
    const callIds = new Set(calls.map((call) => call.callId));
    const touched = log.filter((patch) => patch.toolCallId !== undefined && callIds.has(patch.toolCallId));
    const added = touched.reduce(
      (sum, patch) => sum + patch.ops.filter((op) => op.kind === 'add').length,
      0,
    );
    const elements = currentDoc.elements;
    const edges = elements.filter(isConnector);
    const diamonds = elements.flatMap(el => el.type === 'shape' && el.shape === 'diamond' ? [el.id] : []);
    const missingBranch = diamonds.length > 0 && missingNoBranches(diamonds, edges.flatMap(el =>
      el.from.kind === 'element' ? [{ from: el.from.elementId, label: el.label }] : [],
    )).length > 0;
    return suggestFollowUps({
      useMock: config.useMock,
      guide: currentDoc.id === GUIDE_ID,
      hasHistory: log.length > 0,
      missingBranch: missingBranch && (!config.useMock || !builder.build({ store }).summary.truncated),
      toolNames: toolNamesOf(calls),
      changeCount: touched.length,
      addedCount: added,
      elementCount: elements.length,
      shapeCount: elements.filter(e => e.type === 'shape').length,
      connectorCount: edges.length,
      findingCount: config.useMock ? 0 : analyzeCanvas(elements).findings.length,
    });
  }, [busy, pending, blocks, config.useMock, currentDoc.id, currentDoc.elements, store, builder]);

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
      <div className="chat-head">
        <h2>对话</h2>
        {onClose !== undefined && (
          <button
            type="button"
            className="chat-close"
            title="收起对话栏，画布能占满整个窗口"
            aria-label="收起对话栏"
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>

      {/* 顶部保留一行精简状态条，让当前模型与执行策略随时可见；点击「设置」统一打开居中设置弹窗。 */}
      <ModelSettings
        config={config}
        execMode={execMode}
        stepLimit={stepLimit}
        onOpenSettings={onOpenSettings}
      />

      <div
        className="chat-log"
        ref={chatLogRef}
        onScroll={(event) => {
          const node = event.currentTarget;
          stickToBottomRef.current = node.scrollHeight - node.scrollTop - node.clientHeight <= 48;
        }}
      >
        {blocks.length === 0 && (
          // 每条提示单独一行并且能点。原来三个例子挤成一段用 / 分隔，
          // 在 320px 宽的侧栏里会断在词中间（「记得改密 / 码」）。
          <div className="suggest">
            <div className="suggest-label">
              <strong>试试这几句</strong>
              <span className="suggest-source">{suggestSource === 'ai' ? 'AI 推荐' : '根据当前画布'}</span>
              <button
                type="button"
                className="suggest-refresh"
                onClick={() => refreshSuggestions('manual')}
                disabled={suggestLoading}
                title="换一批建议"
              >
                <RefreshIcon />
                {suggestLoading ? '在想…' : '换一批'}
              </button>
            </div>
            {suggestions.map((text) => (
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
            const steps = traceSteps(block.calls);
            const hidden = hiddenStepCount(block.calls.length, steps.length);
            const summary = summarizeRun(block.calls);
            // 跑的时候自动摊开 —— 这时候「它走到哪儿了」就是用户最想看的；
            // 跑完自动收起，只留一行「已完成 · N 步 · 改动 M 处」。
            const waiting = block.calls.some(call => call.status === 'pending_approval');
            const live = summary.running > 0 && !waiting;
            const expanded = live || openRuns.includes(block.id);
            return (
              <div className={`tool-group${expanded ? ' is-open' : ''}`} key={block.id}>
                <button
                  type="button"
                  className={`run-toggle${summary.failed > 0 ? ' is-failed' : ''}`}
                  aria-expanded={expanded}
                  onClick={() => toggleRun(block.id)}
                >
                  <span className={`run-dot is-${waiting ? 'waiting' : live ? 'live' : summary.failed > 0 ? 'failed' : 'done'}`} />
                  <span className="run-text">{summary.text}</span>
                  <span className="run-chevron">{expanded ? '▾' : '›'}</span>
                </button>
                {expanded && (
                <>
                {/* 过程用黑底一条条滚，结果用白卡一张张摆：用户要的是
                    「它现在走到哪儿了」，白卡一张张长大反而看不清节奏。 */}
                <div className="trace-card">
                  <div className="trace-head">
                    <span className="trace-prompt">&gt;_</span>
                    {traceHeadline(block.calls.length, steps.length)}
                  </div>
                  <ul className="trace-list">
                    {steps.map((step) => (
                      <li className={`trace-step is-${step.state}`} key={step.id}>
                        <span className="trace-dot" />
                        <span className="trace-tag">[{step.tag}]</span>
                        <span className="trace-text">{step.text}</span>
                      </li>
                    ))}
                  </ul>
                  {hidden > 0 && <div className="trace-more">…前面还有 {hidden} 步</div>}
                </div>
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
                    {call.patch?.ops.length ? <details className="past-changes">
                      <summary>查看改动明细</summary>
                      <ChangeList ops={call.patch.ops} />
                    </details> : null}
                  </div>
                ))}
                </>
                )}
              </div>
            );
          }
          if (block.kind === 'surface') {
            return <SurfaceView key={block.id} surface={block.surface} onAction={handleSurfaceAction} />;
          }
          if (block.kind === 'note') {
            // 按钮干完事的一句回执：不是模型说的，所以不用气泡的样式。
            return (
              <div className="surface-note" key={block.id}>
                {block.text}
              </div>
            );
          }
          if (block.kind === 'agent') {
            const open = explainOpen.includes(block.id);
            // 没调过工具的回复没什么可解释的 —— 一个点了什么也不多说的问号
            // 比没有更糟，用户会以为漏了什么。
            const explained = blocks.some((b) => b.kind === 'tools' && b.turn === block.turn);
            return (
              <div className="bubble-wrap" key={block.id}>
                <div className="bubble is-agent">
                  {renderInline(block.text)}
                  {explained && (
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
                  )}
                </div>
                {open && <div className="explain-box">{explainFor(block.turn)}</div>}
                {(() => {
                  if (!lastTextOfTurn(block)) return null;
                  if (followUps.length === 0) return null;
                  return (
                    <div className="follow-ups" role="group" aria-label="接下来可以做什么">
                      {followUps.map((suggestion) => (
                        <button
                          key={suggestion}
                          type="button"
                          className="follow-up"
                          title="点一下直接发出去"
                          onClick={() => sendText(suggestion)}
                        >
                          {suggestion}
                        </button>
                      ))}
                    </div>
                  );
                })()}
              </div>
            );
          }
          return (
            <div className={`bubble is-${block.kind}`} key={block.id}>
              {block.text}
            </div>
          );
        })}

        {planCard !== null && <SurfaceView surface={planCard} className="surface-plan" />}

        {pending !== null && (
          <div className="approval-card" role="region" aria-label="等待确认" aria-live="polite">
            <strong>{pending.review ? '本轮方案待确认' : '待确认 · ' + pending.tool.title}</strong>
            {pending.review ? <ReviewPreview key={pending.id} action={pending} background={background}
              onApprove={() => respond({ kind: 'approve', actionId: pending.id })} /> : <>
              <div>{pending.preview}</div>
              <div className="muted">
              {pending.tool.name === 'delete_elements' && `含关联连线，预计删除 ${pending.estimatedOps} 个元素。 `}
              {RISK_LABEL[pending.tool.risk]}风险 · 批准后执行，可撤销
              </div>
            </>}
            {approvalDraft !== null && (
              <div className="approval-edit">
                <div className="muted">
                  改完点「按这个执行」。参数会原样交给工具，校验不过会当场说清哪里不对。
                </div>
                <textarea
                  className="approval-json"
                  aria-label="改一下参数"
                  rows={Math.min(10, Math.max(4, approvalDraft.split('\n').length + 1))}
                  spellCheck={false}
                  value={approvalDraft}
                  onChange={(event) => {
                    setApprovalDraft(event.target.value);
                    setApprovalError(null);
                  }}
                />
                {approvalError !== null && <div className="approval-error">{approvalError}</div>}
                <div className="approval-actions">
                  <button type="button" onClick={submitApprovalDraft}>
                    按这个执行
                  </button>
                  <button type="button" className="ghost" onClick={() => setApprovalDraft(null)}>
                    取消
                  </button>
                </div>
              </div>
            )}
            {approvalDraft === null && (
              <div className="approval-actions">
                <button type="button" onClick={() => respond({ kind: 'approve', actionId: pending.id })}>
                  批准
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    if (pending.review && pending.review.steps > 1) {
                      setInput(pending.review.instruction);
                      respond({ kind: 'reject', actionId: pending.id });
                      inputRef.current?.focus();
                      return;
                    }
                    setApprovalError(null);
                    setApprovalDraft(JSON.stringify(pending.call.arguments, null, 2));
                  }}
                  title={pending.review && pending.review.steps > 1 ? '放弃预览并编辑原指令' : '修改参数后执行'}
                >
                  {pending.review && pending.review.steps > 1 ? '修改指令' : '改一下'}
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => respond({ kind: 'reject', actionId: pending.id, reason: '用户点了拒绝' })}
                >
                  拒绝
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="chat-status">
        {busy
          ? `运行中 · ${RUN_STATUS_LABEL[status] ?? status}`
          : doneReason !== null
            ? DONE_LABEL[doneReason] ?? doneReason
            : '待命'}
        {busy && <WaitTimer since={runStart} />}
        {busy && (
          <button type="button" className="ghost" onClick={() => session.abort()}>
            停止
          </button>
        )}
      </div>

      <div className="chat-input">
        <textarea
          ref={inputRef}
          value={input}
          placeholder={pending ? '请先批准、修改或拒绝上方操作' : '说一句你想让 Agent 做什么…'}
          aria-label="对 Agent 说"
          rows={2}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (!isSubmitEnter({
              key: event.key,
              shiftKey: event.shiftKey,
              isComposing: event.nativeEvent.isComposing,
              keyCode: event.keyCode,
            })) return;
            event.preventDefault();
            send();
          }}
        />
        <button type="button" onClick={send} disabled={busy || pending !== null || input.trim() === ''}>
          <SendIcon />
          发送
        </button>
      </div>

    </section>
  );
}
