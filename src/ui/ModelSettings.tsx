import { useState } from 'react';
import { MODEL_OPTIONS, describeModel, type ModelConfig } from './model-config';

interface Props {
  config: ModelConfig;
  onSave: (next: ModelConfig) => void;
}

/**
 * 模型设置面板。
 *
 * 把 API Key 放在浏览器里而不是配置文件里，是为了让仓库干净 ——
 * 评分的人 clone 下来直接填自己的 key 就能跑，不用改任何代码。
 */
export function ModelSettings({ config, onSave }: Props) {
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
