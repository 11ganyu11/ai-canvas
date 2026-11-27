import { describe, expect, it } from 'vitest';
import {
  MAX_SKILLS,
  MAX_SKILL_CHARS,
  SKILL_LIBRARY,
  factsFromContext,
  renderSkills,
  selectSkills,
  type SkillCanvasFacts,
} from './skills';

const EMPTY: SkillCanvasFacts = {
  elementCount: 0,
  connectorCount: 0,
  selectedCount: 0,
  findingCount: 0,
};

function facts(over: Partial<SkillCanvasFacts> = {}): SkillCanvasFacts {
  return { ...EMPTY, ...over };
}

const ids = (skills: readonly { id: string }[]): string[] => skills.map((s) => s.id);

describe('技能库本身', () => {
  it('id 不重复 —— 重复的话界面上和提示词里会出现两份同名的东西', () => {
    const seen = new Set(SKILL_LIBRARY.map((s) => s.id));
    expect(seen.size).toBe(SKILL_LIBRARY.length);
  });

  it('每一份都有标题、一句话摘要和正文', () => {
    for (const skill of SKILL_LIBRARY) {
      expect(skill.title.length).toBeGreaterThan(0);
      expect(skill.summary.length).toBeGreaterThan(0);
      // 正文太短起不到作用，太长会把用户的要求挤掉。
      expect(skill.body.length).toBeGreaterThan(60);
      expect(skill.body.length).toBeLessThan(700);
    }
  });

  it('正文里不写 Markdown —— 它会原样显示给用户看', () => {
    for (const skill of SKILL_LIBRARY) {
      expect(skill.body).not.toContain('**');
      expect(skill.body).not.toContain('##');
    }
  });

  it('每一份都至少有一个触发条件，否则永远不会被选中', () => {
    for (const skill of SKILL_LIBRARY) {
      const keywords = skill.when.keywords ?? [];
      const signals = skill.when.signals ?? [];
      expect(keywords.length + signals.length).toBeGreaterThan(0);
    }
  });
});

describe('tidy 技能 · 说得出该用哪个工具', () => {
  it('正文点名 tidy_canvas，并说清只有局部才用 arrange', () => {
    const skill = SKILL_LIBRARY.find((item) => item.id === 'tidy');
    expect(skill).toBeDefined();
    expect(skill?.body).toContain('tidy_canvas');
    expect(skill?.body).toContain('arrange_elements');
  });
});

describe('factsFromContext · 画布现在是什么状态', () => {
  it('空画布', () => {
    expect(factsFromContext(facts())).toEqual(['empty-canvas']);
  });

  it('有连线说明在画流程', () => {
    expect(factsFromContext(facts({ elementCount: 5, connectorCount: 2 }))).toContain('has-connectors');
  });

  it('元素多到一定程度才算「乱」', () => {
    expect(factsFromContext(facts({ elementCount: 24 }))).not.toContain('crowded-canvas');
    expect(factsFromContext(facts({ elementCount: 25 }))).toContain('crowded-canvas');
  });

  it('有选中、有体检结论', () => {
    const signals = factsFromContext(facts({ elementCount: 3, selectedCount: 2, findingCount: 1 }));
    expect(signals).toContain('has-selection');
    expect(signals).toContain('has-findings');
  });
});

