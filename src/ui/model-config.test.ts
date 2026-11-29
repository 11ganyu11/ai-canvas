import { describe, expect, it } from 'vitest';
import type { AgentRunInput, CanvasContext } from '../agent/protocol';
import {
  DEFAULT_MODEL_CONFIG,
  MODEL_STORAGE_KEY,
  createRuntimeFor,
  createSwitchableRuntime,
  normalizeModelConfig,
  probeChatModel,
  type ModelConfig,
} from './model-config';

const FIELDS = ['useMock', 'baseUrl', 'apiKey', 'model', 'temperature'];

/** 空画布的上下文。createSwitchableRuntime 的用例里只有「没配 key」那条会走到 run，
 *  而它在碰 context 之前就返回了 —— 这里只要有形状就行。 */
const EMPTY_CONTEXT: CanvasContext = {
  summary: {
    canvasId: 'c1',
    title: '空画布',
    elementCount: 0,
    countsByType: { text: 0, shape: 0, note: 0, connector: 0 },
    selectedCount: 0,
    viewport: { x: 0, y: 0, zoom: 1 },
    contentBounds: null,
    textDigest: '',
    truncated: false,
    droppedCount: 0,
  },
  selected: { ids: [], elements: [], internalConnectors: [] },
  nearby: { anchorIds: [], items: [] },
  tree: { roots: [], hasCycle: false },
  budget: {
    maxElements: 0,
    maxChars: 0,
    usedElements: 0,
    usedChars: 0,
    droppedElements: 0,
    strategy: [],
  },
};

const INPUT: AgentRunInput = {
  messages: [{ role: 'user', content: '你好' }],
  context: EMPTY_CONTEXT,
  tools: [],
  mode: 'auto_with_rollback',
};

const REAL = (model: string): ModelConfig => ({
  useMock: false,
  baseUrl: '/llm',
  apiKey: 'sk-test',
  model,
  temperature: 0.2,
});

describe('normalizeModelConfig', () => {
  it('没存过（null）时给默认值', () => {
    expect(normalizeModelConfig(null)).toEqual(DEFAULT_MODEL_CONFIG);
  });

  it('存的是一堆垃圾时也回落到默认值', () => {
    expect(normalizeModelConfig('hello')).toEqual(DEFAULT_MODEL_CONFIG);
    expect(normalizeModelConfig(42)).toEqual(DEFAULT_MODEL_CONFIG);
    expect(normalizeModelConfig([])).toEqual(DEFAULT_MODEL_CONFIG);
  });

  it('空对象只补齐缺的字段', () => {
    expect(normalizeModelConfig({})).toEqual(DEFAULT_MODEL_CONFIG);
  });

  it('完整的配置原样通过', () => {
    const config = {
      useMock: false,
      baseUrl: '/llm',
      apiKey: 'sk-x',
      model: 'glm-5',
      temperature: 0.7,
    };
    expect(normalizeModelConfig(config)).toEqual(config);
  });

  it('useMock 不是布尔值时用默认值', () => {
    expect(normalizeModelConfig({ useMock: 'yes' }).useMock).toBe(DEFAULT_MODEL_CONFIG.useMock);
  });

  it('baseUrl 是空串时用默认值（空串会拼出 /chat/completions 打到 dev server 上）', () => {
    expect(normalizeModelConfig({ baseUrl: '' }).baseUrl).toBe(DEFAULT_MODEL_CONFIG.baseUrl);
    expect(normalizeModelConfig({ baseUrl: '   ' }).baseUrl).toBe(DEFAULT_MODEL_CONFIG.baseUrl);
  });

  it('model 是空串时用默认值', () => {
    expect(normalizeModelConfig({ model: '  ' }).model).toBe(DEFAULT_MODEL_CONFIG.model);
  });

  it('apiKey 不是字符串时当没填', () => {
    expect(normalizeModelConfig({ apiKey: 12345 }).apiKey).toBe('');
  });

  it('temperature 是 NaN / Infinity 时用默认值', () => {
    expect(normalizeModelConfig({ temperature: Number.NaN }).temperature).toBe(
      DEFAULT_MODEL_CONFIG.temperature,
    );
    expect(normalizeModelConfig({ temperature: Number.POSITIVE_INFINITY }).temperature).toBe(
      DEFAULT_MODEL_CONFIG.temperature,
    );
    expect(normalizeModelConfig({ temperature: '0.5' }).temperature).toBe(
      DEFAULT_MODEL_CONFIG.temperature,
    );
  });

  it('多余字段被丢掉，不会一路带到 runtime 里', () => {
    const result = normalizeModelConfig({ model: 'glm-5', 偷偷塞进来的: true, apiKey: 'k' });
    expect(Object.keys(result).sort()).toEqual([...FIELDS].sort());
  });
});

