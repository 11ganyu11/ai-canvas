import {
  computeDegrees,
  getElementBounds,
  type CanvasElement,
  type CanvasStoreApi,
  type ElementId,
} from '../../types/canvas';
import { DEFAULT_SEARCH_LIMIT, expandTerms, queryTerms, scoreElement, textOf } from '../../canvas/text-search';
import { toDigest, type ElementDigest, type ElementRetriever } from '../protocol';

/**
 * 关键词检索器。
 *
 * 打分逻辑本身搬到了 `canvas/text-search` —— 界面上「搜索元素并高亮」
 * 用的是同一套（同一个提问在两处给出不同结果，用户会以为其中一个坏了）。
 * 这里只负责把命中的元素整理成 `ElementDigest` 给模型看。
 */

// 老调用点（builder、测试）从这儿拿，别改它们的 import 路径。
export { DEFAULT_SEARCH_LIMIT, queryTerms, scoreElement };

export interface KeywordRetrieverOptions {
  /** 默认返回条数，不传就是 DEFAULT_SEARCH_LIMIT。 */
  limit?: number;
}

export function createKeywordRetriever(options: KeywordRetrieverOptions = {}): ElementRetriever {
  const fallbackLimit = Math.max(0, options.limit ?? DEFAULT_SEARCH_LIMIT);

  return {
    kind: 'keyword',

    async search(query: string, store: CanvasStoreApi, limit?: number): Promise<ElementDigest[]> {
      const terms = queryTerms(query);
      if (terms.length === 0) return [];

      const capped = Math.max(0, limit ?? fallbackLimit);
      if (capped === 0) return [];

      const elements = store.listElements();
      const lookup = (id: ElementId): CanvasElement | undefined => store.getElement(id);
      const degrees = computeDegrees(elements);

      const hits: Array<{ el: CanvasElement; score: number }> = [];
      for (const el of elements) {
        const score = scoreElement(el, terms);
        if (score > 0) hits.push({ el, score });
      }

      // 同分时按 id 排。不定序的结果会让「同样的提问每次给模型的东西不一样」，
      // 缓存全部失效，出了问题也没法复现。
      hits.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.el.id < b.el.id ? -1 : a.el.id > b.el.id ? 1 : 0;
      });

      return hits.slice(0, capped).map(({ el }) =>
        toDigest(el, { bounds: getElementBounds(el, lookup), degree: degrees.get(el.id) ?? 0 }),
      );
    },
  };
}

/* ============================================================================
 * 语义检索：同义词扩展 + 可插拔的向量重排
 * ============================================================================
 * 课程要求是「关键词**或**语义」，所以纯关键词已经算满足了；这里补的是
 * 用户换个说法就查不到的短板 —— 「删掉付款那框」而画布上写的是「支付」。
 *
 * 分两层，能分开用：
 *   1. 同义词扩展（本地，零依赖，默认就开）—— 覆盖说法差异。
 *   2. 向量重排（可选，注入 `EmbeddingProvider`）—— 覆盖「字面完全不像
 *      但意思近」的情况，比如「客户登录不了」对上「账号进不去」。
 * 第 2 层不注入就自动跳过，注入失败也只是退回第 1 层，**永远不抛**。
 * ========================================================================== */

/** 只要求这一个方法 —— 换任何一家 embeddings 接口都行，测试里塞个假的。 */
export interface EmbeddingProvider {
  /** 第二个参数是中止信号：用户点「停止」时不该还把这一批跑完。 */
  embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]>;
}

/** 向量相似度在总分里的权重。关键词命中的权重视为 1。 */
export const SEMANTIC_WEIGHT = 0.8;
/**
 * 相似度低于这个值就当没对上。
 * 不定这个门槛的话，任何两段文字算出来的余弦都有一点点正数 ——
 * 结果就是「问什么都能查到整张画布」，和没做检索一样。
 */
export const SEMANTIC_MIN = 0.15;

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const length = Math.min(a.length, b.length);
  if (length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < length; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}

export interface HybridRetrieverOptions {
  limit?: number;
  /** 不传就只有同义词扩展，纯本地。 */
  embedder?: EmbeddingProvider;
  semanticWeight?: number;
}

export function createHybridRetriever(options: HybridRetrieverOptions = {}): ElementRetriever {
  const fallbackLimit = Math.max(0, options.limit ?? DEFAULT_SEARCH_LIMIT);
  const semanticWeight = options.semanticWeight ?? SEMANTIC_WEIGHT;

  return {
    kind: 'hybrid',
    async search(query, canvas: CanvasStoreApi, limit, signal) {
      const elements = canvas.listElements();
      if (elements.length === 0) return [];
      const max = Math.max(0, limit ?? fallbackLimit);
      const terms = expandTerms(queryTerms(query));
      const keywordScores = new Map<ElementId, number>();
      let top = 0;
      for (const el of elements) {
        const score = scoreElement(el, terms);
        if (score > 0) {
          keywordScores.set(el.id, score);
          top = Math.max(top, score);
        }
      }

      let semantic = new Map<ElementId, number>();
      if (options.embedder !== undefined && top >= 0) {
        try {
          const texts = elements.map((el) => `${textOf(el)} ${el.id}`);
          const [queryVector, ...vectors] = await options.embedder.embed([query, ...texts], signal);
          if (queryVector !== undefined) {
            semantic = new Map(
              elements.map((el, index) => [el.id, cosineSimilarity(queryVector, vectors[index] ?? [])]),
            );
          }
        } catch (error) {
          // 用户喊停不算「向量服务挂了」：这时候要真停，不能拿关键词结果接着跑。
          if (signal?.aborted === true) throw error;
          // 向量服务挂了不该让「查元素」这件事跟着挂 —— 退回关键词结果。
          semantic = new Map();
        }
      }

      const scored = elements
        .map((el) => {
          const keyword = top === 0 ? 0 : (keywordScores.get(el.id) ?? 0) / top;
          const raw = semantic.get(el.id) ?? 0;
          const vector = raw >= SEMANTIC_MIN ? raw : 0;
          return { el, score: keyword + semanticWeight * vector };
        })
        // 关键词和向量都为 0 的不返回（否则整张画布都是「弱相关」）
        .filter((item) => item.score > 0);

      scored.sort((a, b) => b.score - a.score || a.el.id.localeCompare(b.el.id));
      const chosen = max > 0 ? scored.slice(0, max) : scored;
      const degrees = computeDegrees(elements);
      const byId = new Map(elements.map((el) => [el.id, el]));
      const lookup = (id: ElementId): CanvasElement | undefined => byId.get(id);
      return chosen.map((item) =>
        toDigest(item.el, { bounds: getElementBounds(item.el, lookup), degree: degrees.get(item.el.id) ?? 0 }),
      );
    },
  };
}
