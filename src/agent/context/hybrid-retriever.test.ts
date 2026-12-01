import { describe, expect, it } from 'vitest';
import { cosineSimilarity, createHybridRetriever, type EmbeddingProvider } from './retriever';
import { createCanvasStore } from '../../canvas/store';

/**
 * 建一张画布，返回 canvas 和每个元素**真正**的 id。
 * store 会自己分配 id（`s-1`、`s-2`…），传进去的 ref 只用来在同一批里互相引用。
 */
const store = (texts: string[]) => {
  const canvas = createCanvasStore();
  const patch = canvas.createElements(
    texts.map((text) => ({ type: 'shape', shape: 'rect', text, x: 0, y: 0 })),
    'user',
  );
  const ids = patch.ops
    .filter((op) => op.kind === 'add')
    .map((op) => (op.kind === 'add' ? op.element.id : ''))
    .filter((id) => id !== '');
  return { canvas, ids };
};

/** 假向量器：只认「支付/付款/结算」是近的，「结束/完成」是近的，「失败」是近的。 */
const fakeEmbedder = (): EmbeddingProvider => ({
  async embed(texts) {
    return texts.map((text) => {
      const pay = /支付|付款|结算/u.test(text) ? 1 : 0;
      const done = /结束|完成|收尾/u.test(text) ? 1 : 0;
      const fail = /失败|错误|报错/u.test(text) ? 1 : 0;
      return [pay, done, fail, 0.01];
    });
  },
});

describe('cosineSimilarity', () => {
  it('同方向是 1，正交是 0', () => {
    expect(cosineSimilarity([1, 0], [2, 0])).toBeCloseTo(1, 6);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 6);
  });

  it('零向量不除零', () => {
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
  });
});

describe('createHybridRetriever · 换个说法也能查到', () => {
  it('同义词：问「付款」能查到写着「支付」的元素（纯关键词查不到）', async () => {
    const { canvas, ids } = store(['支付成功', '订单已关闭']);
    const hits = await createHybridRetriever().search('付款', canvas);
    expect(hits.map((hit) => hit.id)).toContain(ids[0]);
    expect(hits.map((hit) => hit.id)).not.toContain(ids[1]);
  });

  it('向量重排：字面完全不像，靠意思对上', async () => {
    const { canvas, ids } = store(['支付成功', '订单已关闭']);
    const hits = await createHybridRetriever({ embedder: fakeEmbedder() }).search('结算这一步怎么了', canvas);
    expect(hits[0]?.id).toBe(ids[0]);
  });

  it('向量服务挂了就退回关键词，不抛', async () => {
    const { canvas, ids } = store(['支付成功']);
    const broken: EmbeddingProvider = {
      async embed() {
        throw new Error('502 bad gateway');
      },
    };
    const hits = await createHybridRetriever({ embedder: broken }).search('支付', canvas);
    expect(hits.map((hit) => hit.id)).toEqual([ids[0]]);
  });

  it('完全不相关时什么都不返回（别把整张画布当弱相关）', async () => {
    const { canvas } = store(['支付成功']);
    const hits = await createHybridRetriever({ embedder: fakeEmbedder() }).search('天气怎么样', canvas);
    expect(hits).toEqual([]);
  });

  it('同分按 id 排，稳定可复现', async () => {
    const { canvas, ids } = store(['节点', '节点']);
    const hits = await createHybridRetriever().search('节点', canvas, 5);
    expect(hits.map((hit) => hit.id)).toEqual([...ids].sort());
  });

  it('limit 生效，空画布不炸', async () => {
    const { canvas } = store(['节点', '节点', '节点']);
    expect(await createHybridRetriever().search('节点', canvas, 2)).toHaveLength(2);
    expect(await createHybridRetriever().search('节点', createCanvasStore())).toEqual([]);
  });
});
describe('中止 · 喊停就真停，不要拿关键词结果接着跑', () => {
  it('向量那一路被信号中止时，search 抛出去而不是退回关键词', async () => {
    const { canvas } = store(['支付', '结束']);
    const controller = new AbortController();
    const embedder: EmbeddingProvider = {
      async embed(_texts, signal) {
        if (signal?.aborted === true) {
          const error = new Error('向量检索被中止了');
          error.name = 'AbortError';
          throw error;
        }
        return _texts.map(() => [1, 0]);
      },
    };
    const retriever = createHybridRetriever({ embedder });
    controller.abort();
    await expect(retriever.search('付款', canvas, 5, controller.signal)).rejects.toThrow('向量检索被中止了');
  });

  it('没传信号时照旧工作', async () => {
    const { canvas, ids } = store(['支付', '结束']);
    const retriever = createHybridRetriever({ embedder: fakeEmbedder() });
    const hits = await retriever.search('付款', canvas, 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.id).toBe(ids[0]);
  });
});
