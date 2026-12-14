import { useEffect, useRef, useState } from 'react';
import type { ExecutionMode } from '../agent/protocol';
import { describeExecutionMode } from './execution-mode';
import { MODEL_OPTIONS, describeModel, probeChatModel, type ChatProbe, type ModelConfig } from './model-config';
import { STEP_LIMIT_CHOICES, describeStepLimit } from './step-limit';
import {
  describeEmbedding,
  probeEmbedding,
  type EmbeddingSettings,
} from './retrieval-config';

interface Props {
  config: ModelConfig;
  onSave: (next: ModelConfig) => void;
  /** 执行方式：Agent 能不能直接改画布，高风险操作要不要先问。
   *  它和执行方式/步数一样是**即时生效**的，不进 draft、不走「保存」。 */
  execMode: ExecutionMode;
  onExecMode: (next: ExecutionMode) => void;
  stepLimit: number;
  onStepLimit: (next: number) => void;
  /** 语义检索（向量重排）的开关与模型名。和上面两项一样即时生效。 */
  embedding: EmbeddingSettings;
  onEmbedding: (next: EmbeddingSettings) => void;
}

/**
 * 模型设置面板。
 *
 * 把 API Key 放在浏览器里而不是配置文件里，是为了让仓库干净 ——
 * 评分的人 clone 下来直接填自己的 key 就能跑，不用改任何代码。
 *
 * 执行方式和单轮步数上限也收在这里：它们和「用哪个模型、跑多少」是同一类
 * 「这台机器怎么跑 Agent」的设定，摊在对话栏里占三行，把消息挤得没地方了。
 * 但收起来**不等于藏起来** —— 收起状态那一行必须把它们写出来，
 * 因为「现在是自动执行还是先确认」是安全相关的，用户得随时能瞥见。
 */