describe('selectSkills · 这次该给它看哪几份', () => {
  it('说「画一个登录流程图」，拿到流程图那份', () => {
    expect(ids(selectSkills('画一个登录流程图', facts({ elementCount: 2, connectorCount: 1 })))).toContain(
      'flowchart',
    );
  });

  it('说「画个思维导图」，拿到导图那份，不该拿到流程图的', () => {
    const picked = ids(selectSkills('画个思维导图', facts({ elementCount: 2, connectorCount: 1 })));
    expect(picked).toContain('mindmap');
    // 有连线会命中 flowchart 的 signal，但导图的关键词更硬；两份都在上限内也允许，
    // 这里只保证导图排第一。
    expect(picked[0]).toBe('mindmap');
  });

  it('完全不相干的话，一份都不给', () => {
    expect(selectSkills('你好', facts({ elementCount: 3, connectorCount: 1 }))).toEqual([]);
  });

  it('空画布什么都不说，只能拿到排版基础那份', () => {
    expect(ids(selectSkills('', facts()))).toEqual(['layout']);
  });

  it('最多给 MAX_SKILLS 份', () => {
    const picked = selectSkills('把整个流程整理一下，太乱了，文字也重写', facts({ elementCount: 40, connectorCount: 9 }));
    expect(picked.length).toBeLessThanOrEqual(MAX_SKILLS);
    expect(picked.length).toBeGreaterThan(0);
  });

  it('关键词命中越多排得越前', () => {
    // 「整理」+「乱」两个词都在 tidy 里。
    const picked = ids(selectSkills('这张画布太乱了，帮我整理一下', facts({ elementCount: 40 })));
    expect(picked[0]).toBe('tidy');
  });

  it('总量不超过字数闸，且至少保留分数最高的那份', () => {
    const picked = selectSkills('画一个完整的架构流程图，文字也改改', facts({ elementCount: 60, connectorCount: 9 }));
    const total = picked.reduce((sum, skill) => sum + skill.body.length, 0);
    if (picked.length > 1) expect(total).toBeLessThanOrEqual(MAX_SKILL_CHARS);
    expect(picked.length).toBeGreaterThan(0);
  });

  it('同样的话同样的画布，给的结果永远一样（不然没法复现问题）', () => {
    const once = ids(selectSkills('画一个登录流程图', facts({ elementCount: 3, connectorCount: 2 })));
    const twice = ids(selectSkills('画一个登录流程图', facts({ elementCount: 3, connectorCount: 2 })));
    expect(once).toEqual(twice);
  });

  it('英文大小写不影响命中', () => {
    const lower = ids(selectSkills('draw a flowchart', facts({ elementCount: 1 })));
    const upper = ids(selectSkills('draw a FlowChart', facts({ elementCount: 1 })));
    expect(upper).toEqual(lower);
  });

  it('limit 可以调成 1 份', () => {
    const picked = selectSkills('把整个流程整理一下', facts({ elementCount: 40, connectorCount: 9 }), 1);
    expect(picked).toHaveLength(1);
  });

  it('limit 是 0 就一份都不给', () => {
    expect(selectSkills('画流程', facts(), 0)).toEqual([]);
  });

  it('画布上有选中、用户在说「这个」时，给的是「改已有元素」那份', () => {
    const picked = ids(selectSkills('把这个改成蓝色', facts({ elementCount: 5, selectedCount: 1 })));
    expect(picked).toContain('revise');
  });

  it('画布已经乱了，就算用户没说整理，也会提一句排版', () => {
    const picked = ids(selectSkills('再加一个框', facts({ elementCount: 30, connectorCount: 4 })));
    expect(picked).toContain('layout');
  });
});

describe('renderSkills · 拼进提示词长什么样', () => {
  it('没有技能就是空数组，不要多出一节空标题', () => {
    expect(renderSkills([])).toEqual([]);
  });

  it('有技能时先一行小节标题，再一份一份列出来', () => {
    const lines = renderSkills(selectSkills('画一个登录流程图', facts({ elementCount: 2, connectorCount: 1 })));
    expect(lines[0]).toBe('');
    expect(lines[1]).toContain('参考做法');
    expect(lines.join('\n')).toContain('【流程图】');
    expect(lines.join('\n')).toContain('菱形');
  });

  it('标题里说清「不用汇报用了哪一条」—— 不然模型会开始念技能名', () => {
    const text = renderSkills(selectSkills('画一个登录流程图', facts({ elementCount: 2 }))).join('\n');
    expect(text).toContain('不用汇报');
  });
});