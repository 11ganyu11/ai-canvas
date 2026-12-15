import { describe, expect, it } from 'vitest';
import { createCanvasStore } from '../canvas/store';
import { CANVAS_SCHEMA_VERSION, type CanvasDoc, type CanvasElement, type CanvasStoreApi } from '../types/canvas';
import type { ModelConfig } from './model-config';
import {
  DEFAULT_EMBEDDING_SETTINGS,
  createRetrieverFor,
  describeEmbedding,
  embeddingReady,
  normalizeEmbeddingSettings,
  probeEmbedding,
  type EmbeddingSettings,
} from './retrieval-config';

const TS = '2026-01-01T00:00:00.000Z';

const REAL: ModelConfig = {
  useMock: false,
  baseUrl: '/llm',
  apiKey: 'sk-test',
  model: 'deepseek-v4.1-flash',
  temperature: 0.2,
};

function text(id: string, body: string, x = 0, y = 0): CanvasElement {
  return {
    id,
    type: 'text',
    x,
    y,
    width: 160,
    height: 40,
    rotation: 0,
    text: body,
    z: 1,
    style: {},
    meta: { createdAt: TS, updatedAt: TS },
  };
}

function storeOf(elements: CanvasElement[]): CanvasStoreApi {
  const doc: CanvasDoc = {
    schemaVersion: CANVAS_SCHEMA_VERSION,
    id: 'doc-semantic',
    title: '语义检索测试',
    elements,
    viewport: { x: 0, y: 0, zoom: 1 },
    updatedAt: TS,
  };
  return createCanvasStore({ doc });
}

const ON: EmbeddingSettings = { enabled: true, model: 'qwen3.7-text-embedding-flash' };

/** 按文字查表给向量 —— 不查表的一律 [0,0]（余弦恒为 0，等于「不相关」）。 */
function vectorSource(table: Record<string, number[]>): typeof fetch {
  return (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { input: string[] };
    const data = body.input.map((input, index) => ({ index, embedding: table[input] ?? [0, 0] }));
    return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

describe('normalizeEmbeddingSettings · 配置能容错', () => {
  it('没存过就是默认值（默认关着）', () => {
    expect(normalizeEmbeddingSettings(null)).toEqual(DEFAULT_EMBEDDING_SETTINGS);
    expect(DEFAULT_EMBEDDING_SETTINGS.enabled).toBe(false);
  });

  it('类型不对的字段各回各家', () => {
    expect(normalizeEmbeddingSettings({ enabled: 'yes', model: 42 })).toEqual(DEFAULT_EMBEDDING_SETTINGS);
    expect(normalizeEmbeddingSettings({ enabled: true, model: '  m  ' })).toEqual({ enabled: true, model: 'm' });
  });
});

describe('embeddingReady / describeEmbedding · 开没开要说人话', () => {
  it('三个条件缺一不可', () => {
    expect(embeddingReady(REAL, ON)).toBe(true);
    expect(embeddingReady({ ...REAL, useMock: true }, ON)).toBe(false);
    expect(embeddingReady({ ...REAL, apiKey: '  ' }, ON)).toBe(false);
    expect(embeddingReady(REAL, { ...ON, enabled: false })).toBe(false);
  });

  it('没生效时说清楚卡在哪一步', () => {
    expect(describeEmbedding(REAL, { ...ON, enabled: false })).toContain('关闭');
    expect(describeEmbedding({ ...REAL, useMock: true }, ON)).toContain('Mock');
    expect(describeEmbedding({ ...REAL, apiKey: '' }, ON)).toContain('API Key');
    expect(describeEmbedding(REAL, ON)).toContain('qwen3.7-text-embedding-flash');
  });
});

describe('createRetrieverFor · 关键词、同义词、向量三档', () => {
  it('没开向量时也能靠同义词查到（画布写「支付」，用户说「付款」）', async () => {
    const store = storeOf([text('t1', '支付失败')]);
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      throw new Error('不该发请求');
    }) as unknown as typeof fetch;

    const retriever = createRetrieverFor(() => ({ model: REAL, embedding: DEFAULT_EMBEDDING_SETTINGS }), { fetchImpl });
    const hits = await retriever.search('付款那个框', store);

    expect(hits.map((hit) => hit.id)).toContain('t1');
    expect(calls).toBe(0);
  });

  it('打开向量后，字面完全不像的也能查到（「账号进不去」对上「登录失败」）', async () => {
    const store = storeOf([text('e1', '登录失败'), text('e2', '颜色说明')]);
    const fetchImpl = vectorSource({
      '登录失败 e1': [1, 0.05],
      '颜色说明 e2': [0, 1],
      账号进不去: [1, 0],
    });
    const retriever = createRetrieverFor(() => ({ model: REAL, embedding: ON }), { fetchImpl });

    const hits = await retriever.search('账号进不去', store);

    // 只有语义上对得上的那条；「颜色说明」余弦低于门槛，不该混进来。
    expect(hits.map((hit) => hit.id)).toEqual(['e1']);
    expect(retriever.kind).toBe('hybrid');
  });

  it('向量服务挂了就退回关键词，不把检索整个搞挂', async () => {
    const store = storeOf([text('t1', '支付失败')]);
    const fetchImpl = (async () => new Response('boom', { status: 500 })) as unknown as typeof fetch;
    const retriever = createRetrieverFor(() => ({ model: REAL, embedding: ON }), { fetchImpl });

    const hits = await retriever.search('支付', store);
    expect(hits.map((hit) => hit.id)).toContain('t1');
  });

  it('设置里一开一关立刻生效，不用重建会话', async () => {
    const store = storeOf([text('e1', '登录失败')]);
    let embedding = DEFAULT_EMBEDDING_SETTINGS;
    let calls = 0;
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      calls += 1;
      return vectorSource({ '登录失败 e1': [1, 0], 账号进不去: [1, 0] })(url as string, init);
    }) as unknown as typeof fetch;
    const retriever = createRetrieverFor(() => ({ model: REAL, embedding }), { fetchImpl });

    expect((await retriever.search('账号进不去', store)).map((hit) => hit.id)).toEqual([]);
    expect(calls).toBe(0);

    embedding = ON;
    expect((await retriever.search('账号进不去', store)).map((hit) => hit.id)).toEqual(['e1']);
    expect(calls).toBe(1);

    // 关掉开关后必须立刻失效，不能继续命中旧缓存发向量请求。
    embedding = { ...ON, enabled: false };
    expect((await retriever.search('账号进不去', store)).map((hit) => hit.id)).toEqual([]);
    expect(calls).toBe(1);
  });

  it('透传 AbortSignal：已中止时不再继续检索或回退关键词', async () => {
    const store = storeOf([text('e1', '登录失败')]);
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      if (init?.signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    const retriever = createRetrieverFor(() => ({ model: REAL, embedding: ON }), { fetchImpl });
    await expect(retriever.search('登录', store, 5, controller.signal)).rejects.toThrow();
  });
});

