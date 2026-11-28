import { describe, expect, it } from 'vitest';
import { SURFACE_LIMITS } from './catalog';
import { parseSurface } from './validate';

const card = (components: unknown[], root = 'root', title?: string): unknown => ({ root, title, components });

/** 一张最小的、合法的卡：卡片 + 一段字。 */
const valid = card(
  [
    { id: 'root', component: 'card', text: '体检', children: ['t1'] },
    { id: 't1', component: 'text', text: '有三处待改' },
  ],
  'root',
  '画布体检',
);

describe('parseSurface · 合法结构', () => {
  it('最小的卡能通过，标题和组件顺序都保留', () => {
    const result = parseSurface(valid);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.surface.title).toBe('画布体检');
    expect(result.surface.root).toBe('root');
    expect(result.surface.components.map((node) => node.id)).toEqual(['root', 't1']);
  });

  it('按钮动作、元素引用、键值对都能带过来', () => {
    const result = parseSurface(
      card([
        { id: 'root', component: 'card', children: ['row1', 'kv1'] },
        { id: 'row1', component: 'row', children: ['b1', 'e1'] },
        { id: 'b1', component: 'button', label: '撤销', action: { kind: 'canvas', command: 'undo' } },
        { id: 'e1', component: 'element-ref', elementId: 'e3', detail: '登录框' },
        { id: 'kv1', component: 'kv', items: [{ label: '元素', value: '12 个' }] },
      ]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const button = result.surface.components.find((node) => node.id === 'b1');
    expect(button?.action).toEqual({ kind: 'canvas', command: 'undo' });
  });
});

describe('parseSurface · 结构错误要说清哪儿错了', () => {
  it('不是对象 / components 空 / 超过上限', () => {
    expect(parseSurface(null).ok).toBe(false);
    expect(parseSurface(card([])).ok).toBe(false);
    const many = Array.from({ length: SURFACE_LIMITS.components + 1 }, (_, i) => ({
      id: `n${i}`,
      component: 'text',
      text: 'x',
    }));
    const result = parseSurface(card(many, 'n0'));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]!.message).toContain('最多');
  });

  it('缺 id、id 重复、组件名不认识', () => {
    const missing = parseSurface(card([{ component: 'text', text: 'x' }]));
    expect(missing.ok).toBe(false);

    const dup = parseSurface(
      card([
        { id: 'root', component: 'card', children: ['a', 'a'] },
        { id: 'a', component: 'text', text: 'x' },
        { id: 'a', component: 'text', text: 'y' },
      ]),
    );
    expect(dup.ok).toBe(false);
    if (dup.ok) return;
    expect(dup.issues[0]!.message).toContain('重复');

    const unknown = parseSurface(card([{ id: 'root', component: 'iframe' }]));
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.issues[0]!.message).toContain('没有这种组件');
  });

  it('容器必须有 children，非容器不能有', () => {
    expect(parseSurface(card([{ id: 'root', component: 'card' }])).ok).toBe(false);
    expect(
      parseSurface(
        card([
          { id: 'root', component: 'card', children: ['t'] },
          { id: 't', component: 'text', text: 'x', children: ['root'] },
        ]),
      ).ok,
    ).toBe(false);
  });

  it('引用不存在的子组件 / 有组件没人引用', () => {
    const ghost = parseSurface(
      card([
        { id: 'root', component: 'card', children: ['nope'] },
        { id: 'x', component: 'text', text: 'x' },
      ]),
    );
    expect(ghost.ok).toBe(false);
    if (ghost.ok) return;
    expect(ghost.issues[0]!.message).toContain('不存在的');

    const orphan = parseSurface(
      card([
        { id: 'root', component: 'card', children: ['t'] },
        { id: 't', component: 'text', text: 'x' },
        { id: 'lost', component: 'text', text: '看不见的' },
      ]),
    );
    expect(orphan.ok).toBe(false);
    if (orphan.ok) return;
    expect(orphan.issues[0]!.message).toContain('没人引用');
  });

  it('嵌套太深不收', () => {
    const deep: unknown[] = [];
    for (let i = 0; i < SURFACE_LIMITS.depth + 1; i += 1) {
      const id = i === 0 ? 'root' : `r${i}`;
      deep.push({ id, component: 'card', children: [i === SURFACE_LIMITS.depth ? 'leaf' : `r${i + 1}`] });
    }
    deep.push({ id: 'leaf', component: 'text', text: '最里面' });
    const result = parseSurface(card(deep));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]!.message).toContain('嵌套太深');
  });

  it('root 不在 components 里', () => {
    const result = parseSurface(card([{ id: 't', component: 'text', text: 'x' }], 'root'));
    expect(result.ok).toBe(false);
  });
});

