import type { EmbeddingProvider } from './retriever';
import { upstreamFor, type UpstreamRequest } from '../runtime/upstream';

// 换个文件引用 `EmbeddingProvider` 时不用再知道它长在 retriever.ts 里。
export type { EmbeddingProvider };

/**
 * 真正的向量接口（OpenAI 兼容的 `POST /embeddings`）。
 *
 * 为什么单独一个文件：`retriever.ts` 里那套「关键词 + 向量重排」是纯函数，
 * 测试里塞个假 embedder 就能跑；而**怎么把文字换成向量**是网络/厂商的事，
 * 和打分逻辑混在一起会让两边都难测。这里只做三件事：
 *
 *   1. 拼地址、带 Key、写请求体（OpenAI 格式，阿里云 / TokenHub 都兼容）；
 *   2. 分批 —— 一次传整张画布的文字，网关会因为请求体太大直接 400；
 *   3. 结果按 `index` 排回去 —— 不排的话向量和文字错位，
 *      查出来的东西「看起来有结果但全不对」，比报错难查得多。
 *
 * 出错就抛 Error，由上层（createHybridRetriever）吞掉退回关键词。
 * 这里**不做重试**：检索是每轮对话都可能调一次的辅助功能，
 * 卡住 30 秒等重试比直接退回关键词更伤体验。
 */

export interface EmbedderConfig {
  /** 和聊天是同一个前缀，通常是 `/llm`（本地代理）。 */
  baseUrl: string;
  apiKey: string;
  /** 向量模型名，比如 `qwen3.7-text-embedding-flash`。 */
  model: string;
}

export interface EmbedderDeps {
  /** 测试注入用。默认就是全局 fetch。 */
  fetchImpl?: typeof fetch;
  /** 一次请求最多几条。网关的硬上限通常是 10~25，取小的那个不会错。 */
  batchSize?: number;
  timeoutMs?: number;
}

/** 一次请求带几条文字。阿里云等网关对单次 input 条数有限制，10 是最安全的。 */
export const EMBED_BATCH_SIZE = 10;
/** 单批请求的超时。超了就抛，上层退回关键词。 */
export const EMBED_TIMEOUT_MS = 30_000;

function endpointOf(baseUrl: string): UpstreamRequest {
  const trimmed = baseUrl.trim();
  // 空 baseUrl 会拼出 `/embeddings` 这种相对路径，静默打到 dev server 上 404 ——
  // 上层看到的是「向量失败」，实际是配置没填。这里直接抛，信息更准。
  if (trimmed === '') throw new Error('向量接口的 baseUrl 是空的');
  return upstreamFor(trimmed, '/embeddings');
}

/** 把响应体读成一句话，塞进错误信息里 —— 网管返回的 400 原因往往就在里面。 */
async function describeFailure(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.length > 200 ? `${text.slice(0, 200)}…` : text;
  } catch {
    return '（读不出响应体）';
  }
}

/** 从 `{ data: [{ index, embedding }] }` 里取出向量，并按 index 排好。 */
function readVectors(payload: unknown, expected: number): number[][] {
  const data = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) {
    throw new Error('向量接口的返回里没有 data 数组');
  }
  if (data.length !== expected) {
    throw new Error(`向量接口返回了 ${data.length} 条，期望 ${expected} 条`);
  }

  const rows: Array<{ index: number; vector: number[] }> = [];
  for (let position = 0; position < data.length; position += 1) {
    const row = data[position] as { index?: unknown; embedding?: unknown } | null;
    const embedding = row?.embedding;
    if (!Array.isArray(embedding)) {
      throw new Error('向量接口的返回里有一项没有 embedding 数组');
    }
    const vector: number[] = [];
    for (const value of embedding) {
      // NaN / 字符串混进来只会在后面算出 NaN 相似度，静默排成「随机顺序」。
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('向量里出现了非有限数值');
      }
      vector.push(value);
    }
    const rawIndex = row?.index;
    rows.push({ index: typeof rawIndex === 'number' && Number.isFinite(rawIndex) ? rawIndex : position, vector });
  }

  rows.sort((a, b) => a.index - b.index);
  for (let position = 0; position < rows.length; position += 1) {
    if (rows[position]?.index !== position) {
      throw new Error('向量接口的 index 不连续，无法和输入对齐');
    }
  }
  return rows.map((row) => row.vector);
}

function abortError(): Error {
  const error = new Error('向量检索被中止了');
  error.name = 'AbortError';
  return error;
}

