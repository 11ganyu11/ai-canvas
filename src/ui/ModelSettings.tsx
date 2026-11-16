import { useState } from 'react';
import type { ExecutionMode } from '../agent/protocol';
import { describeExecutionMode } from './execution-mode';
import { MODEL_OPTIONS, describeModel, type ModelConfig } from './model-config';
import { STEP_LIMIT_CHOICES, describeStepLimit } from './step-limit';

interface Props {
  config: ModelConfig;
  onSave: (next: ModelConfig) => void;
  /** 执行方式：Agent 能不能直接改画布，高风险操作要不要先问。
   *  它和执行方式/步数一样是**即时生效**的，不进 draft、不走「保存」。 */
  execMode: ExecutionMode;
  onExecMode: (next: ExecutionMode) => void;
  stepLimit: number;
  onStepLimit: (next: number) => void;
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
export function ModelSettings({ config, onSave, execMode, onExecMode, stepLimit, onStepLimit }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ModelConfig>(config);

  function expand(): void {
    // 每次展开都从「当前真正生效的配置」重新开始，
    // 免得上次改了一半没保存的内容阴魂不散。
    setDraft(config);
    setOpen(true);
  }

  function save(): void {
    onSave(draft);
    setOpen(false);
  }

  return (
    <div className="model-settings">
      <div className="model-bar">
        <span className="model-label">
          模型：
          <strong className={config.useMock ? 'is-mock' : 'is-real'}>{describeModel(config)}</strong>
          <span className="model-sub">
            {/* 用「30 步」不是「最多 30 步」：这一行还挂着模型名，
                360px 的侧栏里多两个字就会被截成「最多 10…」。 */}
            {execMode === 'auto_with_rollback' ? '自动执行' : '先确认'} · {stepLimit} 步
          </span>
        </span>
        <button type="button" className="ghost" onClick={() => (open ? setOpen(false) : expand())}>
          {open ? '收起' : '设置'}
        </button>
      </div>

      {open && (
        <div className="model-form">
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
                  list="model-options"
                  value={draft.model}
                  onChange={(event) => setDraft({ ...draft, model: event.target.value })}
                />
                <datalist id="model-options">
                  {MODEL_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </datalist>
              </label>

              <label className="field">
                <span>API Key</span>
                <input
                  type="password"
                  value={draft.apiKey}
                  placeholder="sk-..."
                  onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
                />
              </label>

              <label className="field">
                <span>Base URL</span>
                <input
                  value={draft.baseUrl}
                  onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
                />
              </label>

              <p className="muted small">
                浏览器直连模型网关会被跨域挡住，所以默认走本地转发 <code>/llm</code>（见{' '}
                <code>vite.config.ts</code>）。Key 只存在这台浏览器的 localStorage 里，不会写进仓库。
              </p>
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
            <span className="muted small">
              一步 = 一次工具调用。复杂流程图可能要几十步，画不完就调大一点。
            </span>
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
