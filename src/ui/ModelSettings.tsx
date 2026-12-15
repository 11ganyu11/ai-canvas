import type { ExecutionMode } from '../agent/protocol';
import { describeModel, type ModelConfig } from './model-config';

interface Props {
  config: ModelConfig;
  execMode: ExecutionMode;
  stepLimit: number;
  /** 打开全局居中设置弹窗（并定位到「AI 与模型」页）。 */
  onOpenSettings: () => void;
}

/**
 * 对话栏顶部的精简模型与执行状态条。
 *
 * 保留常驻展示是因为「现在用什么模型、自动执行还是先确认」属于高频安全状态，
 * 用户发消息前随时能一眼瞥见；详细配置统一收口到居中的 SettingsModal，
 * 避免在 360px 窄侧栏里展开长表单。
 */
export function ModelSettings({ config, execMode, stepLimit, onOpenSettings }: Props) {
  const modeClass = config.useMock ? 'is-mock' : 'is-real';

  return (
    <div className="model-settings">
      <div className="model-bar">
        <span className={`model-label ${modeClass}`}>
          模型：
          <strong className={modeClass}>{describeModel(config)}</strong>
          <span className="model-sub">
            {execMode === 'auto_with_rollback' ? '自动执行' : '先确认'} · {stepLimit} 步
          </span>
        </span>
        <button
          type="button"
          className="ghost"
          aria-haspopup="dialog"
          onClick={onOpenSettings}
        >
          设置
        </button>
      </div>
    </div>
  );
}
