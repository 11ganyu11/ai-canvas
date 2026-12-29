import { describe, expect, it } from 'vitest';

import { factsFrom, mockSuggestions, nextSuggestionSeed, pickSuggestions, SUGGESTION_POOL, type SuggestionFacts } from './suggestions';

function facts(over: Partial<SuggestionFacts> = {}): SuggestionFacts {
  return {
    seed: 1,
    elementCount: 7,
    connectorCount: 2,
    countsByType: { text: 1, shape: 3, note: 1, connector: 2 },
    findingKinds: [],
    historyCount: 5,
    selectionCount: 0,
    ...over,
  };
}

describe('pickSuggestions · 每次都换一批', () => {
  it('同一个种子给同样的结果 —— 可复现，StrictMode 双渲染不会闪', () => {
    expect(pickSuggestions(facts({ seed: 7 }))).toEqual(pickSuggestions(facts({ seed: 7 })));
  });

  it('换种子会换内容 —— 这就是「每次打开都不一样」', () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 12; seed += 1) seen.add(pickSuggestions(facts({ seed })).join('|'));
    expect(seen.size).toBeGreaterThan(3);
  });

  it('一次给四条，不多不少', () => {
    expect(pickSuggestions(facts())).toHaveLength(4);
    expect(pickSuggestions(facts(), 3)).toHaveLength(3);
  });

  it('不会出现重复句子', () => {
    for (let seed = 0; seed < 20; seed += 1) {
      const list = pickSuggestions(facts({ seed }));
      expect(new Set(list).size).toBe(list.length);
    }
  });

  it('同类不会占满四个位置 —— 四条「画图」像清单不像建议', () => {
    for (let seed = 0; seed < 20; seed += 1) {
      const list = pickSuggestions(facts({ seed, elementCount: 0, connectorCount: 0 }));
      const drawCount = list.filter((text) => text.startsWith('画')).length;
      expect(drawCount).toBeLessThanOrEqual(2);
    }
  });
});

describe('pickSuggestions · 跟着画布现在的样子变', () => {
  it('演示模式的首屏建议遵守指南和空画布限制', () => {
    expect(mockSuggestions(facts(), true).join('')).not.toMatch(/布局|合并|导出/);
    expect(mockSuggestions(facts({ elementCount: 0 }), false).join('')).not.toMatch(/布局|回顾|体检/);
    expect(mockSuggestions(facts(), false)).toContain('整理一下画布布局');
  });

  it('空画布不会让你去整理一张白纸', () => {
    const list = pickSuggestions(facts({ elementCount: 0, connectorCount: 0, countsByType: {}, historyCount: 0 }));
    expect(list.join('')).not.toMatch(/整理|重叠|合并|导出/);
    expect(list.some((text) => text.startsWith('画'))).toBe(true);
  });

  it('有重复内容时会出现「合并掉」', () => {
    const list = pickSuggestions(facts({ findingKinds: ['duplicate'], seed: 3 }), 4);
    expect(list.some((text) => text.includes('合并'))).toBe(true);
  });

  it('有孤立节点时会出现「接上」', () => {
    const list = pickSuggestions(facts({ findingKinds: ['isolated'], seed: 5 }), 4);
    expect(list.some((text) => text.includes('接上'))).toBe(true);
  });

  it('没有历史就不提「总结历史」', () => {
    for (let seed = 0; seed < 15; seed += 1) {
      const list = pickSuggestions(facts({ historyCount: 0, seed }));
      expect(list.join('')).not.toContain('历史');
    }
  });

  it('选中了两块以上才推「套上样式」', () => {
    const withSelection = pickSuggestions(facts({ selectionCount: 3, seed: 9 }), 4);
    expect(withSelection.join('')).toContain('面板');
    const without = pickSuggestions(facts({ selectionCount: 0, seed: 9 }), 4);
    expect(without.join('')).not.toContain('面板');
  });

  it('一条连线都没有时才提「还没连起来」', () => {
    const list = pickSuggestions(facts({ connectorCount: 0, seed: 2 }), 4);
    expect(list.join('')).toContain('没连起来');
  });
});

describe('factsFrom · 把画布现状翻成事实', () => {
  it('按类型数元素，连线和别的分开数', () => {
    const result = factsFrom({
      seed: 1,
      elements: [{ type: 'text' }, { type: 'shape' }, { type: 'shape' }, { type: 'connector' }],
      connectorCount: 1,
      findingKinds: ['isolated'],
      historyCount: 3,
      selectionCount: 2,
      title: '用户登录流程',
    });
    expect(result.elementCount).toBe(4);
    expect(result.countsByType).toEqual({ text: 1, shape: 2, connector: 1 });
    expect(result.findingKinds).toEqual(['isolated']);
    expect(result.title).toBe('用户登录流程');
  });
});

describe('建议池本身', () => {
  it('每条建议都是能直接发出去的一句话（不是占位符）', () => {
    for (const item of SUGGESTION_POOL) {
      expect(item.text.length).toBeGreaterThan(6);
      expect(item.text).not.toMatch(/TODO|xxx|\{|\}/);
    }
  });

  it('句子不重复 —— 两条一样的会让「换一批」看着没换', () => {
    const texts = SUGGESTION_POOL.map((item) => item.text);
    expect(new Set(texts).size).toBe(texts.length);
  });
});
describe('nextSuggestionSeed · 换一批的新种子', () => {
  it('一定和上一批不同', () => {
    for (let previous = 0; previous < 50; previous += 1) {
      expect(nextSuggestionSeed(previous, 1_700_000_000_000)).not.toBe(previous);
    }
  });

  it('同一毫秒连点两次也能分开（用户会连点）', () => {
    const now = 1_700_000_000_000;
    const first = nextSuggestionSeed(7, now);
    const second = nextSuggestionSeed(first, now);
    expect(second).not.toBe(first);
  });

  it('永远是安全的非负整数', () => {
    for (const now of [0, 1_700_000_000_000, Number.MAX_SAFE_INTEGER]) {
      const seed = nextSuggestionSeed(999_999, now);
      expect(Number.isSafeInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
    }
  });
});