describe('probeEmbedding · 「试一下」按钮', () => {
  it('成功时报维度 —— 用户才知道真的连上了', async () => {
    const result = await probeEmbedding(REAL, ON, {
      fetchImpl: vectorSource({ 测试: [0.1, 0.2, 0.3] }),
    });
    expect(result).toEqual({ ok: true, dims: 3 });
  });

  it('没配好时不发请求，直接把原因说出来', async () => {
    let calls = 0;
    const result = await probeEmbedding(
      { ...REAL, apiKey: '' },
      ON,
      {
        fetchImpl: (async () => {
          calls += 1;
          return new Response('{}');
        }) as unknown as typeof fetch,
      },
    );
    expect(result.ok).toBe(false);
    expect(calls).toBe(0);
  });

  it('接口报错时把状态码带到界面上并给出人话提示', async () => {
    const result = await probeEmbedding(REAL, ON, {
      fetchImpl: (async () => new Response('model not found', { status: 404 })) as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.message).toContain('404');
      expect(result.message).toContain('/embeddings');
    }
  });

  it('配置独立向量网关与 Key 时可不依赖聊天网关直接使用', async () => {
    const custom: EmbeddingSettings = {
      enabled: true,
      model: 'text-embedding-3-small',
      baseUrl: 'https://embed.example.com/v1',
      apiKey: 'sk-embed',
    };
    expect(embeddingReady({ ...REAL, useMock: true, apiKey: '' }, custom)).toBe(true);
    let capturedUrl = '';
    const result = await probeEmbedding(
      { ...REAL, useMock: true, apiKey: '' },
      custom,
      {
        fetchImpl: (async (url: unknown) => {
          capturedUrl = String(url);
          return new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.2, 0.8] }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }) as unknown as typeof fetch,
      },
    );
    expect(result).toEqual({ ok: true, dims: 2 });
    expect(capturedUrl).toContain('/embeddings');
  });
});