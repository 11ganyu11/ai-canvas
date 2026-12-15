import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { ExecutionMode } from '../agent/protocol';
import {
  CANVAS_BG_OPTIONS,
  SHORTCUT_ENTRIES,
  type CanvasBackground,
} from './canvas-prefs';
import { describeExecutionMode } from './execution-mode';
import { MAX_ACTOR_NAME } from './identity';
import {
  MODEL_OPTIONS,
  probeChatModel,
  type ChatProbe,
  type ModelConfig,
} from './model-config';
import {
  describeEmbedding,
  probeEmbedding,
  type EmbeddingSettings,
} from './retrieval-config';
import { STEP_LIMIT_CHOICES } from './step-limit';

export type SettingsTab = 'ai' | 'general';

export interface SettingsDialogHandle {
  open(tab?: SettingsTab): void;
  close(): void;
}

export interface SettingsModalProps {
  /** 命令式控制开关，避免把 open 状态放在顶层 App 导致打开/关闭弹窗时整张画布重渲染。 */
  dialogRef?: Ref<SettingsDialogHandle>;
  /** 开关状态变化时通知外部同步 ref（如屏蔽全局快捷键），不触发父组件重渲染。 */
  onOpenChange?: (open: boolean) => void;
  /* ---- AI 与模型 ---- */
  modelConfig: ModelConfig;
  onSaveModelConfig: (next: ModelConfig) => void;
  execMode: ExecutionMode;
  onExecMode: (next: ExecutionMode) => void;
  stepLimit: number;
  onStepLimit: (next: number) => void;
  embedding: EmbeddingSettings;
  onEmbedding: (next: EmbeddingSettings) => void;
  /* ---- 画布与通用 ---- */
  currentProjectName: string;
  /** 当前项目专属背景（undefined 表示跟随全局默认）。 */
  projectBg?: CanvasBackground;
  /** 设置当前项目专属背景；传 null 表示恢复跟随全局默认。 */
  onProjectBg: (next: CanvasBackground | null) => void;
  /** 全局默认背景（供新建项目与「跟随默认」项目使用）。 */
  canvasBg: CanvasBackground;
  onCanvasBg: (next: CanvasBackground) => void;
  minimapOpen: boolean;
  onToggleMinimap: () => void;
  actorName: string;
  onActorName: (next: string) => void;
  remoteRoom: string | null;
  remoteStatus: 'idle' | 'online' | 'offline';
  onResetLayout: () => void;
}

function modelConfigEqual(a: ModelConfig, b: ModelConfig): boolean {
  return (
    a.useMock === b.useMock &&
    a.model.trim() === b.model.trim() &&
    a.apiKey.trim() === b.apiKey.trim() &&
    a.baseUrl.trim() === b.baseUrl.trim() &&
    a.temperature === b.temperature
  );
}

/**
 * 居中轻量双 Tab 设置弹窗（「AI 与模型」+「画布与通用」）。
 *
 * 设计原则：
 * - 模型连接参数（模式 / 模型 / API Key / Base URL）统一走「保存连接 / 还原」；
 * - Agent 执行策略、语义检索及画布偏好均清晰标明「即时生效」，互不干扰。
 */
