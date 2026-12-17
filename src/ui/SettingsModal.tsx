import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { ExecutionMode } from '../agent/protocol';
import {
  CANVAS_BG_OPTIONS,
  SHORTCUT_ENTRIES,
  THEMES, applyTheme, loadTheme, saveTheme, type Theme,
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
  EMBEDDING_MODEL_OPTIONS,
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

interface ComboboxOption {
  value: string;
  label: string;
}

interface ModelComboboxProps {
  value: string;
  options: readonly ComboboxOption[];
  ariaLabel: string;
  placeholder?: string;
  /** 下拉弹出方向：默认向下；位于弹窗底部时可设 `'up'` 防裁切。 */
  placement?: 'down' | 'up';
  onChange: (next: string) => void;
}

/**
 * 轻量可输入下拉组合框：替代浏览器原生 `<datalist>`。
 *
 * 解决原生 datalist 两大硬伤：
 * 1. 输入框已有值时点右侧下拉按钮，依然展示完整模型清单（不再被当前文本过滤空）；
 * 2. 用统一细线 SVG 箭头替代粗糙的系统黑三角，支持实时输入筛选与点选。
 */
function ModelCombobox({
  value,
  options,
  ariaLabel,
  placeholder,
  placement = 'down',
  onChange,
}: ModelComboboxProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  /** true = 用户点击了右侧下拉按钮，展示全量列表；false = 用户正在键入，按关键字过滤。 */
  const [showAll, setShowAll] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && wrapRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    // 在捕获阶段拦截 Esc，无论焦点在输入框还是下拉按钮上，都优先只收起下拉而不关设置弹窗。
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen]);

  const query = value.trim().toLowerCase();
  const visibleOptions =
    showAll || query === ''
      ? options
      : options.filter(
          (item) =>
            item.value.toLowerCase().includes(query) || item.label.toLowerCase().includes(query),
        );

  return (
    <div className="settings-combo" ref={wrapRef}>
      <input
        className="settings-combo-input"
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={menuOpen}
        aria-autocomplete="list"
        value={value}
        placeholder={placeholder}
        onFocus={() => {
          setShowAll(true);
          setMenuOpen(true);
        }}
        onChange={(event) => {
          onChange(event.target.value);
          setShowAll(false);
          setMenuOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && menuOpen) {
            event.preventDefault();
            event.stopPropagation();
            setMenuOpen(false);
          } else if (event.key === 'ArrowDown' && !menuOpen) {
            event.preventDefault();
            setShowAll(true);
            setMenuOpen(true);
          }
        }}
      />
      <button
        type="button"
        className={`settings-combo-toggle${menuOpen ? ' is-open' : ''}`}
        aria-label={`展开${ariaLabel}下拉列表`}
        tabIndex={-1}
        onMouseDown={(event) => {
          event.preventDefault();
          if (menuOpen) {
            setMenuOpen(false);
          } else {
            setShowAll(true);
            setMenuOpen(true);
          }
        }}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4.2 6.2 8 10l3.8-3.8" />
        </svg>
      </button>

      {menuOpen && (
        <div
          className={`settings-combo-menu${placement === 'up' ? ' is-up' : ''}`}
          role="listbox"
          aria-label={`${ariaLabel}候选列表`}
        >
          {visibleOptions.length === 0 ? (
            <div className="settings-combo-empty">
              无预设匹配，可直接使用自定义名称「{value.trim()}」
            </div>
          ) : (
            visibleOptions.map((option) => {
              const selected = option.value === value.trim();
              const hasExtraLabel = option.label !== option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`settings-combo-item${selected ? ' is-selected' : ''}`}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onChange(option.value);
                    setMenuOpen(false);
                  }}
                >
                  <span className="settings-combo-item-main">
                    <span className="settings-combo-value">{option.value}</span>
                    {hasExtraLabel && (
                      <span className="settings-combo-sub">{option.label}</span>
                    )}
                  </span>
                  {selected && (
                    <span className="settings-combo-check" aria-hidden="true">
                      ✓
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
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
  const [theme, setTheme] = useState(loadTheme);
  useEffect(() => {
    if (theme !== 'system') return;
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => applyTheme('system');
    sync();
    system.addEventListener('change', sync);
    return () => system.removeEventListener('change', sync);
  }, [theme]);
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

  // Esc 关闭弹窗（先让内部打开的下拉框自己吞掉 Esc，没下拉框时才关整个弹窗）。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        setDialogOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, false);
    return () => window.removeEventListener('keydown', onKeyDown, false);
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
                      <div className="settings-field">
                        <span>模型名</span>
                        <ModelCombobox
                          ariaLabel="模型名"
                          value={draft.model}
                          options={modelSuggestions}
                          placeholder="输入或下拉选择模型"
                          onChange={(nextModel) => {
                            setDraft({ ...draft, model: nextModel });
                            setSavedNotice(false);
                          }}
                        />
                        {detectedModels !== null && (
                          <span className="settings-hint">
                            已检测到 {detectedModels.length} 个可用模型，点击上方下拉框即可选择
                          </span>
                        )}
                      </div>

                      <label className="settings-field">
                        <span>API Key</span>
                        <input
                          aria-label="API Key"
                          type="password"
                          value={draft.apiKey}
                          placeholder="sk-..."
                          onChange={(event) => {
                            setDraft({ ...draft, apiKey: event.target.value });
                            setDetectedModels(null);
                            setSavedNotice(false);
                          }}
                        />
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

              {/* 2. Agent 执行策略 */}
              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3 className="settings-card-title">Agent 执行策略</h3>
                    <p className="settings-card-desc">控制助手修改画布的权限和单轮最大步数。</p>
                  </div>
                  <span className="settings-pill">下一轮生效</span>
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
                    <p className="settings-note">
                      <strong>这是做什么的？</strong>仅在画布超大（50+ 节点）时，帮 AI 按「意思相近」搜索节点（例如用「付款」找到写着「收银台」的框）。
                      普通画布保持关闭即可，默认已内置纯本地关键词与同义词检索。
                    </p>

                    <div className="settings-row">
                      <div className="settings-row-info">
                        <span className="settings-row-label">启用向量重排</span>
                        <span className="settings-hint">需要支持 <code>/embeddings</code> 的专用向量模型；失败时自动退回本地检索。</span>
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

                    <div className="settings-field">
                      <span>向量模型名（不能填对话模型）</span>
                      <ModelCombobox
                        ariaLabel="向量模型"
                        placement="up"
                        value={embedding.model}
                        options={EMBEDDING_MODEL_OPTIONS}
                        placeholder="如 text-embedding-3-small / BAAI/bge-m3"
                        onChange={(nextModel) => {
                          setEmbedProbe(null);
                          onEmbedding({ ...embedding, model: nextModel });
                        }}
                      />
                    </div>

                    <div className="settings-grid-2">
                      <label className="settings-field">
                        <span>独立向量网关（选填）</span>
                        <input
                          aria-label="独立向量 Base URL"
                          value={embedding.baseUrl ?? ''}
                          placeholder="留空复用上方 Base URL"
                          onChange={(event) => {
                            setEmbedProbe(null);
                            const v = event.target.value;
                            const next: EmbeddingSettings = { ...embedding };
                            if (v.trim() === '') delete next.baseUrl;
                            else next.baseUrl = v;
                            onEmbedding(next);
                          }}
                        />
                      </label>

                      <label className="settings-field">
                        <span>独立向量 Key（选填）</span>
                        <input
                          aria-label="独立向量 API Key"
                          type="password"
                          value={embedding.apiKey ?? ''}
                          placeholder="留空复用上方 Key"
                          onChange={(event) => {
                            setEmbedProbe(null);
                            const v = event.target.value;
                            const next: EmbeddingSettings = { ...embedding };
                            if (v.trim() === '') delete next.apiKey;
                            else next.apiKey = v;
                            onEmbedding(next);
                          }}
                        />
                      </label>
                    </div>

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

                <div className="settings-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">界面主题</span>
                    <span className="settings-hint">适用于所有项目，保留画布原始配色。</span>
                  </div>
                  <div className="settings-segment is-compact" role="group" aria-label="界面主题">
                    {(Object.keys(THEMES) as Theme[]).map(value => (
                      <button
                        key={value}
                        type="button"
                        className={`settings-seg-btn${theme === value ? ' is-active' : ''}`}
                        aria-pressed={theme === value}
                        onClick={() => { setTheme(value); saveTheme(value); }}
                      >
                        {THEMES[value]}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="settings-divider" />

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
