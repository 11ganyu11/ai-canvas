import {
  computeDegrees,
  getElementBounds,
  type CanvasElement,
  type CanvasStoreApi,
  type ElementId,
  type ElementType,
  type ShapeElement,
} from '../../types/canvas';
import { toDigest, type ElementDigest, type ElementRetriever } from '../protocol';

/**
 * 关键词检索。
 *
 * 为什么不是「`queryElements({ keyword })` 包一层」：那个只做整串子串匹配，
 * 用户说「把开始那个框删掉」时整句一个元素都匹配不上。这里多做了两件事 ——
 * 把句子切成词，以及让元素带上自己的类型名。
 *
 * 为什么不上分词器：一张画布撑死几百个元素，标点和大小的开销都比命中率重要。
 * 二元组对中文够用了，而且没有词典就永远不会「切错词」。
 */

const TYPE_NAMES: Record<ElementType, string> = {
  text: '文本',
  shape: '形状',
  note: '便签',
  connector: '连线',
};

const SHAPE_NAMES: Record<ShapeElement['shape'], string> = {
  rect: '矩形',
  rounded: '圆角矩形',
  ellipse: '椭圆',
  diamond: '菱形',
  triangle: '三角形',
  hexagon: '六边形',
  cylinder: '圆柱',
};

/** 命中位置的分值。文字最可信，id 其次，类型名只是兜底。 */
const TEXT_WEIGHT = 3;
const ID_WEIGHT = 2;
const TYPE_WEIGHT = 1;
/** 所有词都命中，说明这不是碰巧撞上一个字。 */
const FULL_MATCH_BONUS = 2;

export const DEFAULT_SEARCH_LIMIT = 10;

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

function isCjk(ch: string): boolean {
  return CJK.test(ch);
}

function typeNameOf(el: CanvasElement): string {
  if (el.type === 'shape') return `${TYPE_NAMES.shape} ${SHAPE_NAMES[el.shape]}`;
  return TYPE_NAMES[el.type];
}

/**
 * 把一句人话切成检索用的词。
 *
 * 中文按**二元组**切（「进入首页」→ 进入 / 入首 / 首页），英文数字按空白和标点切。
 * 这样不需要词典，「把开始那个框删掉」也能切出「开始」。
 */
export function queryTerms(raw: string): string[] {
  const text = raw.toLowerCase();
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (term: string): void => {
    if (term === '' || seen.has(term)) return;
    seen.add(term);
    out.push(term);
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (isCjk(ch)) {
      let j = i;
      while (j < text.length && isCjk(text[j]!)) j += 1;
      const run = text.slice(i, j);
      if (run.length === 1) {
        push(run);
      } else {
        for (let k = 0; k + 2 <= run.length; k += 1) push(run.slice(k, k + 2));
      }
      i = j;
    } else if (WORD_CHAR.test(ch)) {
      let j = i;
      while (j < text.length && !isCjk(text[j]!) && WORD_CHAR.test(text[j]!)) j += 1;
      push(text.slice(i, j));
      i = j;
    } else {
      i += 1;
    }
  }

  return out;
}

/** 单个元素对一组词的分值。0 分表示不相关，不返回。 */
export function scoreElement(el: CanvasElement, terms: readonly string[]): number {
  if (terms.length === 0) return 0;

  // 连线的「文字」是 label —— 它的 text 字段根本不存在，别去读。
  const text = (el.type === 'connector' ? el.label : el.text).toLowerCase();
  const id = el.id.toLowerCase();
  const typeHay = typeNameOf(el).toLowerCase();

  let score = 0;
  let matched = 0;
  for (const term of terms) {
    if (text.includes(term)) {
      score += TEXT_WEIGHT;
      matched += 1;
    } else if (id.includes(term)) {
      score += ID_WEIGHT;
      matched += 1;
    } else if (typeHay.includes(term)) {
      score += TYPE_WEIGHT;
      matched += 1;
    }
  }

  if (score === 0) return 0;
  return matched === terms.length ? score + FULL_MATCH_BONUS : score;
}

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
