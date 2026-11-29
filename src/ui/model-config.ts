import type { AgentRuntime, RuntimeConfig } from '../agent/protocol';
import { createMockRuntime } from '../agent/runtime/mock';
import { createOpenAIRuntime } from '../agent/runtime/openai';
import { upstreamFor } from '../agent/runtime/upstream';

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
  model: 'deepseek-v4.1-flash',
  temperature: 0.2,
};

/** 用户给的那份 TokenHub 模型清单，挑几个常用的放下拉里。 */
export const MODEL_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'deepseek-v4.1-flash', label: 'DeepSeek-V4.1-Flash（快，推荐）' },
  { value: 'deepseek-v4-pro', label: 'DeepSeek-V4-Pro' },
  { value: 'glm-5.3', label: 'GLM-5.3' },
  { value: 'kimi-k2.6', label: 'Kimi-K2.6' },
  { value: 'minimax-m3', label: 'MiniMax-M3' },
  { value: 'hy4-flash', label: 'Hunyuan-Hy4-Flash' },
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

/* ====================================================== 「试一下」探测 ==== */

export interface ChatProbe {
  ok: boolean;
  message: string;
  /** 端点通时带回的可用模型清单（可能为空：网关没给 `/models`），供设置面板做下拉。 */
  models: string[];
}

export interface ChatProbeDeps {
  /** 测试注入。 */
  fetchImpl?: typeof fetch;
}

/**
 * 给聊天模型补上和「嵌入模型」一样的连通性体检。
 *
 * 为什么值得做：认证 401 可能意味着「key 不对」，也可能意味着「端点/前缀不对」
 * （`/v1` vs `/plan/v3`），网关的报错却把两种混成一句「API Key 不存在或签名校验失败」，
 * 用户只能猜。这里用一条免费的 `GET /models` 把「key + 端点」分开说清楚，
 * 顺便校验当前模型名是否还在可用列表里（模型会下线，而默认值常常滞后）。
 */
export async function probeChatModel(
  config: ModelConfig,
  deps: ChatProbeDeps = {},
): Promise<ChatProbe> {
  if (config.useMock) {
    return { ok: false, message: '当前是本地 Mock，不联网 · 先切到「真实模型」再试', models: [] };
  }
  const apiKey = config.apiKey.trim();
  if (apiKey === '') {
    return { ok: false, message: '还没填 API Key', models: [] };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const endpoint = upstreamFor(config.baseUrl, '/models');
  let response: Response;
  try {
    response = await fetchImpl(endpoint.url, {
      headers: { authorization: `Bearer ${apiKey}`, ...endpoint.headers },
    });
  } catch (error) {
    return {
      ok: false,
      message: `连不上：${error instanceof Error ? error.message : String(error)}`,
      models: [],
    };
  }

  const bodyText = await response.text().catch(() => '');
  if (!response.ok) {
    return { ok: false, message: describeProbeFailure(response.status, bodyText), models: [] };
  }

  const ids = parseModelIds(bodyText);
  const model = config.model.trim();
  if (ids.length > 0 && model !== '' && !ids.includes(model)) {
    const sample = ids.slice(0, 5).join('、');
    return {
      ok: false,
      message: `端点通了，但模型「${model}」不在可用列表里。示例：${sample}…`,
      models: ids,
    };
  }
  const count = ids.length > 0 ? `（共 ${ids.length} 个）` : '';
  return { ok: true, message: `连上了 · 模型「${model || '未填'}」可用${count}`, models: ids };
}

function describeProbeFailure(status: number, body: string): string {
  const detail = extractErrorMessage(body);
  const suffix = detail === '' ? '' : `：${detail}`;
  if (status === 401 || status === 403) {
    return `HTTP ${status} · API Key 无效（不存在 / 过期 / 禁用）${suffix}`;
  }
  if (status === 404) {
    return `HTTP 404 · 端点不对（baseUrl / 前缀可能填错）${suffix}`;
  }
  return `HTTP ${status}${suffix}`;
}

function extractErrorMessage(body: string): string {
  const trimmed = body.trim();
  if (trimmed === '') return '';
  try {
    const json = JSON.parse(trimmed) as { error?: { message?: unknown } };
    const message = json?.error?.message;
    if (typeof message === 'string' && message.trim() !== '') return message.trim().slice(0, 120);
  } catch {
    // 不是 JSON，就把原文带回去。
  }
  return trimmed.slice(0, 120);
}

function parseModelIds(body: string): string[] {
  try {
    const json = JSON.parse(body) as { data?: unknown };
    if (!Array.isArray(json?.data)) return [];
    return json.data
      .map((entry) =>
        entry !== null && typeof entry === 'object' ? (entry as { id?: unknown }).id : undefined,
      )
      .filter((id): id is string => typeof id === 'string');
  } catch {
    return [];
  }
}