describe('createRuntimeFor', () => {
  it('选 Mock 时给 Mock Runtime', () => {
    const runtime = createRuntimeFor({ ...DEFAULT_MODEL_CONFIG, useMock: true });
    expect(runtime.kind).toBe('mock');
  });

  it('选真模型时给真的 Runtime，名字里带上模型名', () => {
    const runtime = createRuntimeFor({
      useMock: false,
      baseUrl: '/llm',
      apiKey: 'sk-test',
      model: 'glm-5',
      temperature: 0.2,
    });
    expect(runtime.kind).toBe('real');
    expect(runtime.displayName).toContain('glm-5');
  });

  it('baseUrl 是 /llm 时原样保留，走本地代理', () => {
    const runtime = createRuntimeFor({
      useMock: false,
      baseUrl: '/llm',
      apiKey: 'sk-test',
      model: 'glm-5',
      temperature: 0.2,
    });
    expect(runtime.kind).toBe('real');
  });

  it('选了真模型但还没填 key，也要能造出 Runtime（错误留到真正发请求时报）', () => {
    // 构造函数里抛异常的话，用户一点「真模型」整个界面就白了 —— 错要错在对话里。
    expect(() =>
      createRuntimeFor({
        useMock: false,
        baseUrl: '/llm',
        apiKey: '',
        model: 'glm-5',
        temperature: 0.2,
      }),
    ).not.toThrow();
  });
});

describe('MODEL_STORAGE_KEY', () => {
  it('带版本号，以后改结构不会读到旧格式', () => {
    expect(MODEL_STORAGE_KEY).toMatch(/\.v\d+$/u);
  });
});

describe('createSwitchableRuntime', () => {
  it('refresh 之前元数据来自旧 Runtime，refresh 之后来自新的', () => {
    let config = REAL('glm-5');
    const runtime = createSwitchableRuntime(() => config);
    expect(runtime.displayName).toContain('glm-5');

    config = REAL('kimi-k2.6');
    expect(runtime.displayName).toContain('glm-5'); // 还没 refresh，保持不变
    runtime.refresh();
    expect(runtime.displayName).toContain('kimi-k2.6');
  });

  it('真模型能切回 Mock', () => {
    let config = REAL('glm-5');
    const runtime = createSwitchableRuntime(() => config);
    expect(runtime.kind).toBe('real');

    config = { ...DEFAULT_MODEL_CONFIG, useMock: true };
    runtime.refresh();
    expect(runtime.kind).toBe('mock');
  });

  it('每次 refresh 重新造一个，没 refresh 就不造', () => {
    let calls = 0;
    const runtime = createSwitchableRuntime(() => {
      calls += 1;
      return DEFAULT_MODEL_CONFIG;
    });
    expect(calls).toBe(1);
    runtime.refresh();
    runtime.refresh();
    expect(calls).toBe(3);
  });

  it('切换后 run 真的走新 Runtime，而不是转发给切换前那个', async () => {
    // 用「没填 key 会报 NO_API_KEY」来分辨：Mock 永远不会报这个错。
    let config: ModelConfig = { ...DEFAULT_MODEL_CONFIG, useMock: true };
    const runtime = createSwitchableRuntime(() => config);

    config = { ...REAL('glm-5'), apiKey: '' };
    runtime.refresh();

    const types: string[] = [];
    let code = '';
    for await (const event of runtime.run(INPUT)) {
      types.push(event.type);
      if (event.type === 'error') code = event.error.code;
    }

    expect(types).toContain('error');
    expect(code).toBe('NO_API_KEY');
  });
});

describe('probeChatModel · 「试一下」把 key / 端点 / 模型分开说清楚', () => {
  const respond = (body: unknown, status = 200): typeof fetch =>
    (async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

  it('200 且模型在列表里 → 连上了，并把真实模型清单带回来', async () => {
    const result = await probeChatModel(REAL('deepseek-v4.1-flash'), {
      fetchImpl: respond({ object: 'list', data: [{ id: 'deepseek-v4.1-flash' }] }),
    });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('deepseek-v4.1-flash');
    expect(result.models).toEqual(['deepseek-v4.1-flash']);
  });

  it('401 → 说 key 无效（而不是误判成端点）', async () => {
    const result = await probeChatModel(REAL('deepseek-v4.1-flash'), {
      fetchImpl: respond({ error: { message: 'invalid key' } }, 401),
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('API Key');
  });

  it('404 → 说端点不对', async () => {
    const result = await probeChatModel(REAL('deepseek-v4.1-flash'), {
      fetchImpl: respond({ error: { message: 'not found' } }, 404),
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('端点');
  });

  it('端点通了但模型已下线 → 点出模型名，同时带回真实清单供改选', async () => {
    const result = await probeChatModel(REAL('deepseek-v4-flash'), {
      fetchImpl: respond({ object: 'list', data: [{ id: 'deepseek-v4.1-flash' }] }),
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('deepseek-v4-flash');
    expect(result.models).toEqual(['deepseek-v4.1-flash']);
  });

  it('没填 key 时不发请求', async () => {
    let calls = 0;
    const result = await probeChatModel({ ...REAL('deepseek-v4.1-flash'), apiKey: '' }, {
      fetchImpl: (async () => {
        calls += 1;
        return new Response('{}');
      }) as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(calls).toBe(0);
  });

  it('网络错误 → 说连不上', async () => {
    const result = await probeChatModel(REAL('deepseek-v4.1-flash'), {
      fetchImpl: (async () => {
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('连不上');
  });
});
