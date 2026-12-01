import { describe, expect, it } from 'vitest';
import { createCachedEmbedder, createHttpEmbedder } from './embeddings';

const CONFIG = { baseUrl: '/llm', apiKey: 'sk-test', model: 'qwen3.7-text-embedding-flash' };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

interface RecordedCall {
  url: string;
  init: RequestInit;
}

/** 假的 fetch：记下每次请求，按 input 造出「一个词一个维度」的假向量。 */
function recorder(handler?: (body: { model: string; input: string[] }) => unknown): {
  calls: RecordedCall[];
  fetchImpl: typeof fetch;
} {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { model: string; input: string[] };
    calls.push({ url: String(url), init: init ?? {} });
    const payload =
      handler?.(body) ??
      jsonResponse({
        data: body.input.map((text, index) => ({ index, embedding: [text.length, index, 1] })),
      });
    return payload instanceof Response ? payload : jsonResponse(payload);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe('createHttpEmbedder · 把文字换成向量', () => {
  it('打到 baseUrl + /embeddings，带 Bearer，请求体是 OpenAI 格式', async () => {
    const { calls, fetchImpl } = recorder();
    const embedder = createHttpEmbedder(CONFIG, { fetchImpl });

    await embedder.embed(['登录']);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/llm/embeddings');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer sk-test');
    expect(headers['content-type']).toBe('application/json');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      model: 'qwen3.7-text-embedding-flash',
      input: ['登录'],
    });
  });

  it('baseUrl 结尾多一个斜杠也不会拼出双斜杠', async () => {
    const { calls, fetchImpl } = recorder();
    await createHttpEmbedder({ ...CONFIG, baseUrl: '/llm/' }, { fetchImpl }).embed(['a']);
    expect(calls[0]?.url).toBe('/llm/embeddings');
  });

  it('返回的 data 乱序时按 index 排回去 —— 否则向量和文字错位', async () => {
    const { fetchImpl } = recorder(() =>
      jsonResponse({
        data: [
          { index: 1, embedding: [3, 4] },
          { index: 0, embedding: [1, 2] },
        ],
      }),
    );

    const vectors = await createHttpEmbedder(CONFIG, { fetchImpl }).embed(['第一句', '第二句']);
    expect(vectors).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it('一次几十条文字会分批请求（网关吃不下整张画布）', async () => {
    const { calls, fetchImpl } = recorder();
    const texts = Array.from({ length: 25 }, (_, i) => `元素${i}`);

    const vectors = await createHttpEmbedder(CONFIG, { fetchImpl }).embed(texts);

    expect(vectors).toHaveLength(25);
    expect(calls.map((call) => (JSON.parse(String(call.init.body)) as { input: string[] }).input.length)).toEqual([
      10, 10, 5,
    ]);
  });

  it('空输入不发请求', async () => {
    const { calls, fetchImpl } = recorder();
    expect(await createHttpEmbedder(CONFIG, { fetchImpl }).embed([])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('接口报错时抛出带状态码的原因', async () => {
    const { fetchImpl } = recorder(() => new Response('{"error":{"message":"模型不存在"}}', { status: 404 }));
    await expect(createHttpEmbedder(CONFIG, { fetchImpl }).embed(['a'])).rejects.toThrow(/404/);
  });

  it('返回里没有 data、条数不对、值不是数字都要报错，不能悄悄给出错位的结果', async () => {
    const noData = recorder(() => jsonResponse({ ok: true }));
    await expect(createHttpEmbedder(CONFIG, { fetchImpl: noData.fetchImpl }).embed(['a'])).rejects.toThrow(/data/);

    const wrongCount = recorder(() => jsonResponse({ data: [{ index: 0, embedding: [1] }] }));
    await expect(createHttpEmbedder(CONFIG, { fetchImpl: wrongCount.fetchImpl }).embed(['a', 'b'])).rejects.toThrow(
      /期望 2 条/,
    );

    const nan = recorder(() => jsonResponse({ data: [{ index: 0, embedding: ['x'] }] }));
    await expect(createHttpEmbedder(CONFIG, { fetchImpl: nan.fetchImpl }).embed(['a'])).rejects.toThrow(/非有限/);
  });
});

describe('createCachedEmbedder · 画布没变就不该重复请求', () => {
  it('第二次问同一批文字，只请求新增的那条', async () => {
    const seen: string[][] = [];
    const inner = {
      async embed(texts: readonly string[]): Promise<number[][]> {
        seen.push([...texts]);
        return texts.map((text) => [text.length]);
      },
    };
    const embedder = createCachedEmbedder(inner);

    await embedder.embed(['支付', '登录']);
    const second = await embedder.embed(['支付', '登录', '退款']);

    expect(seen).toEqual([['支付', '登录'], ['退款']]);
    expect(second).toEqual([[2], [2], [2]]);
    expect(embedder.size).toBe(3);
  });

  it('同一批里重复的文字只算一次', async () => {
    const seen: string[][] = [];
    const embedder = createCachedEmbedder({
      async embed(texts) {
        seen.push([...texts]);
        return texts.map(() => [1]);
      },
    });

    const vectors = await embedder.embed(['同一个', '同一个']);
    expect(seen).toEqual([['同一个']]);
    expect(vectors).toEqual([[1], [1]]);
  });

  it('超过上限时丢掉最早用过的，缓存不会无限长', async () => {
    const embedder = createCachedEmbedder(
      { async embed(texts) { return texts.map(() => [1]); } },
      { maxEntries: 2 },
    );
    await embedder.embed(['a', 'b', 'c']);
    expect(embedder.size).toBe(2);
  });

  it('内层出错就往上抛 —— 静默返回空向量会让所有元素看起来一样', async () => {
    const embedder = createCachedEmbedder({
      async embed() {
        throw new Error('网关挂了');
      },
    });
    await expect(embedder.embed(['a'])).rejects.toThrow(/网关挂了/);
  });
});
describe('中止 · 用户点停止时不该还把这一批跑完', () => {
  it('signal 已经中止时一个请求都不发', async () => {
    let calls = 0;
    const embedder = createHttpEmbedder(
      { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' },
      {
        fetchImpl: async () => {
          calls += 1;
          return new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }), { status: 200 });
        },
      },
    );
    const controller = new AbortController();
    controller.abort();
    await expect(embedder.embed(['a'], controller.signal)).rejects.toThrow('向量检索被中止了');
    expect(calls).toBe(0);
  });

  it('跑到一半被中止：下一批不再发', async () => {
    const controller = new AbortController();
    let calls = 0;
    const embedder = createHttpEmbedder(
      { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' },
      {
        batchSize: 1,
        fetchImpl: async () => {
          calls += 1;
          controller.abort();
          return new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }), { status: 200 });
        },
      },
    );
    await expect(embedder.embed(['a', 'b'], controller.signal)).rejects.toThrow('向量检索被中止了');
    expect(calls).toBe(1);
  });
});
