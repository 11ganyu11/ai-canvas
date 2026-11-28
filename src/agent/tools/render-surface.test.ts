import { describe, expect, it } from 'vitest';
import type { ToolContext } from '../protocol';
import { createRenderSurfaceTool, RENDER_SURFACE_TOOL_NAME } from './render-surface';

const ctx = {} as ToolContext;

const tool = createRenderSurfaceTool();

const validSurface = {
  title: '画布体检',
  root: 'root',
  components: [
    { id: 'root', component: 'card', text: '画布体检', children: ['t1', 'b1'] },
    { id: 't1', component: 'text', text: '有三处文字一样' },
    { id: 'b1', component: 'button', label: '撤销一步', action: { kind: 'canvas', command: 'undo' } },
  ],
};

describe('render_surface · 只画卡，不动画布', () => {
  it('名字和标题是给界面看的', () => {
    expect(tool.name).toBe(RENDER_SURFACE_TOOL_NAME);
    expect(tool.title).toBe('画一张卡片');
    expect(tool.risk).toBe('low');
    expect(tool.requiresConfirmation).toBe(false);
  });

  it('合法结构：validate 过，execute 返回数据且 patch 为 null', async () => {
    const checked = tool.validate({ surface: validSurface }, ctx);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const result = await tool.execute(checked.value, ctx);
    expect(result.ok).toBe(true);
    expect(result.patch).toBeNull();
    if (!result.ok) return;
    expect(result.data.surface.root).toBe('root');
    expect(result.message).toContain('画了一张卡片');
  });

  it('结构不对：错误回给模型自己改，不落到执行', () => {
    const checked = tool.validate(
      { surface: { root: 'root', components: [{ id: 'root', component: 'card', children: ['b'] }] } },
      ctx,
    );
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.errors[0]!.message).toContain('不存在的');
  });

  it('连 surface 都没有也要说清楚', () => {
    expect(tool.validate(null, ctx).ok).toBe(false);
    expect(tool.validate({ nope: 1 }, ctx).ok).toBe(false);
  });

  it('跳过 validate 直接 execute 也挡得住（内部调用）', async () => {
    const result = await tool.execute({ surface: { root: 'x', components: [] } } as never, ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('画不出来');
  });
});