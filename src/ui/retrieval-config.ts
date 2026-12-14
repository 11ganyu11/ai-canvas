import type { ElementRetriever } from '../agent/protocol';
import { createHybridRetriever } from '../agent/context/retriever';
import { createCachedEmbedder, createHttpEmbedder, type EmbeddingProvider } from '../agent/context/embeddings';
import type { ModelConfig } from './model-config';

/**
 * 「语义检索」这一档的配置 —— 和聊天模型分开放。
 *
 * 为什么不塞进 `ModelConfig`：那个对象是「怎么跟模型说话」，语义检索是
 * 「怎么找元素」，两者可以各开各的（而且 chat 和 embedding 常常不是同一个模型）。
 * 混在一起还会牵连 `normalizeModelConfig` 那一串测试里对字段清单的断言。
 *
 * 默认**关着**：没配向量模型时检索走「关键词 + 同义词」，纯本地、一定能用。
 * 打开之后失败（网关不支持、Key 过期）也只是静默退回关键词，对话不会因此中断。
 */

export const EMBEDDING_STORAGE_KEY = 'ai-canvas.embedding.v1';

export interface EmbeddingSettings {
  enabled: boolean;
  /** 向量模型名。留空就等于关掉。 */
  model: string;
}

export const DEFAULT_EMBEDDING_SETTINGS: EmbeddingSettings = {
  // 默认关：clone 下来不填 key 也不会每轮发一个必然失败的请求。
  enabled: false,
  // 阿里云兼容模式里实测可用的那个（1024 维）；换网关时在设置里改。
  model: 'qwen3.7-text-embedding-flash',
};

export function normalizeEmbeddingSettings(raw: unknown): EmbeddingSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_EMBEDDING_SETTINGS };
  }
  const source = raw as Record<string, unknown>;
  const model = source['model'];
  return {
    enabled: typeof source['enabled'] === 'boolean' ? source['enabled'] : DEFAULT_EMBEDDING_SETTINGS.enabled,
    model:
      typeof model === 'string' && model.trim() !== '' ? model.trim() : DEFAULT_EMBEDDING_SETTINGS.model,
  };
}

export function loadEmbeddingSettings(): EmbeddingSettings {
  try {
    return normalizeEmbeddingSettings(
      JSON.parse(localStorage.getItem(EMBEDDING_STORAGE_KEY) ?? 'null') as unknown,
    );
  } catch {
    // 没存过 / 存了坏 JSON / 环境里没有 localStorage（测试、SSR）都走这里。
    return { ...DEFAULT_EMBEDDING_SETTINGS };
  }
}

export function saveEmbeddingSettings(settings: EmbeddingSettings): void {
  try {
    localStorage.setItem(EMBEDDING_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 存不下不影响这次会话里已经生效的配置。
  }
}

/**
 * 现在到底会不会真的去算向量。
 *
 * 三个条件缺一不可，缺哪个都说明「开了也白开」：
 * 用户勾了开关、不是 Mock 模式、填了 Key。界面上要照着这三条给提示，
 * 不然用户会以为「勾了就是生效了」。
 */
export function embeddingReady(model: ModelConfig, settings: EmbeddingSettings): boolean {
  return settings.enabled && !model.useMock && model.apiKey.trim() !== '' && settings.model.trim() !== '';
}

/** 为什么没生效 —— 给设置面板显示一句话，不要让人猜。 */
export function describeEmbedding(model: ModelConfig, settings: EmbeddingSettings): string {
  if (!settings.enabled) return '关闭 · 检索只用关键词和同义词';
  if (model.useMock) return '已勾选，但 Mock 模式不联网 · 暂时只用关键词';
  if (model.apiKey.trim() === '') return '已勾选，但还没填 API Key · 暂时只用关键词';
  return `向量重排已开 · ${settings.model}`;
}

export interface RetrievalDeps {
  /** 测试注入。 */
  fetchImpl?: typeof fetch;
}

/** 造 embedder。条件不满足时返回 null —— 调用方据此退回关键词。 */
export function createEmbedderFor(
  model: ModelConfig,
  settings: EmbeddingSettings,
  deps: RetrievalDeps = {},
): EmbeddingProvider | null {
  if (!embeddingReady(model, settings)) return null;
  const http = createHttpEmbedder(
    { baseUrl: model.baseUrl, apiKey: model.apiKey, model: settings.model },
    { fetchImpl: deps.fetchImpl },
  );
  return createCachedEmbedder(http);
}

/**
 * 给工具用的检索器：配置变了立刻生效，不用重建会话。
 *
 * - 没有可用的 embedder → hybrid 的「同义词扩展」那一半（纯本地，不发请求）；
 * - 有 → hybrid 的完整两半（关键词 + 向量重排）。
 *
 * 之所以返回 `kind: 'hybrid'` 而不是按当前状态返回两种之一：kind 描述的是
 * 「这个检索器**可能**做什么」，用户随时会在设置里打开语义检索，
 * 换 kind 就得重建工具注册表，而注册表是会话的一部分。
 */
export function createRetrieverFor(
  resolve: () => { model: ModelConfig; embedding: EmbeddingSettings },
  deps: RetrievalDeps = {},
): ElementRetriever {
  let memo: { signature: string; embedder: EmbeddingProvider } | null = null;

  function signatureOf(model: ModelConfig, settings: EmbeddingSettings): string {
    return [
      model.useMock ? 'mock' : 'real',
      model.baseUrl,
      model.apiKey,
      settings.enabled ? 'on' : 'off',
      settings.model,
    ].join('\u0000');
  }

  function embedderNow(): EmbeddingProvider | null {
    const { model, embedding } = resolve();
    const signature = signatureOf(model, embedding);
    if (memo !== null && memo.signature === signature) return memo.embedder;

    const created = createEmbedderFor(model, embedding, deps);
    // 关掉开关时把 memo 清掉，别让旧 embedder（连同它缓存的几千条向量）一直占着内存。
    memo = created === null ? null : { signature, embedder: created };
    return created;
  }

  return {
    kind: 'hybrid',
    async search(query, store, limit, signal) {
      const embedder = embedderNow();
      // 没有向量时也要保留同义词扩展 —— 纯关键词在「付款 / 支付」这类说法差异上查不到。
      const retriever = embedder === null ? createHybridRetriever() : createHybridRetriever({ embedder });
      return retriever.search(query, store, limit, signal);
    },
  };
}

export type EmbeddingProbe = { ok: true; dims: number } | { ok: false; message: string };

/**
 * 「试一下」按钮：真的发一条 embed，把结果报给用户。
 *
 * 没有它的话，语义检索失败是**静默**的（退回关键词，对话照常），
 * 用户会以为已经生效 —— 演示的时候这种「看起来好着」比报错更糟。
 */
export async function probeEmbedding(
  model: ModelConfig,
  settings: EmbeddingSettings,
  deps: RetrievalDeps = {},
): Promise<EmbeddingProbe> {
  if (!embeddingReady(model, settings)) {
    return { ok: false, message: describeEmbedding(model, settings) };
  }
  try {
    const http = createHttpEmbedder(
      { baseUrl: model.baseUrl, apiKey: model.apiKey, model: settings.model },
      { fetchImpl: deps.fetchImpl, batchSize: 1 },
    );
    const [vector] = await http.embed(['测试']);
    if (vector === undefined) return { ok: false, message: '接口没有返回向量' };
    return { ok: true, dims: vector.length };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}