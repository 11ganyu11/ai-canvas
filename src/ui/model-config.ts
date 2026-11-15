import type { AgentRuntime, RuntimeConfig } from '../agent/protocol';
import { createMockRuntime } from '../agent/runtime/mock';
import { createOpenAIRuntime } from '../agent/runtime/openai';

/**
 * 模型配置存在浏览器里，**不写进仓库**。
 *
 * 这样带来三个好处：仓库里永远不会出现密钥；评分的人可以填自己的 key；
 * 换供应商不用改代码 —— 正好也是课题要求的「支持切换模型供应商」。
 */
export const MODEL_STORAGE_KEY = 'ai-canvas.model.v1';

/** 本地代理前缀，见 `vite.config.ts` 的 `/llm` 转发。 */
export const PROXY_BASE = '/llm';

export interface ModelConfig {
  /** true = 用本地 Mock Runtime，不联网也能跑通全流程。 */
  useMock: boolean;
  /** 通常就是 `/llm`（走本地代理绕开 CORS）；也可以填完整 URL。 */
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
}

export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  // 默认 Mock：clone 下来不配任何东西就能把画布和对话跑起来。
  // 要演示「真的接了模型」，在设置面板里切到真模型就行。
  useMock: true,
  baseUrl: PROXY_BASE,
  apiKey: '',
  model: 'deepseek-v4-flash',
  temperature: 0.2,
};

/** 用户给的那份 TokenHub 模型清单，挑几个常用的放下拉里。 */
export const MODEL_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'deepseek-v4-flash', label: 'DeepSeek-V4-Flash（快，推荐）' },
  { value: 'deepseek-v4-pro', label: 'DeepSeek-V4-Pro' },
  { value: 'glm-5', label: 'GLM-5' },
  { value: 'glm-5.3', label: 'GLM-5.3' },
  { value: 'kimi-k2.6', label: 'Kimi-K2.6' },
  { value: 'minimax-m3', label: 'MiniMax-M3' },
  { value: 'auto', label: 'Auto（由网关自己选）' },
];

function readString(source: Record<string, unknown>, key: string, fallback: string): string {
  const value = source[key];
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  // 空串要当成「没填」。baseUrl 空串会拼出 `/chat/completions` 这种相对路径，
  // 静默打到 dev server 上然后 404 —— 这种错很难查。
  return trimmed === '' ? fallback : trimmed;
}

/**
 * 把 localStorage 里读出来的任意东西收成一个合法的 ModelConfig。
 *
 * 一定要容错：localStorage 是用户和其他程序都能写的地方，
 * 一份坏配置不该让整个画布打不开。
 */
export function normalizeModelConfig(raw: unknown): ModelConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_MODEL_CONFIG };
  }
  const source = raw as Record<string, unknown>;
  const temperature = source['temperature'];

  return {
    useMock: typeof source['useMock'] === 'boolean' ? source['useMock'] : DEFAULT_MODEL_CONFIG.useMock,
    baseUrl: readString(source, 'baseUrl', DEFAULT_MODEL_CONFIG.baseUrl),
    apiKey: typeof source['apiKey'] === 'string' ? source['apiKey'].trim() : '',
    model: readString(source, 'model', DEFAULT_MODEL_CONFIG.model),
    temperature:
      typeof temperature === 'number' && Number.isFinite(temperature)
        ? temperature
        : DEFAULT_MODEL_CONFIG.temperature,
  };
}

export function loadModelConfig(): ModelConfig {
  try {
    return normalizeModelConfig(JSON.parse(localStorage.getItem(MODEL_STORAGE_KEY) ?? 'null') as unknown);
  } catch {
    // 读不出来（禁用了存储、或者别人往这个 key 里塞了坏 JSON）就用默认值。
    return { ...DEFAULT_MODEL_CONFIG };
  }
}

export function saveModelConfig(config: ModelConfig): void {
  try {
    localStorage.setItem(MODEL_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // 存不下（隐私模式、配额满）不该让设置面板崩掉，这次会话里仍然是生效的。
  }
}

/** 按配置造 Runtime。缺 key 不在这里报错 —— 见下面那条注释。 */
export function createRuntimeFor(config: ModelConfig): AgentRuntime {
  if (config.useMock) return createMockRuntime();

  const runtimeConfig: RuntimeConfig = {
    provider: 'openai',
    model: config.model,
    baseUrl: config.baseUrl,
    temperature: config.temperature,
    // 空 key 也照样传下去：错误要作为一条 NO_API_KEY 事件出现在对话里，
    // 告诉用户「去哪儿填」。在构造函数里抛异常的话，
    // 用户一点「真模型」整个界面就白了，反而不知道发生了什么。
    apiKey: config.apiKey,
  };

  return createOpenAIRuntime(runtimeConfig);
}

/** 一会儿要显示给用户看的一句话说明。 */
export function describeModel(config: ModelConfig): string {
  if (config.useMock) return '本地 Mock（不联网）';
  if (config.apiKey === '') return `${config.model}（还没填 API Key）`;
  return config.model;
}

export interface SwitchableRuntime extends AgentRuntime {
  /** 配置变了之后重新造一个内部 Runtime。 */
  refresh(): void;
}

/**
 * 一个「随时可以换芯」的 Runtime。
 *
 * 为什么不直接在切换时重建整个 AgentSession：会话里存着聊天记录和执行历史，
 * 重建就等于把对话清空了 —— 用户只是想换个模型，不期望对话消失。
 *
 * AgentSession 只用到 Runtime 的 `run`（不读 kind/id/displayName），
 * 所以这层转发对它是完全透明的，一行都不用改。
 */
export function createSwitchableRuntime(getConfig: () => ModelConfig): SwitchableRuntime {
  let current = createRuntimeFor(getConfig());

  return {
    get id() {
      return current.id;
    },
    get kind() {
      return current.kind;
    },
    get displayName() {
      return current.displayName;
    },
    get capabilities() {
      return current.capabilities;
    },
    run: (input) => current.run(input),
    refresh: () => {
      current = createRuntimeFor(getConfig());
    },
  };
}
