import { describe, expect, it, vi } from 'vitest';

import { describeFactsForModel, parseSuggestions, requestSuggestions, type SuggestionRequestFacts } from './ai-suggestions';
import { DEFAULT_MODEL_CONFIG, type ModelConfig } from './model-config';

function facts(over: Partial<SuggestionRequestFacts> = {}): SuggestionRequestFacts {
  return {
    seed: 3,
    elementCount: 7,
    connectorCount: 2,
    countsByType: { text: 1, shape: 3, note: 1, connector: 2 },
    findingKinds: ['duplicate'],
    historyCount: 4,
    selectionCount: 0,
    ...over,
  };
}

const real: ModelConfig = {
  ...DEFAULT_MODEL_CONFIG,
  useMock: false,
  apiKey: 'sk-test',
};

function reply(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('parseSuggestions · 从模型嘴里抠出几句话', () => {
  it('标准 JSON 数组', () => {
    expect(parseSuggestions('["画一张登录流程图","把重叠的排开","加个大标题","导出成 SVG"]')).toEqual([
      '画一张登录流程图',
      '把重叠的排开',
      '加个大标题',
      '导出成 SVG',
    ]);
  });

  it('包在 ```json 里也认', () => {
    expect(parseSuggestions('```json\n["画一张登录流程图","把重叠的排开"]\n```')).toEqual([
      '画一张登录流程图',
      '把重叠的排开',
    ]);
  });

  it('JSON 写坏了还能按行捡', () => {
    expect(parseSuggestions('1. 画一张登录流程图\n2. 把重叠的东西排开\n- 加个大标题')).toEqual([
      '画一张登录流程图',
      '把重叠的东西排开',
      '加个大标题',
    ]);
  });

  it('去掉引号和编号，但保留句子里本来有的书名号', () => {
    expect(parseSuggestions('["给「凭证有效？」补一条否分支"]')).toEqual(['给「凭证有效？」补一条否分支']);
  });

  it('太短的是「好的」，太长的是解释，都不要', () => {
    expect(parseSuggestions('["好的","画一张登录流程图"]')).toEqual(['画一张登录流程图']);
    expect(parseSuggestions(`["${'这'.repeat(80)}"]`)).toEqual([]);
  });

  it('去重、最多四条', () => {
    const many = JSON.stringify(['画一张登录流程图', '画一张登录流程图', '整理画布', '加个标题', '导出 SVG', '总结历史']);
    expect(parseSuggestions(many)).toHaveLength(4);
    expect(parseSuggestions(many)[1]).toBe('整理画布');
  });

  it('空回答和纯废话给空数组', () => {
    expect(parseSuggestions('')).toEqual([]);
    expect(parseSuggestions('我觉得你需要先画点东西。')).toEqual([]);
  });
});

describe('describeFactsForModel · 把画布现状说成人话', () => {
  it('带上数量、构成和体检结论', () => {
    const text = describeFactsForModel(facts({ title: '用户登录流程' }));
    expect(text).toContain('用户登录流程');
    expect(text).toContain('元素数量：7');
    expect(text).toContain('形状 3');
    expect(text).toContain('有内容重复的元素');
  });

  it('空画布明说空，不罗列零', () => {
    const text = describeFactsForModel(facts({ elementCount: 0, connectorCount: 0, countsByType: {}, findingKinds: [], historyCount: 0 }));
    expect(text).toContain('画布是空的');
    expect(text).toContain('（没有）');
  });

  it('一条连线都没有要指出来', () => {
    expect(describeFactsForModel(facts({ connectorCount: 0 }))).toContain('一条连线都还没有');
  });

  it('没有体检问题时也说一声，别让模型瞎猜', () => {
    expect(describeFactsForModel(facts({ findingKinds: [] }))).toContain('没什么问题');
  });
});

describe('requestSuggestions · 能联网就问 AI，不能就本地', () => {
  it('Mock 模式：不发请求', async () => {
    const fetchImpl = vi.fn();
    const result = await requestSuggestions({ config: { ...DEFAULT_MODEL_CONFIG, useMock: true }, facts: facts(), fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.source).toBe('local');
    expect(result.items).toHaveLength(4);
  });

  it('没填 key：也不发请求，本地给四条', async () => {
    const fetchImpl = vi.fn();
    const result = await requestSuggestions({ config: { ...real, apiKey: '  ' }, facts: facts(), fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.items).toHaveLength(4);
  });

  it('模型给了就用模型的', async () => {
    const fetchImpl = vi.fn(async () => reply('["画一张登录流程图","把重叠的排开","给判断节点补否分支","导出成 SVG"]'));
    const result = await requestSuggestions({ config: real, facts: facts(), fetchImpl });
    expect(result.source).toBe('ai');
    expect(result.items[0]).toBe('画一张登录流程图');
  });

  it('请求参数：非流式、温度调高、带 key', async () => {
    const fetchImpl = vi.fn(async () => reply('["画一张登录流程图"]'));
    await requestSuggestions({ config: real, facts: facts(), fetchImpl });
    const call = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe('/llm/chat/completions');
    const body = JSON.parse(String(call[1].body)) as { stream: boolean; temperature: number; messages: unknown[] };
    expect(body.stream).toBe(false);
    expect(body.temperature).toBeGreaterThan(0.8);
    expect(body.messages).toHaveLength(2);
    expect((call[1].headers as Record<string, string>)['authorization']).toBe('Bearer sk-test');
  });

  it('401 就退回本地，不抛', async () => {
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 401 }));
    const result = await requestSuggestions({ config: real, facts: facts(), fetchImpl });
    expect(result.source).toBe('fallback');
    expect(result.items).toHaveLength(4);
  });

  it('模型返回一堆废话也退回本地', async () => {
    const fetchImpl = vi.fn(async () => reply('我觉得你可以先画点东西，然后再整理一下。'));
    const result = await requestSuggestions({ config: real, facts: facts(), fetchImpl });
    expect(result.source).toBe('fallback');
    expect(result.items).toHaveLength(4);
  });

  it('网络炸了也退回本地', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const result = await requestSuggestions({ config: real, facts: facts(), fetchImpl });
    expect(result.source).toBe('fallback');
  });

  it('模型只给两句时用它们打头，剩下的用本地池子补满', async () => {
    const fetchImpl = vi.fn(async () => reply('["画一张登录流程图","把重叠的排开"]'));
    const result = await requestSuggestions({ config: real, facts: facts(), fetchImpl });
    expect(result.source).toBe('ai');
    expect(result.items.slice(0, 2)).toEqual(['画一张登录流程图', '把重叠的排开']);
    expect(result.items).toHaveLength(4);
    expect(new Set(result.items).size).toBe(4);
  });
});
describe('parseSuggestions · 模型爱自言自语，得把废话滤掉', () => {
  it('带冒号的检查过程不算建议', () => {
    expect(parseSuggestions('检查每句长度：\n删掉重复的形状只留一份 = 15，OK。\n给流程加标题')).toEqual(['给流程加标题']);
  });

  it('自检行整批扔掉后为空就返回空数组（调用方退回本地）', () => {
    expect(parseSuggestions('检查一下：\n四句都符合要求，OK。')).toEqual([]);
  });

  it('带等号和字数的行不要', () => {
    expect(parseSuggestions('画一张登录流程图 = 9 字\n整理画布')).toEqual(['整理画布']);
  });
});

describe('parseSuggestions · 写坏的 JSON 别把碎片漏到按钮上', () => {
  it('截断的数组：行首的 `["` 要削掉', () => {
    expect(parseSuggestions('["给步骤连上线","删掉重复的形状","在箭头上标注分支')).toEqual([
      '给步骤连上线',
      '删掉重复的形状',
      '在箭头上标注分支',
    ]);
  });

  it('行尾多了逗号和引号也削掉', () => {
    expect(parseSuggestions('["整理画布"],\n"导出图片",')).toEqual(['整理画布', '导出图片']);
  });
});