export function createHttpEmbedder(config: EmbedderConfig, deps: EmbedderDeps = {}): EmbeddingProvider {
  const batchSize = Math.max(1, Math.floor(deps.batchSize ?? EMBED_BATCH_SIZE));
  const timeoutMs = Math.max(1, deps.timeoutMs ?? EMBED_TIMEOUT_MS);
  const call: typeof fetch =
    deps.fetchImpl ??
    ((input, init) => {
      if (typeof fetch !== 'function') return Promise.reject(new Error('这个环境没有 fetch'));
      return fetch(input, init);
    });

  return {
    async embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]> {
      if (texts.length === 0) return [];
      const endpoint = endpointOf(config.baseUrl);
      const out: number[][] = [];

      for (let start = 0; start < texts.length; start += batchSize) {
        // 每批之前看一次：用户已经喊停就别再发请求了。
        if (signal?.aborted === true) throw abortError();
        const chunk = texts.slice(start, start + batchSize);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        // 外面的 stop 也要能掐断这一批：两路都接上，谁先来谁生效。
        const forward = (): void => controller.abort();
        signal?.addEventListener('abort', forward, { once: true });
        try {
          const response = await call(endpoint.url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${config.apiKey}`,
              ...endpoint.headers,
            },
            body: JSON.stringify({ model: config.model, input: chunk }),
            signal: controller.signal,
          });
          if (!response.ok) {
            throw new Error(`向量接口返回 ${response.status}：${await describeFailure(response)}`);
          }
          const payload: unknown = await response.json();
          out.push(...readVectors(payload, chunk.length));
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', forward);
        }
      }

      return out;
    },
  };
}

/* ============================================================================
 * 向量缓存
 * ========================================================================== */

export interface CachedEmbedderOptions {
  /** 最多记多少个向量。超了就丢最早用的那个。 */
  maxEntries?: number;
}

/** 默认缓存多少条文字。一屏画布几百个元素都够用。 */
export const EMBED_CACHE_SIZE = 2000;

export interface CachedEmbedder extends EmbeddingProvider {
  /** 现在缓存里有多少条 —— 测试和「试一下」按钮用得上。 */
  readonly size: number;
}

/**
 * 记住已经算过的向量。
 *
 * 为什么必须有：每轮对话、每次 `search_elements` 都要把**整张画布**的文字
 * 重新 embed 一遍。画布 50 个元素就是 50 条文字、每个问题都发一次请求，
 * 又慢又费钱 —— 而且画布没变的时候结果一模一样。
 * 缓存之后一次提问只真正请求「问题本身」那一条。
 *
 * 键只用文字：一个 wrapper 对应一个向量模型（换模型时上层会重建 wrapper，
 * 见 `src/ui/retrieval-config.ts` 的签名比较）。
 */
export function createCachedEmbedder(inner: EmbeddingProvider, options: CachedEmbedderOptions = {}): CachedEmbedder {
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? EMBED_CACHE_SIZE));
  const cache = new Map<string, number[]>();

  function remember(text: string, vector: number[]): void {
    if (cache.has(text)) cache.delete(text);
    cache.set(text, vector);
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next();
      if (oldest.done === true) break;
      cache.delete(oldest.value);
    }
  }

  return {
    get size(): number {
      return cache.size;
    },

    async embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]> {
      if (texts.length === 0) return [];
      if (signal?.aborted === true) throw abortError();

      const missing: string[] = [];
      const seen = new Set<string>();
      for (const text of texts) {
        if (cache.has(text) || seen.has(text)) continue;
        seen.add(text);
        missing.push(text);
      }

      // 这一批刚算出来的向量单独留一份：缓存有上限，同一批文字多到把开头那条
      // 挤掉时，不能因此把这次的返回值也弄丢（调用方要的是「这批文字的向量」）。
      const fresh = new Map<string, number[]>();
      if (missing.length > 0) {
        const vectors = await inner.embed(missing, signal);
        if (vectors.length !== missing.length) {
          throw new Error(`向量接口返回了 ${vectors.length} 条，期望 ${missing.length} 条`);
        }
        for (let i = 0; i < missing.length; i += 1) {
          const vector = vectors[i];
          const text = missing[i];
          if (vector === undefined || text === undefined) continue;
          fresh.set(text, vector);
          remember(text, vector);
        }
      }

      return texts.map((text) => {
        const hit = fresh.get(text) ?? cache.get(text);
        if (hit === undefined) throw new Error('缓存里没有刚刚算出来的向量');
        return hit;
      });
    },
  };
}