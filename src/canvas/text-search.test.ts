import { describe, expect, it } from 'vitest';
import { searchElementIds, searchElements } from './text-search';
import type { CanvasElement } from '../types/canvas';

const el = (over: Partial<CanvasElement>): CanvasElement =>
  ({
    id: 'a',
    type: 'shape',
    shape: 'rect',
    text: '',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    rotation: 0,
    z: 1,
    style: {},
    meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    ...over,
  }) as CanvasElement;

describe('searchElements · 界面上的「搜索元素」', () => {
  it('按文字找到，按分值排序', () => {
    const doc = [el({ id: 'a', text: '开始' }), el({ id: 'b', text: '登录开始' })];
    const hits = searchElements(doc, '开始');
    expect(hits.map((hit) => hit.element.id)).toEqual(['a', 'b']);
  });

  it('空查询什么都不返回（不是返回全部）', () => {
    expect(searchElements([el({ id: 'a', text: '开始' })], '   ')).toEqual([]);
  });

  it('同分按 id 排 —— 高亮框不许乱跳', () => {
    const doc = [el({ id: 'z', text: '节点' }), el({ id: 'a', text: '节点' })];
    expect(searchElements(doc, '节点').map((hit) => hit.element.id)).toEqual(['a', 'z']);
  });

  it('连线用 label 检索，不是不存在的 text', () => {
    const connector = {
      id: 'c',
      type: 'connector',
      from: { kind: 'point', x: 0, y: 0 },
      to: { kind: 'point', x: 10, y: 10 },
      routing: 'straight',
      label: '是',
      z: 2,
      style: {},
      meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    } as CanvasElement;
    expect(searchElements([connector], '是')).toHaveLength(1);
  });

  it('limit 生效', () => {
    const doc = [el({ id: 'a', text: '节点' }), el({ id: 'b', text: '节点' }), el({ id: 'c', text: '节点' })];
    expect(searchElements(doc, '节点', 2)).toHaveLength(2);
  });
});

describe('searchElementIds · 高亮只标看得见的那些', () => {
  it('不出连线（它跟着端点走）', () => {
    const shapeA = el({ id: 'a', text: '连线' });
    const connector = {
      id: 'c',
      type: 'connector',
      from: { kind: 'point', x: 0, y: 0 },
      to: { kind: 'point', x: 10, y: 10 },
      routing: 'straight',
      label: '连线',
      z: 2,
      style: {},
      meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    } as CanvasElement;
    expect(searchElementIds([shapeA, connector], '连线')).toEqual(['a']);
  });

  it('空查询返回空数组', () => {
    expect(searchElementIds([el({ id: 'a', text: '开始' })], '')).toEqual([]);
  });
});