describe('parseSurface · 内容校验', () => {
  it('一段字不能空、不能超长', () => {
    expect(
      parseSurface(card([{ id: 'root', component: 'card', children: ['t'] }, { id: 't', component: 'text', text: '  ' }])).ok,
    ).toBe(false);
    const long = 'x'.repeat(SURFACE_LIMITS.text + 1);
    expect(
      parseSurface(card([{ id: 'root', component: 'card', children: ['t'] }, { id: 't', component: 'text', text: long }])).ok,
    ).toBe(false);
  });

  it('按钮没有动作 = 坏卡；chip 可以没有动作', () => {
    const noAction = parseSurface(
      card([{ id: 'root', component: 'card', children: ['b'] }, { id: 'b', component: 'button', label: '点我' }]),
    );
    expect(noAction.ok).toBe(false);
    if (noAction.ok) return;
    expect(noAction.issues[0]!.message).toContain('必须带 action');

    const chip = parseSurface(
      card([{ id: 'root', component: 'card', children: ['c'] }, { id: 'c', component: 'chip', label: '只读' }]),
    );
    expect(chip.ok).toBe(true);
  });

  it('动作本身要合法：kind / command / ids', () => {
    const badKind = parseSurface(
      card([
        { id: 'root', component: 'card', children: ['b'] },
        { id: 'b', component: 'button', label: 'x', action: { kind: 'shell', command: 'rm' } },
      ]),
    );
    expect(badKind.ok).toBe(false);

    const badCommand = parseSurface(
      card([
        { id: 'root', component: 'card', children: ['b'] },
        { id: 'b', component: 'button', label: 'x', action: { kind: 'canvas', command: 'delete' } },
      ]),
    );
    expect(badCommand.ok).toBe(false);

    const noIds = parseSurface(
      card([
        { id: 'root', component: 'card', children: ['b'] },
        { id: 'b', component: 'button', label: 'x', action: { kind: 'canvas', command: 'select', ids: [] } },
      ]),
    );
    expect(noIds.ok).toBe(false);

    const askEmpty = parseSurface(
      card([
        { id: 'root', component: 'card', children: ['b'] },
        { id: 'b', component: 'button', label: 'x', action: { kind: 'ask', text: ' ' } },
      ]),
    );
    expect(askEmpty.ok).toBe(false);
  });

  it('kv 要成对、element-ref 要指谁', () => {
    expect(
      parseSurface(card([{ id: 'root', component: 'card', children: ['k'] }, { id: 'k', component: 'kv', items: [] }]))
        .ok,
    ).toBe(false);
    expect(
      parseSurface(
        card([
          { id: 'root', component: 'card', children: ['k'] },
          { id: 'k', component: 'kv', items: [{ label: 'a' }] },
        ]),
      ).ok,
    ).toBe(false);
    expect(
      parseSurface(card([{ id: 'root', component: 'card', children: ['e'] }, { id: 'e', component: 'element-ref' }]))
        .ok,
    ).toBe(false);
  });

  it('错误最多回 6 条 —— 刷屏会把唯一有用的那条埋掉', () => {
    const broken = Array.from({ length: 20 }, (_, i) => ({ id: `b${i}`, component: 'button', label: 'x' }));
    const result = parseSurface(card([{ id: 'root', component: 'card', children: broken.map((b) => b.id) }, ...broken]));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.length).toBeLessThanOrEqual(6);
  });
});