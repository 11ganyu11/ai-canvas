import { describe, expect, it } from 'vitest';
import { walkSurface, describeSurface } from './catalog';
import { planSurface } from './plan-surface';

const steps = (...texts: string[]) =>
  texts.map((text, index) => ({ id: `plan-${index + 1}`, text, status: 'pending' as const }));

describe('planSurface · 计划就是一棵状态树', () => {
  it('每一步一行：勾 + 文字', () => {
    const surface = planSurface(steps('搭主干', '连起来'));
    const walked = walkSurface(surface);
    expect(walked[0]!.node.component).toBe('card');
    expect(walked[0]!.node.text).toBe('计划');
    expect(surface.root).toBe('plan-card');
    const texts = walked.filter(({ node }) => node.component === 'text').map(({ node }) => node.text);
    expect(texts).toEqual(['·', '搭主干', '·', '连起来']);
  });

  it('状态换一个，只有那一个节点变', () => {
    const done = planSurface([
      { id: 'plan-1', text: '搭主干', status: 'done' },
      { id: 'plan-2', text: '连起来', status: 'in_progress' },
    ]);
    const marks = walkSurface(done)
      .filter(({ node }) => node.component === 'text' && (node.text === '✓' || node.text === '▸' || node.text === '·'))
      .map(({ node }) => [node.text, node.tone]);
    expect(marks).toEqual([
      ['✓', 'ok'],
      ['▸', 'normal'],
    ]);
  });

  it('失败那步用 warn 语气，别和「没做」混在一起', () => {
    const failed = planSurface([{ id: 'plan-1', text: '改标题', status: 'failed' }]);
    const mark = walkSurface(failed).find(({ node }) => node.component === 'text' && node.text === '✕');
    expect(mark?.node.tone).toBe('warn');
    const note = walkSurface(failed).find(({ node }) => node.component === 'text' && node.text === '改标题');
    expect(note?.node.detail).toBe('失败');
  });

  it('空计划给一张空卡，不炸', () => {
    const surface = planSurface([]);
    expect(surface.components).toHaveLength(1);
    expect(describeSurface(surface)).toBe('画了一张卡片「计划」：1 个组件。');
  });
});