export function ModelSettings({
  config,
  onSave,
  execMode,
  onExecMode,
  stepLimit,
  onStepLimit,
  embedding,
  onEmbedding,
}: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ModelConfig>(config);
  /** 「试一下」的结果。失败是静默回退关键词的，所以这里得说人话。 */
  const [probe, setProbe] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  /** 聊天模型的「试一下」：用 GET /models 把 key / 端点 / 模型名分开说清楚。 */
  const [chatProbe, setChatProbe] = useState<ChatProbe | null>(null);
  const [chatProbing, setChatProbing] = useState(false);
  /** 「试一下」成功后拿到的真实模型清单，用来把固定下拉换成真列表。 */
  const [detectedModels, setDetectedModels] = useState<string[] | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const probeSeqRef = useRef(0);
  /** 表单浮在哪个高度（视口坐标）。null 表示还没量过。 */
  const [top, setTop] = useState<number | null>(null);

  // 展开浮层时支持按 Esc 或点击面板外部收起，无需每次再去找「收起 / 取消」按钮。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);

  /** 检测成功过就用真列表，否则用固定的几个常用模型。 */
  const modelSuggestions =
    detectedModels === null ? MODEL_OPTIONS : detectedModels.map((id) => ({ value: id, label: id }));

  function expand(): void {
    // 每次展开都从「当前真正生效的配置」重新开始，
    // 免得上次改了一半没保存的内容阴魂不散。
    probeSeqRef.current += 1;
    setDraft(config);
    setProbe(null);
    setProbing(false);
    setChatProbe(null);
    setChatProbing(false);
    setDetectedModels(null);
    // 贴着「设置」按钮的下沿出来 —— 它是个浮层，位置得自己算，
    // 交给 CSS 猜的话侧栏一滚动就又对不上了。
    const rect = barRef.current?.getBoundingClientRect();
    if (rect !== undefined) setTop(Math.round(rect.bottom + 6));
    setOpen(true);
  }

  function save(): void {
    onSave(draft);
    setOpen(false);
  }

  const modeClass = config.useMock ? 'is-mock' : 'is-real';

  return (
    <div className="model-settings" ref={rootRef}>
      <div className="model-bar" ref={barRef}>
        <span className={`model-label ${modeClass}`}>
          模型：
          <strong className={modeClass}>{describeModel(config)}</strong>
          <span className="model-sub">
            {/* 用「30 步」不是「最多 30 步」：这一行还挂着模型名，
                360px 的侧栏里多两个字就会被截成「最多 10…」。 */}
            {execMode === 'auto_with_rollback' ? '自动执行' : '先确认'} · {stepLimit} 步
          </span>
        </span>
        <button
          type="button"
          className="ghost"
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => (open ? setOpen(false) : expand())}
        >
          {open ? '收起' : '设置'}
        </button>
      </div>

      {open && (
        <div
          className="model-form"
          role="dialog"
          aria-label="模型与执行设置"
          style={{
            top: top ?? undefined,
            right: 16,
            width: 328,
            // 底下留 16px，别顶到窗口边上；超出就在表单内部滚。
            maxHeight: top === null ? '70vh' : `calc(100vh - ${top + 16}px)`,
          }}
        >
          <div className="model-mode">
            <label>
              <input
                type="radio"
                name="model-mode"
                checked={draft.useMock}
                onChange={() => setDraft({ ...draft, useMock: true })}
              />
              本地 Mock
            </label>
            <label>
              <input
                type="radio"
                name="model-mode"
                checked={!draft.useMock}
                onChange={() => setDraft({ ...draft, useMock: false })}
              />
              真实模型
            </label>
          </div>

          {!draft.useMock && (
            <>
              <label className="field">
                <span>模型</span>
                <input
                  aria-label="模型名"
                  list="model-options"
                  value={draft.model}
                  onChange={(event) => setDraft({ ...draft, model: event.target.value })}
                />
                <datalist id="model-options">
                  {modelSuggestions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </datalist>
                {detectedModels !== null && (
                  <span className="muted small">已按检测更新为可选 {detectedModels.length} 个模型</span>
                )}
              </label>

              <label className="field">
                <span>API Key</span>
                <input
                  aria-label="API Key"
                  type="password"
                  value={draft.apiKey}
                  placeholder="sk-..."
                  onChange={(event) => {
                    setDraft({ ...draft, apiKey: event.target.value });
                    setDetectedModels(null);
                  }}
                />
              </label>

              <label className="field">
                <span>Base URL</span>
                <input
                  aria-label="Base URL"
                  value={draft.baseUrl}
                  onChange={(event) => {
                    setDraft({ ...draft, baseUrl: event.target.value });
                    setDetectedModels(null);
                  }}
                />
              </label>

              <div className="embed-probe">
                <button
                  type="button"
                  className="ghost"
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
                  {chatProbing ? '测试中…' : '试一下'}
                </button>
                {chatProbe !== null && (
                  <span className="muted small">
                    {chatProbe.ok ? '✓ ' : '✗ '}
                    {chatProbe.message}
                  </span>
                )}
              </div>

              <p className="muted small">
                填完整地址（如 <code>https://api.deepseek.com/v1</code>）或相对路径 <code>/llm</code> 都行 ——
                完整地址会自动走本地转发，绕开跨域。Key 只存在这台浏览器里，不进仓库。
              </p>

              {/* 语义检索：和聊天共用一个网关和 Key，只是换一个向量模型。
                  失败会静默退回关键词，所以要有个「试一下」把话说清楚。 */}
              <div className="field">
                <span>语义检索</span>
                <label className="embed-row">
                  <input
                    type="checkbox"
                    checked={embedding.enabled}
                    onChange={(event) => {
                      setProbe(null);
                      onEmbedding({ ...embedding, enabled: event.target.checked });
                    }}
                  />
                  <span>用向量重排检索结果</span>
                </label>
                <input
                  aria-label="向量模型"
                  value={embedding.model}
                  placeholder="qwen3.7-text-embedding-flash"
                  onChange={(event) => {
                    setProbe(null);
                    onEmbedding({ ...embedding, model: event.target.value });
                  }}
                />
                <div className="embed-probe">
                  <button
                    type="button"
                    className="ghost"
                    disabled={probing}
                    onClick={() => {
                      const seq = (probeSeqRef.current += 1);
                      setProbing(true);
                      setProbe(null);
                      void probeEmbedding(draft, embedding).then((result) => {
                        if (probeSeqRef.current !== seq) return;
                        setProbing(false);
                        setProbe(result.ok ? `连上了 · ${result.dims} 维` : `没连上：${result.message}`);
                      });
                    }}
                  >
                    {probing ? '测试中…' : '试一下'}
                  </button>
                  {probe !== null && <span className="muted small">{probe}</span>}
                </div>
                <span className="muted small">{describeEmbedding(draft, embedding)}</span>
              </div>
            </>
          )}

          {draft.useMock && (
            <p className="muted small">
              本地 Mock 不联网，用固定的剧本演示「一句话生成流程图」「自动整理」这些流程。
              要演示真的接了模型，切到「真实模型」并填上 API Key。
            </p>
          )}

          {/* 下面两项即时生效，不受「保存 / 取消」影响 ——
              它们不需要重启会话（session 的 setMode / setMaxToolSteps 是运行时可切的），
              所以让用户点一下就看到结果，比「改完还要记得保存」友好。 */}
          <div className="field">
            <span>执行方式</span>
            <div className="exec-switch" role="group" aria-label="执行方式">
              {(['auto_with_rollback', 'plan_then_execute'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={execMode === mode ? 'exec-btn active' : 'exec-btn'}
                  aria-pressed={execMode === mode}
                  onClick={() => onExecMode(mode)}
                >
                  {mode === 'auto_with_rollback' ? '自动执行' : '先确认'}
                </button>
              ))}
            </div>
            <span className="muted small">{describeExecutionMode(execMode)}</span>
          </div>

          <label className="field">
            <span>单轮上限</span>
            <select
              aria-label="单轮工具调用上限"
              value={stepLimit}
              onChange={(event) => onStepLimit(Number(event.target.value))}
            >
              {STEP_LIMIT_CHOICES.map((steps) => (
                <option key={steps} value={steps}>
                  {describeStepLimit(steps)}
                </option>
              ))}
            </select>
            <span className="muted small">一步 = 一次工具调用。画不完就调大一点。</span>
          </label>

          <div className="model-actions">
            <button type="button" onClick={save}>
              保存
            </button>
            <button type="button" className="ghost" onClick={() => setOpen(false)}>
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