export function SettingsModal({
  dialogRef,
  onOpenChange,
  modelConfig,
  onSaveModelConfig,
  execMode,
  onExecMode,
  stepLimit,
  onStepLimit,
  embedding,
  onEmbedding,
  currentProjectName,
  projectBg,
  onProjectBg,
  canvasBg,
  onCanvasBg,
  minimapOpen,
  onToggleMinimap,
  actorName,
  onActorName,
  remoteRoom,
  remoteStatus,
  onResetLayout,
}: SettingsModalProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<SettingsTab>('ai');
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  function setDialogOpen(next: boolean): void {
    setOpen(next);
    onOpenChangeRef.current?.(next);
  }

  useImperativeHandle(
    dialogRef,
    () => ({
      open(nextTab: SettingsTab = 'ai') {
        setTab(nextTab);
        setDialogOpen(true);
      },
      close() {
        setDialogOpen(false);
      },
    }),
    [],
  );

  const onClose = (): void => setDialogOpen(false);
  const onTabChange = (nextTab: SettingsTab): void => setTab(nextTab);

  const [draft, setDraft] = useState<ModelConfig>(modelConfig);
  const [showKey, setShowKey] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [chatProbe, setChatProbe] = useState<ChatProbe | null>(null);
  const [chatProbing, setChatProbing] = useState(false);
  const [detectedModels, setDetectedModels] = useState<string[] | null>(null);
  const [embedProbe, setEmbedProbe] = useState<string | null>(null);
  const [embedProbing, setEmbedProbing] = useState(false);
  const [actorDraft, setActorDraft] = useState(actorName);
  const [layoutNotice, setLayoutNotice] = useState(false);
  const [copiedRoom, setCopiedRoom] = useState(false);
  const probeSeqRef = useRef(0);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // 切换 Tab 或重新打开弹窗时将内容滚动条归顶，避免沿用上一页的滚动偏移。
  useEffect(() => {
    if (open && bodyRef.current !== null) bodyRef.current.scrollTop = 0;
  }, [open, tab]);

  // 每次打开弹窗时从当前真实生效状态同步草稿，清除旧探测提示。
  useEffect(() => {
    if (!open) return;
    probeSeqRef.current += 1;
    setDraft(modelConfig);
    setShowKey(false);
    setSavedNotice(false);
    setChatProbe(null);
    setChatProbing(false);
    setDetectedModels(null);
    setEmbedProbe(null);
    setEmbedProbing(false);
    setActorDraft(actorName);
    setLayoutNotice(false);
    setCopiedRoom(false);
  }, [open, modelConfig, actorName]);

  // Esc 关闭弹窗（捕获阶段拦截，避免穿透到画布快捷键）。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setDialogOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open]);

  if (!open) return null;

  const modelDirty = !modelConfigEqual(draft, modelConfig);
  const modelSuggestions =
    detectedModels === null
      ? MODEL_OPTIONS
      : detectedModels.map((id) => ({ value: id, label: id }));

  function saveConnection(): void {
    onSaveModelConfig({
      ...draft,
      model: draft.model.trim() || modelConfig.model,
      baseUrl: draft.baseUrl.trim() || modelConfig.baseUrl,
      apiKey: draft.apiKey.trim(),
    });
    setSavedNotice(true);
  }

  function revertConnection(): void {
    setDraft(modelConfig);
    setChatProbe(null);
    setDetectedModels(null);
    setSavedNotice(false);
  }

  function commitActor(): void {
    onActorName(actorDraft);
  }

  function handleResetLayout(): void {
    onResetLayout();
    setLayoutNotice(true);
  }

  function copyRoomLink(): void {
    if (typeof window === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(window.location.href).then(() => {
      setCopiedRoom(true);
      setTimeout(() => setCopiedRoom(false), 1600);
    });
  }

  return (
    <div
      className="settings-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="应用设置"
      >
        <div className="settings-head">
          <div className="settings-head-left">
            <h2 className="settings-title">设置</h2>
            <div className="settings-tabs" role="tablist" aria-label="设置分组">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'ai'}
                className={`settings-tab${tab === 'ai' ? ' is-active' : ''}`}
                onClick={() => onTabChange('ai')}
              >
                AI 与模型
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'general'}
                className={`settings-tab${tab === 'general' ? ' is-active' : ''}`}
                onClick={() => onTabChange('general')}
              >
                画布与通用
              </button>
            </div>
          </div>
          <button
            type="button"
            className="settings-close"
            aria-label="关闭设置"
            title="关闭（Esc）"
            onMouseDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              onClose();
            }}
            onClick={(event) => {
              if (event.detail === 0) onClose();
            }}
          >
            ×
          </button>
        </div>

        <div className="settings-body" ref={bodyRef}>
          {tab === 'ai' ? (
            <div className="settings-stack" role="tabpanel" aria-label="AI 与模型设置">
              {/* 1. 模型连接 */}
              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3 className="settings-card-title">模型连接</h3>
                    <p className="settings-card-desc">
                      配置驱动画布协作的大模型接口；密钥仅保存在当前浏览器，不会写入仓库。
                    </p>
                  </div>
                  {modelDirty ? (
                    <span className="settings-pill is-warn">有未保存修改</span>
                  ) : savedNotice ? (
                    <span className="settings-pill is-ok">✓ 已保存</span>
                  ) : null}
                </div>

                <div className="settings-segment" role="group" aria-label="运行模式">
                  <button
                    type="button"
                    className={`settings-seg-btn${draft.useMock ? ' is-active' : ''}`}
                    aria-pressed={draft.useMock}
                    onClick={() => {
                      setDraft({ ...draft, useMock: true });
                      setSavedNotice(false);
                    }}
                  >
                    本地 Mock（演示）
                  </button>
                  <button
                    type="button"
                    className={`settings-seg-btn${!draft.useMock ? ' is-active' : ''}`}
                    aria-pressed={!draft.useMock}
                    onClick={() => {
                      setDraft({ ...draft, useMock: false });
                      setSavedNotice(false);
                    }}
                  >
                    真实模型（OpenAI 兼容）
                  </button>
                </div>

                {draft.useMock ? (
                  <p className="settings-note">
                    本地 Mock 不联网，使用内置剧本演示「生成流程图」「自动整理」等完整交互。需要接入真实大模型时切到右侧填入 API Key 即可。
                  </p>
                ) : (
                  <div className="settings-fields">
                    <div className="settings-grid-2">
                      <label className="settings-field">
                        <span>模型名</span>
                        <input
                          aria-label="模型名"
                          list="settings-model-options"
                          value={draft.model}
                          onChange={(event) => {
                            setDraft({ ...draft, model: event.target.value });
                            setSavedNotice(false);
                          }}
                        />
                        <datalist id="settings-model-options">
                          {modelSuggestions.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </datalist>
                        {detectedModels !== null && (
                          <span className="settings-hint">已按接口检测更新 {detectedModels.length} 个可选模型</span>
                        )}
                      </label>

                      <label className="settings-field">
                        <span>API Key</span>
                        <div className="settings-input-row">
                          <input
                            aria-label="API Key"
                            type={showKey ? 'text' : 'password'}
                            value={draft.apiKey}
                            placeholder="sk-..."
                            onChange={(event) => {
                              setDraft({ ...draft, apiKey: event.target.value });
                              setDetectedModels(null);
                              setSavedNotice(false);
                            }}
                          />
                          <button
                            type="button"
                            className="settings-inline-btn"
                            onClick={() => setShowKey((prev) => !prev)}
                          >
                            {showKey ? '隐藏' : '显示'}
                          </button>
                        </div>
                      </label>
                    </div>

                    <label className="settings-field">
                      <span>Base URL</span>
                      <input
                        aria-label="Base URL"
                        value={draft.baseUrl}
                        placeholder="https://api.deepseek.com/v1 或 /llm"
                        onChange={(event) => {
                          setDraft({ ...draft, baseUrl: event.target.value });
                          setDetectedModels(null);
                          setSavedNotice(false);
                        }}
                      />
                      <span className="settings-hint">
                        支持填写完整网关地址（自动走本地代理绕开跨域）或相对路径 <code>/llm</code>。
                      </span>
                    </label>

                    <div className="settings-probe-row">
                      <button
                        type="button"
                        className="settings-btn"
                        disabled={chatProbing}
                        onClick={() => {
                          const seq = (probeSeqRef.current += 1);
                          setChatProbing(true);
                          setChatProbe(null);
                          void probeChatModel(draft).then((result) => {
                            if (probeSeqRef.current !== seq) return;
                            setChatProbing(false);
                            setChatProbe(result);
                            if (result.models.length > 0) setDetectedModels(result.models);
                          });
                        }}
                      >
                        {chatProbing ? '测试连接中…' : '测试连接'}
                      </button>
                      {chatProbe !== null && (
                        <span className={`settings-probe-msg${chatProbe.ok ? ' is-ok' : ' is-err'}`}>
                          {chatProbe.ok ? '✓ ' : '✗ '}
                          {chatProbe.message}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div className="settings-card-foot">
                  <span className="settings-hint">
                    {modelDirty ? '修改模型或密钥后需点击保存生效' : '当前连接配置已生效'}
                  </span>
                  <div className="settings-btn-group">
                    {modelDirty && (
                      <button type="button" className="settings-btn" onClick={revertConnection}>
                        还原
                      </button>
                    )}
                    <button
                      type="button"
                      className="settings-btn is-primary"
                      disabled={!modelDirty}
                      onClick={saveConnection}
                    >
                      保存连接
                    </button>
                  </div>
                </div>
              </section>

              {/* 2. Agent 执行策略（即时生效） */}
              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3 className="settings-card-title">Agent 执行策略</h3>
                    <p className="settings-card-desc">控制 Agent 修改画布的授权方式与单轮最大步数。</p>
                  </div>
                  <span className="settings-pill">即时生效</span>
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">执行方式</span>
                    <span className="settings-hint">{describeExecutionMode(execMode)}</span>
                  </div>
                  <div className="settings-segment is-compact" role="group" aria-label="执行方式">
                    {(['auto_with_rollback', 'plan_then_execute'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={`settings-seg-btn${execMode === mode ? ' is-active' : ''}`}
                        aria-pressed={execMode === mode}
                        onClick={() => onExecMode(mode)}
                      >
                        {mode === 'auto_with_rollback' ? '自动执行' : '先确认'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="settings-divider" />

                <div className="settings-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">单轮步数上限</span>
                    <span className="settings-hint">一步 = 一次工具调用；复杂图表画不完时可适当调大。</span>
                  </div>
                  <div className="settings-segment is-compact" role="group" aria-label="单轮工具调用上限">
                    {STEP_LIMIT_CHOICES.map((steps) => (
                      <button
                        key={steps}
                        type="button"
                        className={`settings-seg-btn${stepLimit === steps ? ' is-active' : ''}`}
                        aria-pressed={stepLimit === steps}
                        onClick={() => onStepLimit(steps)}
                      >
                        {steps} 步
                      </button>
                    ))}
                  </div>
                </div>
              </section>

              {/* 3. 高级选项：语义检索（默认折叠） */}
              <section className="settings-card is-collapsible">
                <button
                  type="button"
                  className="settings-collapse-head"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                >
                  <div className="settings-row-info">
                    <span className="settings-card-title">高级选项 · 语义检索（Embedding）</span>
                    <span className="settings-hint">{describeEmbedding(draft, embedding)}</span>
                  </div>
                  <span className="settings-chevron" aria-hidden="true">
                    {advancedOpen ? '▾' : '›'}
                  </span>
                </button>

                {advancedOpen && (
                  <div className="settings-collapse-body">
                    <div className="settings-row">
                      <div className="settings-row-info">
                        <span className="settings-row-label">启用向量重排</span>
                        <span className="settings-hint">复用上方网关与 Key；接口不可用时自动退回本地关键词。</span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={embedding.enabled}
                        aria-label="启用向量重排检索结果"
                        className={`settings-switch${embedding.enabled ? ' is-on' : ''}`}
                        onClick={() => {
                          setEmbedProbe(null);
                          onEmbedding({ ...embedding, enabled: !embedding.enabled });
                        }}
                      >
                        <span className="settings-switch-thumb" />
                      </button>
                    </div>

                    <label className="settings-field">
                      <span>向量模型名</span>
                      <input
                        aria-label="向量模型"
                        value={embedding.model}
                        placeholder="qwen3.7-text-embedding-flash"
                        onChange={(event) => {
                          setEmbedProbe(null);
                          onEmbedding({ ...embedding, model: event.target.value });
                        }}
                      />
                    </label>

                    <div className="settings-probe-row">
                      <button
                        type="button"
                        className="settings-btn"
                        disabled={embedProbing}
                        onClick={() => {
                          const seq = (probeSeqRef.current += 1);
                          setEmbedProbing(true);
                          setEmbedProbe(null);
                          void probeEmbedding(draft, embedding).then((result) => {
                            if (probeSeqRef.current !== seq) return;
                            setEmbedProbing(false);
                            setEmbedProbe(
                              result.ok ? `✓ 连上了 · ${result.dims} 维` : `✗ 没连上：${result.message}`,
                            );
                          });
                        }}
                      >
                        {embedProbing ? '测试中…' : '测试向量接口'}
                      </button>
                      {embedProbe !== null && (
                        <span className={`settings-probe-msg${embedProbe.startsWith('✓') ? ' is-ok' : ' is-err'}`}>
                          {embedProbe}
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </section>
            </div>
          ) : (
            <div className="settings-stack" role="tabpanel" aria-label="画布与通用设置">
              {/* 1. 画布外观 */}
              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3 className="settings-card-title">画布外观</h3>
                    <p className="settings-card-desc">
                      可为每张画布单独指定背景底纹，互不影响；未单独设定时自动跟随全局默认。
                    </p>
                  </div>
                  <span className="settings-pill">即时生效</span>
                </div>

                <div className="settings-row-info">
                  <span className="settings-row-label">
                    当前项目「{currentProjectName}」背景
                  </span>
                  <span className="settings-hint">
                    {projectBg === undefined
                      ? '当前跟随全局默认背景'
                      : '已为本项目单独指定背景，切换其他项目不受影响'}
                  </span>
                </div>

                <div className="settings-bg-grid is-4" role="group" aria-label="当前项目画布背景样式">
                  {(() => {
                    const defaultLabel =
                      CANVAS_BG_OPTIONS.find((item) => item.value === canvasBg)?.label ?? '点阵';
                    const followActive = projectBg === undefined;
                    return (
                      <button
                        type="button"
                        className={`settings-bg-card${followActive ? ' is-active' : ''}`}
                        aria-pressed={followActive}
                        onClick={() => onProjectBg(null)}
                      >
                        <span
                          className={`settings-bg-preview is-${canvasBg}`}
                          aria-hidden="true"
                        />
                        <span className="settings-bg-name">跟随默认</span>
                        <span className="settings-bg-hint">当前：{defaultLabel}</span>
                      </button>
                    );
                  })()}
                  {CANVAS_BG_OPTIONS.map((option) => {
                    const active = projectBg === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        className={`settings-bg-card${active ? ' is-active' : ''}`}
                        aria-pressed={active}
                        onClick={() => onProjectBg(option.value)}
                      >
                        <span className={`settings-bg-preview is-${option.value}`} aria-hidden="true" />
                        <span className="settings-bg-name">{option.label}</span>
                        <span className="settings-bg-hint">{option.hint}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="settings-divider" />

                <div className="settings-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">全局默认背景</span>
                    <span className="settings-hint">新建画布及选择「跟随默认」的项目将使用此底纹。</span>
                  </div>
                  <div className="settings-segment is-compact" role="group" aria-label="全局默认背景">
                    {CANVAS_BG_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={`settings-seg-btn${canvasBg === option.value ? ' is-active' : ''}`}
                        aria-pressed={canvasBg === option.value}
                        onClick={() => onCanvasBg(option.value)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="settings-divider" />

                <div className="settings-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">右上角小地图</span>
                    <span className="settings-hint">大图导航时快速定位与拖拽视口，也可直接在画布右上角展开/关闭。</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={minimapOpen}
                    aria-label="显示画布小地图"
                    className={`settings-switch${minimapOpen ? ' is-on' : ''}`}
                    onClick={onToggleMinimap}
                  >
                    <span className="settings-switch-thumb" />
                  </button>
                </div>
              </section>

              {/* 2. 协作与界面布局 */}
              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3 className="settings-card-title">协作与布局</h3>
                    <p className="settings-card-desc">管理操作署名、同步状态与侧栏/工具坞位置。</p>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">当前操作者昵称</span>
                    <span className="settings-hint">多人协作时在操作日志中区分是谁做的改动（最多 {MAX_ACTOR_NAME} 字）。</span>
                  </div>
                  <input
                    className="settings-actor-input"
                    aria-label="当前操作者昵称"
                    value={actorDraft}
                    maxLength={MAX_ACTOR_NAME}
                    onChange={(event) => setActorDraft(event.target.value)}
                    onBlur={commitActor}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        commitActor();
                        event.currentTarget.blur();
                      }
                    }}
                  />
                </div>

                <div className="settings-divider" />

                <div className="settings-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">同步状态</span>
                    <span className="settings-hint">
                      {remoteRoom === null
                        ? '同浏览器多标签页实时同步；跨设备同步请在网址末尾加 ?room=房间名 并运行 npm run sync。'
                        : `跨设备房间「${remoteRoom}」· ${remoteStatus === 'online' ? '已连接中继' : remoteStatus === 'offline' ? '中继离线（本地照常可用）' : '正在连接…'}`}
                    </span>
                  </div>
                  {remoteRoom !== null ? (
                    <button type="button" className="settings-btn" onClick={copyRoomLink}>
                      {copiedRoom ? '✓ 已复制链接' : '复制房间链接'}
                    </button>
                  ) : (
                    <span className="settings-pill is-ok">本地实时同步</span>
                  )}
                </div>

                <div className="settings-divider" />

                <div className="settings-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">界面布局复位</span>
                    <span className="settings-hint">
                      {layoutNotice
                        ? '✓ 已恢复左右侧栏默认宽度与底部工具坞/属性栏居中位置'
                        : '一键恢复左右侧栏宽度与可拖拽悬浮工具坞、属性栏的默认位置。'}
                    </span>
                  </div>
                  <button type="button" className="settings-btn" onClick={handleResetLayout}>
                    恢复默认布局
                  </button>
                </div>
              </section>

              {/* 3. 快捷键速查 */}
              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3 className="settings-card-title">常用快捷键</h3>
                    <p className="settings-card-desc">在画布非输入状态下可直接按键切换工具或执行操作。</p>
                  </div>
                </div>
                <div className="settings-shortcuts">
                  {SHORTCUT_ENTRIES.map((item) => (
                    <div className="settings-shortcut-item" key={item.label}>
                      <span className="settings-shortcut-label">{item.label}</span>
                      <span className="settings-kbd-group">
                        {item.keys.map((key) => (
                          <kbd key={key}>{key}</kbd>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
