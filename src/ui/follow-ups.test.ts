import { describe, expect, it } from 'vitest';

import { FOLLOW_UP_CANDIDATES, MAX_FOLLOW_UPS, suggestFollowUps, toolNamesOf } from './follow-ups';

const base = {
  toolNames: [] as string[],
  changeCount: 0,
  addedCount: 0,
  elementCount: 4,
  connectorCount: 2,
  findingCount: 0,
};

describe('suggestFollowUps · 干完活给下一步', () => {
  it('演示模式只在缺少分支时推荐补分支，指南和已整理画布不再推荐整理', () => {
    const facts = { ...base, useMock: true, toolNames: ['create_elements'], changeCount: 1 };
    expect(suggestFollowUps({ ...facts, missingBranch: true })[0]).toBe(FOLLOW_UP_CANDIDATES.branches);
    const after = suggestFollowUps({ ...facts, missingBranch: false });
    expect(after).not.toContain(FOLLOW_UP_CANDIDATES.branches);
    expect(after).toContain(FOLLOW_UP_CANDIDATES.tidy);
    expect(suggestFollowUps({ ...facts, guide: true })).not.toContain(FOLLOW_UP_CANDIDATES.tidy);
    expect(suggestFollowUps({ ...facts, toolNames: ['tidy_canvas'] })).not.toContain(FOLLOW_UP_CANDIDATES.tidy);
    expect(suggestFollowUps({ ...facts, elementCount: 0 }).join('')).not.toMatch(/整理|导出|合并|补上/);
  });

  it('最多三条 —— 多了又变成选择题', () => {
    expect(suggestFollowUps(base).length).toBeLessThanOrEqual(MAX_FOLLOW_UPS);
    expect(
      suggestFollowUps({ ...base, toolNames: ['create_elements', 'review_canvas', 'arrange_elements'], changeCount: 3, findingCount: 2 })
        .length,
    ).toBe(MAX_FOLLOW_UPS);
  });

  it('什么都给的时候也不返回空 —— 静默结束最伤', () => {
    expect(suggestFollowUps({ ...base, elementCount: 0, connectorCount: 0 }).length).toBeGreaterThan(0);
  });

  it('刚画完图，第一条是补分支 —— 流程图最常见的缺憾', () => {
    const out = suggestFollowUps({ ...base, toolNames: ['create_elements', 'connect_elements'], changeCount: 2 });
    expect(out[0]).toBe(FOLLOW_UP_CANDIDATES.branches);
  });

  it('刚整理过，第一条不是「再整理一次」', () => {
    const out = suggestFollowUps({ ...base, toolNames: ['arrange_elements'], changeCount: 1 });
    expect(out[0]).not.toBe(FOLLOW_UP_CANDIDATES.tidy);
    expect(out).toContain(FOLLOW_UP_CANDIDATES.branches);
  });

  it('体检报了问题，第一条是「那你改吧」', () => {
    const out = suggestFollowUps({ ...base, toolNames: ['review_canvas'], findingCount: 3 });
    expect(out[0]).toBe(FOLLOW_UP_CANDIDATES.apply);
  });

  it('体检没问题就不提「合并重复内容」', () => {
    const out = suggestFollowUps({ ...base, toolNames: ['review_canvas'], findingCount: 0 });
    expect(out).not.toContain(FOLLOW_UP_CANDIDATES.merge);
  });

  it('只查没改时，给「按这个思路改」而不是「导出」', () => {
    const out = suggestFollowUps({ ...base, toolNames: ['search_elements'], changeCount: 0 });
    expect(out).toContain(FOLLOW_UP_CANDIDATES.apply);
    expect(out).not.toContain(FOLLOW_UP_CANDIDATES.export);
  });

  it('总结过历史之后，给「导出」这类收尾动作', () => {
    const out = suggestFollowUps({ ...base, toolNames: ['summarize_history'], changeCount: 1 });
    expect(out).toContain(FOLLOW_UP_CANDIDATES.export);
  });

  it('一条连线都没有的画布，提醒「还没连起来」', () => {
    const out = suggestFollowUps({ ...base, connectorCount: 0, elementCount: 6 });
    expect(out).toContain(FOLLOW_UP_CANDIDATES.isolate);
  });

  it('确实改过才提导出 —— 什么都没改，导出来还是原来那张', () => {
    expect(suggestFollowUps({ ...base, changeCount: 0 })).not.toContain(FOLLOW_UP_CANDIDATES.export);
    expect(suggestFollowUps({ ...base, changeCount: 0, toolNames: ['create_elements'] })).not.toContain(
      FOLLOW_UP_CANDIDATES.export,
    );
  });

  it('不重复：同一个建议不会出现两次', () => {
    const out = suggestFollowUps({
      ...base,
      toolNames: ['create_elements', 'arrange_elements', 'review_canvas', 'search_elements'],
      changeCount: 2,
      findingCount: 1,
    });
    expect(new Set(out).size).toBe(out.length);
  });

  it('同样的输入永远同样的输出 —— 建议乱跳会让人以为画布变了', () => {
    const facts = { ...base, toolNames: ['create_elements'], changeCount: 1 };
    expect(suggestFollowUps(facts)).toEqual(suggestFollowUps(facts));
  });

  it('每条都像一句能直接发出去的话（不短、不带问号、不带省略号）', () => {
    for (const text of Object.values(FOLLOW_UP_CANDIDATES)) {
      expect(text.length).toBeGreaterThan(6);
      expect(text).not.toMatch(/[?？]/);
      expect(text).not.toMatch(/\.\.\.|…/);
    }
  });

  it('多条工具调用按次数累加', () => {
    const one = suggestFollowUps({ ...base, toolNames: ['create_elements'], changeCount: 1 });
    const three = suggestFollowUps({
      ...base,
      toolNames: ['create_elements', 'create_elements', 'create_elements'],
      changeCount: 3,
    });
    expect(three[0]).toBe(one[0]);
  });
});

describe('toolNamesOf', () => {
  it('把调用列表拍成名字列表', () => {
    expect(toolNamesOf([{ name: 'create_elements' }, { name: 'search_elements' }])).toEqual([
      'create_elements',
      'search_elements',
    ]);
  });

  it('空列表给空数组', () => {
    expect(toolNamesOf([])).toEqual([]);
  });
});
